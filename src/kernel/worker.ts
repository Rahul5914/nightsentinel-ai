import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { redact } from "../redact.ts";
import type { WorkQueue } from "@future-agi/omega-core/harness-os-process-queue";
import type { Config } from "../config.ts";
import type { Logger } from "../log.ts";
import { runPipeline, type PipelineDef, type PipelineResult, type TaskRef } from "./pipeline.ts";
import { type CheckpointStore, type JsonObject, type Ledger, writeJsonAtomic } from "./store.ts";

export interface WorkerStats {
  readonly startedAt: string;
  tasksSucceeded: number;
  tasksFailed: number;
  tasksDead: number;
  tasksRecovered: number;
  tasksResumed: number;
  stepsExecuted: number;
  stepsSkipped: number;
  /** Summed from step outputs that carry a `usage` object. Stays 0 until model-backed steps exist. */
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
}

export interface WorkerOptions {
  readonly config: Config;
  readonly queue: WorkQueue;
  readonly pipelines: readonly PipelineDef[];
  readonly checkpoints: CheckpointStore;
  readonly ledger: Ledger;
  readonly log: Logger;
  /** Stop once nothing is queued or claimed. Without it the worker waits for more work. */
  readonly idleExit?: boolean;
  /** Stop taking new tasks at this time (epoch ms). */
  readonly deadline?: number;
  /** Abort to shut down gracefully: the current step finishes, then the task is handed back. */
  readonly signal?: AbortSignal;
  /** Called on every poll, before a task is taken. Night mode uses it to check the repository. */
  readonly onTick?: () => Promise<void> | void;
}

function addUsage(stats: WorkerStats, outputs: Record<string, JsonObject>, steps: readonly string[]): void {
  for (const step of steps) {
    const usage = outputs[step]?.usage as { tokensIn?: number; tokensOut?: number; costUsd?: number } | undefined;
    stats.tokensIn += usage?.tokensIn ?? 0;
    stats.tokensOut += usage?.tokensOut ?? 0;
    stats.costUsd += usage?.costUsd ?? 0;
  }
}

export function heartbeatFile(dataDir: string): string {
  return path.join(dataDir, "heartbeat.json");
}

// A checkpointed finalizer runs after the lease loop (or on explicit request). It must
// never claim unrelated work, expire a lease or overwrite the last worker heartbeat.
type Finalizer = Pick<WorkerOptions, "config" | "checkpoints" | "ledger" | "log"> & {
  finalizer: PipelineDef;
  task: TaskRef;
};

export function runWorker(options: Finalizer): Promise<PipelineResult>;
export function runWorker(options: WorkerOptions): Promise<WorkerStats>;
/**
 * The night-shift loop: recover expired claims, take one task, run its pipeline with a live lease,
 * and settle it. A task whose worker died is re-queued by the lease expiry and resumes from its
 * checkpoint; a task that keeps failing is dead-lettered after `maxAttempts`.
 */
