import fs from "node:fs";
import path from "node:path";
import type { AgentWorkflowCheckpoint } from "@future-agi/omega-core";
import {
  createWorkQueue,
  createWorkQueueSqliteEventStore,
  type WorkQueue,
} from "@future-agi/omega-core/harness-os-process-queue";
import { appendJsonLine, readJsonLines } from "../log.ts";
import { redactDeep } from "../redact.ts";

export type JsonObject = Record<string, unknown>;

/** Omega 1.4.2 takes a positive retry budget, not the total number of claims. */
export function retryBudget(totalAttempts: number) {
  return Math.max(1, totalAttempts - 1);
}

/** Omega's durable work queue on SQLite: idempotency keys, leases, retries and a dead-letter list. */
export function openQueue(dataDir: string, leaseVisibilityMs: number): WorkQueue {
  fs.mkdirSync(dataDir, { recursive: true });
  return createWorkQueue({
    eventStore: createWorkQueueSqliteEventStore({ databasePath: path.join(dataDir, "queue.db") }),
    leaseVisibilityMs,
  });
}

function writeAtomic(file: string, content: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function safeName(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]/g, "_");
}

/** One file per task holding the latest Omega workflow checkpoint. Written atomically. */
export class CheckpointStore {
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, "checkpoints");
    fs.mkdirSync(this.dir, { recursive: true });
  }

  private file(taskId: string): string {
    return path.join(this.dir, `${safeName(taskId)}.json`);
  }

  save(taskId: string, checkpoint: AgentWorkflowCheckpoint): void {
    writeAtomic(this.file(taskId), JSON.stringify(checkpoint));
  }

  load(taskId: string): AgentWorkflowCheckpoint | undefined {
    const file = this.file(taskId);
    if (!fs.existsSync(file)) {
      return undefined;
    }
    return JSON.parse(fs.readFileSync(file, "utf8")) as AgentWorkflowCheckpoint;
  }
}

export type LedgerPhase = "started" | "completed" | "failed" | "skipped";

export interface LedgerEntry {
  readonly ts: string;
  readonly taskId: string;
  readonly step: string;
  readonly agent: string;
  readonly phase: LedgerPhase;
  /** The process that wrote the entry: a restart shows up as a new pid. */
  readonly pid: number;
  readonly output?: JsonObject;
  readonly error?: string;
  readonly retryable?: boolean;
  readonly durationMs?: number;
}

/**
 * Append-only record of what each step did. It is the evidence for the pull-the-plug test, and the
 * guard that stops a finished step from running twice when a kill lands between a step finishing
 * and its checkpoint being saved.
 */
export class Ledger {
  readonly file: string;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.file = path.join(dataDir, "ledger.jsonl");
  }

  append(entry: Omit<LedgerEntry, "ts" | "pid">): LedgerEntry {
    const full: LedgerEntry = redactDeep({ ts: new Date().toISOString(), pid: process.pid, ...entry });
    appendJsonLine(this.file, full);
    return full;
  }

  all(): LedgerEntry[] {
    return readJsonLines<LedgerEntry>(this.file);
  }

  forTask(taskId: string): LedgerEntry[] {
    return this.all().filter((entry) => entry.taskId === taskId);
  }

  /** The recorded output of a step that already completed for this task, if any. */
  completed(taskId: string, step: string): LedgerEntry | undefined {
    return this.forTask(taskId).find((entry) => entry.step === step && entry.phase === "completed");
  }

  /** Outputs of every completed step of the task, by step id. */
  outputs(taskId: string): Record<string, JsonObject> {
    const out: Record<string, JsonObject> = {};
    for (const entry of this.forTask(taskId)) {
      if (entry.phase === "completed") {
        out[entry.step] = entry.output ?? {};
      }
    }
    return out;
  }
}

/** Small JSON status file other processes (dashboard, crash test) can read at any time. */
export function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeAtomic(file, JSON.stringify(value, null, 2));
}
