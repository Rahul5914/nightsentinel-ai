import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createWorkQueue, isWorkQueueEvent, type WorkQueue, type WorkQueueItem } from "@future-agi/omega-core/harness-os-process-queue";
import type { Finding, QualityGate, Severity, TriageDecision } from "../contracts.ts";
import { createSonarClient } from "../integrations/sonar.ts";
import type { LedgerEntry } from "../kernel/store.ts";
import type { WorkerStats } from "../kernel/worker.ts";
import { readJsonLines } from "../log.ts";
import { safePath } from "../security/guards.ts";

// Omega 1.4.2's SQLite factory creates tables and has no read-only flag. Read the same
// ordered event stream without write access; Omega still owns replay and refresh.
function openReader(file: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db.prepare("SELECT payload_json FROM omega_work_queue_events WHERE event_seq > ? ORDER BY event_seq");
    const loadAfter = (seq: number) => rows.all(seq).map(({ payload_json }) => {
      const event: unknown = JSON.parse(String(payload_json));
      if (!isWorkQueueEvent(event)) throw new Error("Invalid queue event");
      return event;
    });
    return createWorkQueue({ eventStore: {
      load: () => loadAfter(-1), loadAfter,
      append() { throw new Error("Read-only queue"); },
      close: () => db.close(),
    } });
  } catch (error) {
    db.close();
    throw error;
  }
}

export function taskReader(dir: string) {
  let queue: Pick<WorkQueue, "refresh" | "list" | "close"> | undefined;
  return {
    list(): readonly WorkQueueItem[] {
      if (!queue) {
        const file = safePath(dir, "queue.db");
        if (!fs.existsSync(file)) return [];
        queue = openReader(file);
      }
      queue.refresh();
      return queue.list();
    },
    close: () => queue?.close?.(),
  };
}

export function tasks(items: readonly WorkQueueItem[]) {
  // Lease capabilities, repository paths, payloads and workflow results stay private.
  const summary = items.map(({ id, kind, state, attempts, maxAttempts, enqueueAt, lastError }) =>
    ({ id, kind, state, attempts, maxAttempts, enqueueAt, lastError }));
  const groups: Record<WorkQueueItem["state"], typeof summary> = { queued: [], leased: [], done: [], failed: [], dead: [] };
  for (const row of summary) groups[row.state].push(row);
  return groups;
}

export function readJson<T>(dir: string, name: string): T | null {
  const file = safePath(dir, name);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
}

export function status(dir: string) {
  const heartbeat = readJson<{ stats: WorkerStats; uptimeSec: number }>(dir, "heartbeat.json");
  const stats = heartbeat?.stats ?? null;
  return { heartbeat, stats, uptimeSec: heartbeat?.uptimeSec ?? null, tokensIn: stats?.tokensIn ?? null,
    tokensOut: stats?.tokensOut ?? null, costUsd: stats?.costUsd ?? null };
}

export function ledger(dir: string) {
  return readJsonLines<LedgerEntry>(safePath(dir, "ledger.jsonl"));
}

type ReviewedFinding = TriageDecision & { finding: Finding };

export function findings(dir: string): ReviewedFinding[] {
  // findings.json only persists human referrals. Take the complete snapshot (including
  // auto-fixes) from one finished scan, never a mixture of different commits.
  const rows = ledger(dir);
  const scan = rows.findLast((row) => row.step === "enqueue" && row.phase === "completed");
  if (!scan) return readJson<ReviewedFinding[]>(dir, "findings.json") ?? [];
  const output = (step: string) => rows.find((row) => row.taskId === scan.taskId && row.phase === "completed" && row.step === step)?.output;
  const found = output("triage")?.findings as Finding[];
  const decisions = output("triage_review")?.decisions as TriageDecision[];
  const byKey = new Map(found.map((finding) => [finding.key, finding]));
  return decisions.map((decision) => ({ ...decision, finding: byKey.get(decision.findingKey)! }));
}

export function gateReader(dir: string, env: NodeJS.ProcessEnv, fetch: typeof globalThis.fetch) {
  const token = env.SONAR_TOKEN?.trim();
  const projectKey = env.SONAR_PROJECT_KEY?.trim();
  const sonar = token && projectKey ? createSonarClient({ token, projectKey, fetch,
    hostUrl: env.SONAR_HOST_URL?.trim() || undefined, organization: env.SONAR_ORGANIZATION?.trim() }) : null;
  async function read() {
    if (sonar) return sonar.getQualityGate().catch(() => null);
    const entry = ledger(dir).findLast((row) => row.step === "quality_gate" && row.output?.status);
    return (entry?.output as QualityGate | undefined) ?? null;
  }
  let cache: { expires: number; value: Promise<QualityGate | null> } | undefined;
  return () => {
    if (!cache || Date.now() >= cache.expires) cache = { expires: Date.now() + 60_000, value: read() };
    return cache.value;
  };
}

export function health(gate: QualityGate | null, rows: ReviewedFinding[], items: readonly WorkQueueItem[]) {
  const open: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const { finding, verdict } of rows) {
    if (verdict !== "ignore" && Object.hasOwn(open, finding.severity)) open[finding.severity]++;
  }
  const failedTasks = items.filter(({ state }) => state === "failed" || state === "dead").length;
  const gateStatus = gate?.status ?? null;
  const penalty = gateStatus === "OK" ? 0 : gateStatus === "ERROR" ? 30 : 10;
  const score = !gate && !rows.length && !items.length ? null : Math.max(0,
    100 - penalty - 20 * open.critical - 10 * open.high - 5 * open.medium - 2 * open.low - 5 * failedTasks);
  return { score, inputs: { gateStatus, open, failedTasks } };
}