export async function runWorker(options: WorkerOptions | Finalizer): Promise<WorkerStats | PipelineResult> {
  if ("finalizer" in options) {
    return runPipeline(options.finalizer, options.task, { ...options, defaultStepTimeoutMs: options.config.stepTimeoutMs });
  }
  const { config, queue, log, ledger, checkpoints } = options;
  const pipelines = new Map(options.pipelines.map((def) => [def.kind, def]));
  const stats: WorkerStats = {
    startedAt: new Date().toISOString(),
    tasksSucceeded: 0,
    tasksFailed: 0,
    tasksDead: 0,
    tasksRecovered: 0,
    tasksResumed: 0,
    stepsExecuted: 0,
    stepsSkipped: 0,
    tokensIn: 0,
    tokensOut: 0,
    costUsd: 0,
  };
  let current: { taskId: string; step?: string } | undefined;
  const stopping = () => options.signal?.aborted === true;

  const beat = (state: "idle" | "working" | "stopped") => {
    const memory = process.memoryUsage();
    const ts = new Date().toISOString();
    const resources = {
      rssMb: Math.round(memory.rss / 1_048_576),
      heapUsedMb: Math.round(memory.heapUsed / 1_048_576),
      cpuUserMs: Math.round(process.cpuUsage().user / 1000),
    };
    writeJsonAtomic(heartbeatFile(config.dataDir), {
      ts,
      pid: process.pid,
      workerId: redact(config.workerId),
      ...(options.deadline === undefined ? {} : { deadline: options.deadline }),
      state,
      current: current ?? null,
      uptimeSec: Math.round(process.uptime()),
      ...resources, stats,
    });
    log.log({ agent: "worker", event: "worker.heartbeat", msg: state, data: { ts, ...resources } });
  };

  log.log({ agent: "worker", event: "worker.started", msg: `worker ${config.workerId} started (pid ${process.pid})` });

  while (!stopping()) {
    if (options.deadline !== undefined && Date.now() >= options.deadline) {
      log.log({ agent: "worker", event: "worker.deadline", msg: "run window is over; taking no more tasks" });
      break;
    }
    await options.onTick?.();
    // A remote poll can outlast the window or receive a shutdown request.
    if (stopping() || (options.deadline !== undefined && Date.now() >= options.deadline)) continue;

    for (const item of queue.expireLeases()) {
      stats.tasksRecovered += item.state === "queued" ? 1 : 0;
      stats.tasksDead += item.state === "dead" ? 1 : 0;
      log.log({
        level: "warn",
        agent: "recovery",
        event: item.state === "dead" ? "task.dead" : "task.recovered",
        taskId: item.id,
        msg: item.state === "dead" ? "claim expired and attempts are used up; moved to the dead-letter list" : "claim expired without a result (worker died?); task re-queued",
        data: { attempts: item.attempts },
      });
    }

    // Never lease (and thus never spend attempts on) overflow. A retry belongs to
    // the same admission; completed repair steps can finish downstream work for free.
    const queued = queue.list({ state: "queued" });
    let eligible = queued;
    if (queued.some((item) => item.kind === "repair")) {
      const noon = new Date(Date.now());
      if (noon.getHours() < 12) noon.setDate(noon.getDate() - 1);
      noon.setHours(12, 0, 0, 0);
      const repairs = ledger.all().filter((entry) => entry.step === "repair");
      const started = new Set(repairs.filter((e) => e.phase === "started" && Date.parse(e.ts) >= noon.getTime()).map((e) => e.taskId));
      if (started.size >= config.maxRepairsPerNight) {
        const completed = new Set(repairs.filter((e) => e.phase === "completed").map((e) => e.taskId));
        eligible = queued.filter((item) => item.kind !== "repair" || started.has(item.id) || completed.has(item.id));
      }
    }
    let leased;
    if (eligible === queued) leased = queue.lease(config.workerId);
    else {
      for (const { idempotencyKey } of eligible) {
        leased = queue.lease(config.workerId, { idempotencyKey });
        if (leased) break;
      }
    }
    if (!leased) {
      const waiting = eligible.length + queue.list({ state: "leased" }).length;
      if (options.idleExit && waiting === 0) {
        break;
      }
      beat("idle");
      const wait = options.deadline === undefined ? config.pollIntervalMs : Math.min(config.pollIntervalMs, options.deadline - Date.now());
      try { await sleep(Math.max(0, wait), undefined, { signal: options.signal }); }
      catch (error) { if (!stopping()) throw error; }
      continue;
    }

    const { item, leaseId } = leased;
    const singleAttempt = config.maxAttempts === 1;
    if (singleAttempt && item.attempts > 0) {
      queue.fail(leaseId, "Single attempt exhausted after lease expiry", { retryable: false });
      stats.tasksFailed++;
      continue;
    }
    const pipeline = pipelines.get(item.kind);
    if (!pipeline) {
      queue.fail(leaseId, `no pipeline for kind "${item.kind}"`, { retryable: false });
      stats.tasksFailed += 1;
      log.log({ level: "error", agent: "worker", event: "task.unknown_kind", taskId: item.id, msg: `no pipeline for kind "${item.kind}"` });
      continue;
    }

    current = { taskId: item.id };
    beat("working");
    log.log({ agent: "worker", event: "task.claimed", taskId: item.id, msg: `claimed ${item.kind} (attempt ${item.attempts})`, data: { key: item.idempotencyKey } });

    const renew = setInterval(() => {
      try {
        queue.renewLease(leaseId);
        beat("working");
      } catch (error) {
        log.log({ level: "warn", agent: "worker", event: "lease.renew_failed", taskId: item.id, msg: String(error) });
      }
    }, Math.max(100, Math.floor(config.leaseVisibilityMs / 3)));

    let result;
    try {
      result = await runPipeline(
        pipeline,
        { id: item.id, kind: item.kind, idempotencyKey: item.idempotencyKey, payload: item.payload as JsonObject },
        {
          checkpoints,
          ledger,
          log,
          defaultStepTimeoutMs: config.stepTimeoutMs,
          shouldStop: stopping,
          onStep: (step) => {
            current = step ? { taskId: item.id, step } : { taskId: item.id };
            beat("working");
          },
        },
      );
    } catch (error) {
      result = { status: "failed" as const, resumed: false, error: error instanceof Error ? error.message : String(error), executed: [], skipped: [] };
    } finally {
      clearInterval(renew);
    }

    stats.stepsExecuted += result.executed.length;
    stats.stepsSkipped += result.skipped.length;
    stats.tasksResumed += result.resumed ? 1 : 0;
    addUsage(stats, ledger.outputs(item.id), result.executed);

    // A suspended process can wake after its lease expired, before the renewal timer runs.
    // Never acknowledge stale work. Let the normal expiry loop reconcile the checkpoint.
    try {
      queue.renewLease(leaseId);
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "lease_expired") throw error;
      log.log({ level: "warn", agent: "recovery", event: "lease.expired", taskId: item.id, msg: "Lease expired before settlement" });
      current = undefined;
      continue;
    }
    if (result.status === "succeeded") {
      queue.complete(leaseId, { result: { executed: [...result.executed], skipped: [...result.skipped], resumed: result.resumed } });
      stats.tasksSucceeded += 1;
      log.log({ agent: "worker", event: "task.succeeded", taskId: item.id, msg: `task done (ran ${result.executed.length} steps, reused ${result.skipped.length})` });
    } else if (result.status === "stopped") {
      queue.defer(leaseId, "worker shutting down", { retryInMs: 0 });
      log.log({ agent: "worker", event: "task.handed_back", taskId: item.id, msg: "shutdown requested; task handed back at a step boundary" });
    } else {
      const after = queue.fail(leaseId, redact(result.error ?? "failed"), { retryable: !singleAttempt && (result.retryable ?? true), retryInMs: config.pollIntervalMs });
      stats.tasksFailed += 1;
      stats.tasksDead += after.state === "dead" ? 1 : 0;
      const terminal = after.state === "dead" || after.state === "failed";
      log.log({
        level: "error",
        agent: "worker",
        event: terminal ? `task.${after.state}` : "task.retry_scheduled",
        taskId: item.id,
        msg: terminal ? `task failed for good after ${after.attempts} attempts: ${result.error}` : `task failed (${result.error}); it will be retried`,
        data: { attempts: after.attempts },
      });
    }
    current = undefined;
  }

  beat("stopped");
  log.log({ agent: "worker", event: "worker.stopped", msg: "worker stopped", data: { ...stats } });
  return stats;
}
