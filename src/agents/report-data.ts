import { serializer } from "../api/guards.ts";
import type { Severity } from "../contracts.ts";
import type { JsonObject, LedgerEntry } from "../kernel/store.ts";
import { list, number, object, records, text } from "./report-records.ts";

type Records = ReturnType<typeof records>;
const severities: Severity[] = ["critical", "high", "medium", "low", "info"];
const status = (v: unknown) => v === "OK" || v === "ERROR" || v === "NONE" ? v : null;

function findings({ ledger, referrals, gaps }: Records) {
  const found = new Map<string, JsonObject>();
  const decisions = new Map<string, JsonObject>();
  const add = (f: JsonObject) => {
    const key = text(f.key);
    if (!key || !severities.includes(f.severity as Severity)) { gaps.add("Incomplete finding record"); return; }
    found.set(key, f);
  };
  // Retain partial scan evidence. A newer observation must not inherit an older auto-fix decision.
  for (const { phase, output, step } of ledger) {
    if (phase !== "completed") continue;
    for (const f of list(output?.findings)) {
      add(f);
      decisions.delete(String(f.key));
    }
    if (step === "triage" || step === "triage_review") {
      for (const d of list(output?.decisions)) if (text(d.findingKey)) decisions.set(String(d.findingKey), d);
    }
  }
  for (const row of referrals) {
    if (!object(row.finding)) { gaps.add("Incomplete human referral"); continue; }
    const key = String(row.finding.key);
    if (!found.has(key)) add(row.finding);
    if (!decisions.has(key)) decisions.set(key, row);
  }
  const bySeverity = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  const rows = [...found].map(([key, f]) => {
    const d = decisions.get(key);
    const severity = f.severity as Severity;
    bySeverity[severity]++;
    return { key, severity, kind: text(f.kind), rule: text(f.rule), source: text(f.source), file: text(f.file),
      line: number(f.line), message: f.kind === "secret" ? null : text(f.message), packageName: text(f.packageName),
      verdict: text(d?.verdict), priority: number(d?.priority), reason: text(d?.reason) };
  }).sort((a, b) => severities.indexOf(a.severity) - severities.indexOf(b.severity) || (b.priority ?? 0) - (a.priority ?? 0));
  return { rows, bySeverity };
}

function proposals({ proposals, ledger, gaps }: Records) {
  const byKey = new Map<string, JsonObject>();
  // The current file can contain a later human decision than the proposal checkpoint.
  for (const row of [...ledger.filter(e => e.step === "propose" && e.phase === "completed").map(e => e.output), ...proposals]) {
    const key = text(row?.findingKey);
    if (key && row) byKey.set(key, row);
    else gaps.add("Proposal without a finding key");
  }
  return [...byKey].map(([findingKey, p]) => {
    const url = text(p.url);
    const valid = url && /^https:\/\/(?:github\.com\/[\w.-]+\/[\w.-]+|fixture\.invalid)\/pull\/\d+$/.test(url)
      && url.endsWith(`/pull/${p.number}`) && (!p.repoId || url.includes(`/${p.repoId}/`) || url.startsWith("https://fixture.invalid/"));
    const repair = ledger.findLast(r => r.step === "repair" && r.output?.findingKey === findingKey);
    const checks = repair && ledger.filter(r => r.taskId === repair.taskId && r.phase !== "started" && r.phase !== "skipped");
    const gate = checks?.findLast(r => r.step === "quality_gate");
    const validation = checks?.findLast(r => r.step === "validate");
    const conflict = !!((repair?.output?.commit && repair.output.commit !== p.commit)
      || (validation && (validation.phase === "failed" || validation.output?.passed !== true || validation.output.exitCode !== 0))
      || (gate && (gate.phase === "failed" || gate.output?.status !== "OK" || gate.output.branch !== p.branch)));
    if (conflict) gaps.add(`Proposal conflicts with repair evidence: ${findingKey}`);
    const testsPassed = typeof p.testsPassed === "boolean" ? p.testsPassed : null;
    const qualityGate = status(p.qualityGate);
    return { findingKey, branch: text(p.branch), title: text(p.title), commit: text(p.commit), repoId: text(p.repoId),
      number: number(p.number), url: valid ? url : null, testsPassed, qualityGate, approval: text(p.approval),
      readyForReview: typeof p.readyForReview === "boolean" ? p.readyForReview : null,
      reviewable: !conflict && p.draft === true && p.approval === "awaiting-approval" && testsPassed === true && qualityGate === "OK"
        && Number.isSafeInteger(p.number) && !!number(p.number) };
  });
}

function usage(ledger: LedgerEntry[]) {
  const totals = { tokensIn: null, tokensOut: null, costUsd: null } as Record<"tokensIn" | "tokensOut" | "costUsd", number | null>;
  const seen = new Set<string>();
  for (const entry of ledger) {
    const key = `${entry.taskId}/${entry.step}`;
    const usage = entry.output?.usage;
    if (!object(usage) || entry.phase !== "completed" || seen.has(key)) continue;
    seen.add(key);
    for (const field of ["tokensIn", "tokensOut", "costUsd"] as const) {
      const value = number(usage[field]);
      // Both adapters historically fill missing fields with zero. Do not claim free service.
      if (value !== null && (value > 0 || !["repair", "triage_review"].includes(entry.step))) {
        totals[field] = (totals[field] ?? 0) + value;
      }
    }
  }
  return { ...totals, recordedSteps: seen.size };
}

