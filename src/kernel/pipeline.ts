import {
  AgentWorkflowRunner,
  createOmega,
  defineWorkflow,
  tool,
  toolStep,
  type AgentWorkflowCheckpoint,
} from "@future-agi/omega-core";
import type { Logger } from "../log.ts";
import type { CheckpointStore, JsonObject, Ledger } from "./store.ts";

export interface TaskRef {
  /** The queue item id. Stable across restarts and retries. */
  readonly id: string;
  readonly kind: string;
  readonly idempotencyKey: string;
  readonly payload: JsonObject;
}

export interface StepContext {
  readonly task: TaskRef;
  /** Outputs of the steps that already completed for this task, by step id. Survives restarts. */
  readonly previous: Readonly<Record<string, JsonObject>>;
  /** Aborted when the step runs out of time. */
  readonly signal: AbortSignal;
  readonly log: Logger;
}

/**
 * One checkpointed unit of work, owned by one agent role.
 *
 * A step must be safe to run again: a kill can land after its effect and before its record. Check
 * for the effect first (branch exists, pull request exists, file written) and reuse it.
 */
export interface StepDef {
  /** Letters, digits and `_` only. Unique in the pipeline. */
  readonly id: string;
  /** The agent role that owns the step, for example `monitor`. */
  readonly agent: string;
  readonly timeoutMs?: number;
  run(ctx: StepContext): Promise<JsonObject>;
}

export interface PipelineDef {
  /** Matches the queue item `kind`. */
  readonly kind: string;
  readonly steps: readonly StepDef[];
}

export interface PipelineDeps {
  readonly checkpoints: CheckpointStore;
  readonly ledger: Ledger;
  readonly log: Logger;
  readonly defaultStepTimeoutMs: number;
  /** Checked before each step: when it returns true the step is not started and the task is handed back. */
  readonly shouldStop?: () => boolean;
  readonly onStep?: (step: string | undefined) => void;
}

export interface PipelineResult {
  readonly status: "succeeded" | "failed" | "stopped";
  /** True when the run continued from a saved checkpoint instead of starting from the first step. */
  readonly resumed: boolean;
  readonly error?: string;
  readonly retryable?: boolean;
  /** Steps that actually executed in this process, in order. */
  readonly executed: readonly string[];
  /** Steps whose recorded result was reused. */
  readonly skipped: readonly string[];
}

/** Policy refusals must not spend another attempt, even after Omega serializes the error. */
export class NonRetryableError extends Error {
  override readonly name = "NonRetryableError";
  readonly retryable = false;
  /** Structured evidence for a failed step; never treated as a completed result. */
  readonly output?: JsonObject;
}

export class StepTimeoutError extends Error {
  override readonly name = "StepTimeoutError";
}

/** Thrown inside a step slot to hand the task back at a clean boundary during shutdown. */
export class StopRequested extends Error {
  override readonly name = "StopRequested";
}

const STEP_ID = /^\w{1,48}$/;