function recovery({ ledger, logs, crash }: Records) {
  const changes: { taskId: string; from: number; to: number; ts: string }[] = [];
  const last = new Map<string, number>();
  for (const { taskId, pid, ts } of ledger) {
    if (!Number.isInteger(pid)) continue;
    const previous = last.get(taskId);
    if (previous !== undefined && previous !== pid) changes.push({ taskId, from: previous, to: pid, ts });
    last.set(taskId, pid);
  }
  const ids = (...events: string[]) => [...new Set(logs.flatMap(r => r.taskId && events.includes(r.event) ? [r.taskId] : []))];
  const reused = ledger.filter(r => r.phase === "skipped").map(({ taskId, step, ts }) => ({ taskId, step, ts }));
  return { crash, changes, recovered: ids("task.recovered"), resumed: ids("task.resumed", "task.already_finished"), reused };
}

function evidence(ledger: LedgerEntry[]) {
  const results = ledger.filter(r => (r.phase === "completed" || r.phase === "failed") && r.output);
  const repairs = results.filter(r => r.step === "repair").map(({ taskId, output: o }) => ({ taskId,
    findingKey: text(o?.findingKey), branch: text(o?.branch), commit: text(o?.commit), changed: o?.changed === true,
    linesChanged: number(o?.linesChanged), outcome: text(o?.tirionOutcome) }));
  const validations = results.filter(r => ["validate_base", "validate"].includes(r.step)).map(({ taskId, step, ts, output: o }) => ({
    taskId, step, ts, command: text(o?.command), exitCode: number(o?.exitCode), durationMs: number(o?.durationMs),
    passed: typeof o?.passed === "boolean" ? o.passed : null, reason: text(o?.reason), verdict: text(o?.verdict) }));
  const gates = results.filter(r => r.step === "quality_gate").map(({ taskId, ts, output: o }) => ({
    taskId, ts, status: status(o?.status), checkedAt: text(o?.checkedAt), branch: text(o?.branch), projectKey: text(o?.projectKey),
    failedConditions: list(o?.failedConditions).map(c => ({ metric: text(c.metric), actual: text(c.actual), threshold: text(c.threshold) })) }));
  return { repairs, validations, gates };
}

function aggregate(source: Records) {
  const { ledger, logs, items, window, resources, nights, runtimeMs, checkpoints, gaps } = source;
  const counts = { queued: 0, leased: 0, done: 0, failed: 0, dead: 0 };
  const tasks = items.map(({ id, kind, state, attempts, lastError, payload }) => {
    counts[state]++;
    const findingKey = object(payload) && object(payload.finding) ? text(payload.finding.key) : null;
    const head = object(payload) ? text(payload.head) : null;
    return { id, kind, state, attempts, lastError: text(lastError), findingKey, head };
  });
  const scanCount = tasks.filter(t => t.kind === "scan" && t.state === "done").length;
  const { rows, bySeverity } = findings(source);
  const drafts = proposals(source);
  const { repairs, validations, gates } = evidence(ledger);
  const failures: string[] = [];
  const human: string[] = [];
  for (const f of rows) {
    if (f.verdict === "ignore" || f.verdict === "auto-fix") continue;
    const where = f.file ? `${f.file}${f.line ? `:${f.line}` : ""}` : f.packageName ?? f.key;
    const action = f.kind === "secret" ? "Verify exposure and rotate if confirmed" : `Review ${f.message ?? f.rule ?? f.key}`;
    human.push(`${f.severity} · ${where} · ${action} (${f.key}). ${f.reason ?? "No triage decision recorded."}`);
  }
  const stepCounts = { started: 0, completed: 0, skipped: 0, failed: 0 };
  const pending = new Set<string>();
  const skipped = rows.filter(f => f.verdict === "ignore").map(f => `${f.key}: ${f.reason ?? "ignored without a reason"}`);
  for (const e of ledger) {
    stepCounts[e.phase]++;
    const id = `${e.taskId}/${e.step}`;
    if (e.phase === "started") pending.add(id); else pending.delete(id);
    if (e.phase === "failed") failures.push(`${e.ts} · ${id}: ${text(e.error) ?? "Failure without a recorded error"}`);
    if (text(e.output?.skipped)) skipped.push(`${id}: ${e.output?.skipped}`);
  }
  for (const id of pending) gaps.add(`Step started without a result: ${id}`);
  if (!items.length && (ledger.length || checkpoints.length)) gaps.add("No queue items for the recorded steps or checkpoints");
  for (const check of validations) {
    if (check.passed !== false) continue;
    const why = check.reason ?? "Validation did not pass";
    if (check.verdict === "needs-human" || check.step === "validate_base") human.push(`Check the base and test setup for ${check.taskId}: ${why}`);
    if (!ledger.some(e => e.taskId === check.taskId && e.step === check.step && e.phase === "failed")) failures.push(`${check.taskId}/${check.step}: ${why}`);
  }
  for (const gate of gates) {
    if (gate.status === "OK") continue;
    human.push(`Check SonarQube analysis for ${gate.branch ?? gate.taskId} before review: ${gate.status ?? "unknown"}.`);
    if (gate.status === "ERROR" && !ledger.some(e => e.taskId === gate.taskId && e.step === "quality_gate" && e.phase === "failed")) {
      failures.push(`${gate.taskId}: SonarQube quality gate ERROR`);
    }
  }
  for (const t of tasks) {
    const id = `${t.kind} ${t.id}${t.findingKey ? ` (${t.findingKey})` : ""}`;
    if (t.state === "dead" || t.state === "failed") {
      const error = t.lastError ?? ledger.findLast(e => e.taskId === t.id && e.phase === "failed")?.error ?? "Last error not recorded";
      failures.push(`${t.state === "dead" ? "Dead-lettered" : "Failed"} ${id}: ${error}`);
      human.push(`Inspect ${id} before retrying: ${error}`);
    }
    if (t.state === "queued" || t.state === "leased") gaps.add(`${id} is still ${t.state}`);
    if (t.state === "done" && !checkpoints.some(c => c.taskId === t.id && c.phase === "finished")) gaps.add(`No finished checkpoint for ${id}`);
    if (t.state === "done" && !ledger.some(e => e.taskId === t.id && e.phase === "completed")) gaps.add(`Missing step results for ${id}`);
  }
  for (const c of checkpoints) {
    if (c.phase !== "finished" && !tasks.some(t => t.id === c.taskId && ["failed", "dead"].includes(t.state))) {
      gaps.add(`Unfinished checkpoint: ${c.taskId} (${c.phase ?? "unknown"})`);
    }
  }
  for (const e of logs) {
    if (e.event === "step.failed" && ledger.some(r => r.taskId === e.taskId && r.step === e.step && r.phase === "failed")) continue;
    if (["task.dead", "task.failed"].includes(e.event) && tasks.some(t => t.id === e.taskId && e.event === `task.${t.state}`)) continue;
    if (e.level === "error" || /(?:failed|\.dead|unavailable)$/.test(e.event)) {
      const detail = `${e.ts} · ${e.event}${e.taskId ? ` ${e.taskId}` : ""}: ${text(e.msg) ?? "No details recorded"}`;
      failures.push(detail);
      if (e.event === "monitor.scan_failed") human.push(`Check repository access and rerun monitoring. ${detail}`);
    }
  }
  for (const p of drafts) {
    if (p.approval === "awaiting-approval" && !p.reviewable) human.push(`Verify tests, gate and PR identity for ${p.findingKey} before approval.`);
  }
  for (const n of nights) if (!n.completed) gaps.add(`${n.start}: ${n.end ? "night ended early or completion unconfirmed" : "no night end recorded; running or interrupted"}`);
  if (resources.state && resources.state !== "stopped") gaps.add(`Last heartbeat was ${resources.state}; worker may be active or interrupted`);
  if (!window.from) gaps.add("No timestamped execution records");
  if (!resources.at) gaps.add("No worker heartbeat recorded");
  if (logs.findLast(r => ["worker.started", "worker.stopped"].includes(r.event))?.event === "worker.started") {
    gaps.add("No stop recorded for the latest worker; running or interrupted");
  }
  if (!logs.length) gaps.add("No run log recorded");
  if (source.crash?.verdict === "FAIL") failures.push("Crash recovery verification failed");
  if (source.crash?.killedPid != null) human.push(`Confirm the interrupted step and recovery for killed PID ${source.crash.killedPid} against the execution trail.`);
  for (const gap of gaps) human.push(`Verify worker and checkpoint history: ${gap}.`);
  if (!human.length && failures.length) human.push("Inspect failed attempts and confirm the final task outcomes below.");
  const fixture = tasks.some(t => /fixture/i.test(t.findingKey ?? "")) || rows.some(f => /fixture/i.test(f.key))
    || drafts.some(p => /fixture/i.test(`${p.repoId} ${p.url}`));
  return { scope: "All retained execution records; latest decision per finding key", fixture, window, nights, runtimeMs,
    incomplete: gaps.size > 0, gaps: [...gaps], tasks, counts, scanCount, stepCounts, checkpoints, recovery: recovery(source),
    findings: rows, bySeverity, repairs, validations, gates, proposals: drafts, readyCount: drafts.filter(p => p.reviewable).length,
    human, failures, skipped, resources, usage: usage(ledger) };
}

export type ReportData = ReturnType<typeof aggregate>;

/** Snapshot only. No wall clock, queue writes, worker actions, live gates or model calls. */
export function buildReportData(dataDir: string, env: NodeJS.ProcessEnv = {}): ReportData {
  return JSON.parse(serializer(env).json(aggregate(records(dataDir))));
}