async function withTimeout<T>(ms: number, label: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new StepTimeoutError(`${label} timed out after ${ms} ms`));
    }, ms);
  });
  try {
    return await Promise.race([work(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs one task through its pipeline as an Omega workflow: one tool step per `StepDef`, a checkpoint
 * saved after every step, and `resume` from the saved checkpoint when one exists.
 */
export async function runPipeline(def: PipelineDef, task: TaskRef, deps: PipelineDeps): Promise<PipelineResult> {
  const executed: string[] = [];
  const skipped: string[] = [];
  let stopped = false;
  let retryable = true;

  // A kill after recording a terminal refusal but before queue.fail must not
  // turn a red gate or failed suite into a fresh authorization attempt.
  const terminal = deps.ledger.forTask(task.id).find((entry) => entry.phase === "failed" && entry.retryable === false);
  if (terminal) {
    return { status: "failed", resumed: true, retryable: false, error: terminal.error, executed, skipped };
  }

  for (const step of def.steps) {
    if (!STEP_ID.test(step.id)) {
      throw new Error(`Invalid step id "${step.id}": use letters, digits and underscores.`);
    }
  }

  const tools = def.steps.map((step) =>
    tool({
      name: `${def.kind}_${step.id}`,
      description: `${step.agent}: ${step.id}`,
      inputSchema: { type: "object", additionalProperties: true },
      annotations: { idempotent: true },
      execute: async () => {
        const base = { taskId: task.id, step: step.id, agent: step.agent };
        const done = deps.ledger.completed(task.id, step.id);
        if (done) {
          skipped.push(step.id);
          deps.ledger.append({ ...base, phase: "skipped" });
          deps.log.log({ ...base, event: "step.skipped", msg: `${step.id} already completed at ${done.ts}; reusing its result` });
          return (done.output ?? {}) as never;
        }
        if (deps.shouldStop?.()) {
          stopped = true;
          throw new StopRequested(`stop requested before ${step.id}`);
        }
        deps.onStep?.(step.id);
        deps.ledger.append({ ...base, phase: "started" });
        deps.log.log({ ...base, event: "step.started", msg: `${step.id} started` });
        const startedAt = Date.now();
        try {
          const output = await withTimeout(step.timeoutMs ?? deps.defaultStepTimeoutMs, step.id, (signal) =>
            step.run({ task, previous: deps.ledger.outputs(task.id), signal, log: deps.log }),
          );
          const durationMs = Date.now() - startedAt;
          const recorded = deps.ledger.append({ ...base, phase: "completed", output, durationMs });
          executed.push(step.id);
          deps.log.log({ ...base, event: "step.completed", msg: `${step.id} completed in ${durationMs} ms`, data: { durationMs } });
          // Omega also persists tool results in the checkpoint, not only in our ledger.
          return recorded.output as never;
        } catch (error) {
          if (error instanceof NonRetryableError) retryable = false;
          const message = error instanceof Error ? error.message : String(error);
          const output = error instanceof NonRetryableError ? error.output : undefined;
          const recorded = deps.ledger.append({ ...base, phase: "failed", error: message, retryable, durationMs: Date.now() - startedAt,
            ...(output ? { output } : {}) });
          deps.log.log({ ...base, level: "error", event: "step.failed", msg: `${step.id} failed: ${message}` });
          throw new Error(recorded.error);
        } finally {
          deps.onStep?.(undefined);
        }
      },
    }),
  );

  const workflow = defineWorkflow({
    name: `nightsentinel-${def.kind}`,
    steps: tools.map((definition) => toolStep(definition.name, definition)),
  }).workflow;

  const runner = new AgentWorkflowRunner({
    runtime: createOmega({ tools }).runtime,
    // Step results are replayed from the ledger above, so Omega's own tool journal is not needed.
    journal: false,
    onCheckpoint: (checkpoint: AgentWorkflowCheckpoint) => {
      deps.checkpoints.save(task.id, checkpoint);
      deps.log.log({
        agent: "recovery",
        event: "checkpoint.saved",
        taskId: task.id,
        msg: `checkpoint ${checkpoint.phase} after [${checkpoint.completedNodeIds.join(", ")}]`,
        data: { phase: checkpoint.phase, superstep: checkpoint.superstep },
      });
    },
  });

  const saved = deps.checkpoints.load(task.id);
  if (saved?.phase === "finished") {
    // Killed between the last checkpoint and the queue acknowledgement: nothing is left to run.
    deps.log.log({ agent: "recovery", event: "task.already_finished", taskId: task.id, msg: "checkpoint says finished; acknowledging without re-running" });
    return { status: "succeeded", resumed: true, executed, skipped };
  }

  const input = { input: { taskId: task.id } };
  if (saved) {
    deps.log.log({
      agent: "recovery",
      event: "task.resumed",
      taskId: task.id,
      msg: `resuming from checkpoint ${saved.phase} after [${saved.completedNodeIds.join(", ")}]`,
      data: { completed: [...saved.completedNodeIds] },
    });
  }
  const output = saved ? await runner.resume(workflow, input, { checkpoint: saved }) : await runner.run(workflow, input);

  if (output.status === "succeeded") {
    return { status: "succeeded", resumed: saved !== undefined, executed, skipped };
  }
  const detail = (output.output as { error?: unknown } | undefined)?.error;
  const error = typeof detail === "string" ? detail : `workflow ended ${output.status}`;
  return { status: stopped ? "stopped" : "failed", resumed: saved !== undefined, error, retryable, executed, skipped };
}
