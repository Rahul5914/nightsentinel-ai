import assert from "node:assert/strict";
import { test } from "node:test";
import { runPipeline, type PipelineDef, type TaskRef } from "../src/kernel/pipeline.ts";
import { openQueue } from "../src/kernel/store.ts";
import { runWorker } from "../src/kernel/worker.ts";
import { logEvents, testConfig, testKernel } from "./helpers.ts";

const task: TaskRef = { id: "task-1", kind: "demo", idempotencyKey: "k1", payload: {} };

function demoPipeline(calls: string[], failOn?: { step: string; times: number }): PipelineDef {
  let failures = failOn?.times ?? 0;
  const step = (id: string) => ({
    id,
    agent: "tester",
    run: async () => {
      calls.push(id);
      if (failOn?.step === id && failures > 0) {
        failures -= 1;
        throw new Error(`${id} broke`);
      }
      return { did: id };
    },
  });
  return { kind: "demo", steps: [step("one"), step("two"), step("three")] };
}

test("queue: the same idempotency key is queued once and survives a reopen", () => {
  const config = testConfig();
  const first = openQueue(config.dataDir, 1_000);
  const a = first.enqueue({ idempotencyKey: "same", kind: "demo", payload: {} });
  const b = first.enqueue({ idempotencyKey: "same", kind: "demo", payload: {} });
  assert.equal(a.deduped, false);
  assert.equal(b.deduped, true);
  assert.equal(b.item.id, a.item.id);
  first.close?.();

  const reopened = openQueue(config.dataDir, 1_000);
  assert.equal(reopened.list().length, 1);
  assert.equal(reopened.enqueue({ idempotencyKey: "same", kind: "demo", payload: {} }).deduped, true);
});

test("pipeline: runs every step once, in order, with a checkpoint and ledger entry each", async () => {
  const kernel = testKernel();
  const calls: string[] = [];
  const result = await runPipeline(demoPipeline(calls), task, { ...kernel, defaultStepTimeoutMs: 5_000 });
  assert.equal(result.status, "succeeded");
  assert.equal(result.resumed, false);
  assert.deepEqual(calls, ["one", "two", "three"]);
  assert.deepEqual(result.executed, ["one", "two", "three"]);
  assert.equal(kernel.checkpoints.load(task.id)?.phase, "finished");
  assert.deepEqual(kernel.ledger.outputs(task.id), { one: { did: "one" }, two: { did: "two" }, three: { did: "three" } });
});

test("pipeline: after a failure, a second run resumes and does not redo finished steps", async () => {
  const kernel = testKernel();
  const calls: string[] = [];
  const pipeline = demoPipeline(calls, { step: "two", times: 1 });
  const first = await runPipeline(pipeline, task, { ...kernel, defaultStepTimeoutMs: 5_000 });
  assert.equal(first.status, "failed");
  assert.match(first.error ?? "", /two broke/);

  const second = await runPipeline(pipeline, task, { ...kernel, defaultStepTimeoutMs: 5_000 });
  assert.equal(second.status, "succeeded");
  assert.equal(second.resumed, true);
  assert.deepEqual(calls, ["one", "two", "two", "three"], "step one ran exactly once");
  assert.ok(logEvents(kernel.config).includes("task.resumed"));
});

test("pipeline: a step already in the ledger is reused even when its checkpoint was lost", async () => {
  const kernel = testKernel();
  kernel.ledger.append({ taskId: task.id, step: "one", agent: "tester", phase: "completed", output: { did: "earlier" } });
  const calls: string[] = [];
  const result = await runPipeline(demoPipeline(calls), task, { ...kernel, defaultStepTimeoutMs: 5_000 });
  assert.equal(result.status, "succeeded");
  assert.deepEqual(calls, ["two", "three"]);
  assert.deepEqual(result.skipped, ["one"]);
});

test("pipeline: a finished checkpoint is acknowledged without running anything", async () => {
  const kernel = testKernel();
  const calls: string[] = [];
  await runPipeline(demoPipeline(calls), task, { ...kernel, defaultStepTimeoutMs: 5_000 });
  calls.length = 0;
  const again = await runPipeline(demoPipeline(calls), task, { ...kernel, defaultStepTimeoutMs: 5_000 });
  assert.equal(again.status, "succeeded");
  assert.deepEqual(calls, []);
});

test("pipeline: a step that runs too long is timed out and the task fails", async () => {
  const kernel = testKernel();
  const slow: PipelineDef = {
    kind: "demo",
    steps: [{ id: "slow", agent: "tester", timeoutMs: 100, run: () => new Promise((resolve) => setTimeout(() => resolve({}), 2_000)) }],
  };
  const result = await runPipeline(slow, task, { ...kernel, defaultStepTimeoutMs: 5_000 });
  assert.equal(result.status, "failed");
  assert.match(result.error ?? "", /timed out after 100 ms/);
});

test("pipeline: rejects step ids that are not plain identifiers", async () => {
  const kernel = testKernel();
  const bad: PipelineDef = { kind: "demo", steps: [{ id: "rm -rf", agent: "tester", run: async () => ({}) }] };
  await assert.rejects(runPipeline(bad, task, { ...kernel, defaultStepTimeoutMs: 5_000 }), /Invalid step id/);
});

test("worker: drains the queue, retries a failed task and finishes it", async () => {
  const kernel = testKernel();
  const calls: string[] = [];
  kernel.queue.enqueue({ idempotencyKey: "a", kind: "demo", payload: {} });
  const stats = await runWorker({ ...kernel, pipelines: [demoPipeline(calls, { step: "two", times: 1 })], idleExit: true });
  assert.equal(stats.tasksSucceeded, 1);
  assert.equal(stats.tasksFailed, 1);
  assert.equal(stats.tasksResumed, 1);
  assert.deepEqual(calls, ["one", "two", "two", "three"]);
  assert.equal(kernel.queue.list({ state: "done" }).length, 1);
});

test("worker: a task that always fails is dead-lettered after maxAttempts", async () => {
  const kernel = testKernel(testConfig({ maxAttempts: 2 }));
  const calls: string[] = [];
  kernel.queue.enqueue({ idempotencyKey: "a", kind: "demo", payload: {}, maxAttempts: 2 });
  const stats = await runWorker({ ...kernel, pipelines: [demoPipeline(calls, { step: "one", times: 99 })], idleExit: true });
  assert.equal(stats.tasksSucceeded, 0);
  assert.equal(stats.tasksDead, 1);
  assert.equal(kernel.queue.listDead().length, 1);
  assert.ok(calls.length <= 3, `bounded retries, got ${calls.length}`);
  assert.ok(logEvents(kernel.config).includes("task.dead"));
});

test("worker: an unknown task kind fails without blocking the queue", async () => {
  const kernel = testKernel();
  kernel.queue.enqueue({ idempotencyKey: "x", kind: "mystery", payload: {} });
  kernel.queue.enqueue({ idempotencyKey: "y", kind: "demo", payload: {} });
  const stats = await runWorker({ ...kernel, pipelines: [demoPipeline([])], idleExit: true });
  assert.equal(stats.tasksSucceeded, 1);
  assert.ok(logEvents(kernel.config).includes("task.unknown_kind"));
});

test("worker: a shutdown request hands the task back at a step boundary and a later worker finishes it", async () => {
  const kernel = testKernel();
  const stop = new AbortController();
  const calls: string[] = [];
  const pipeline: PipelineDef = {
    kind: "demo",
    steps: ["one", "two", "three"].map((id) => ({
      id,
      agent: "tester",
      run: async () => {
        calls.push(id);
        if (id === "one") {
          stop.abort(); // The request arrives while step one is running.
        }
        return {};
      },
    })),
  };
  kernel.queue.enqueue({ idempotencyKey: "a", kind: "demo", payload: {} });
  const first = await runWorker({ ...kernel, pipelines: [pipeline], idleExit: true, signal: stop.signal });
  assert.deepEqual(calls, ["one"], "the running step finished and no new step started");
  assert.equal(first.tasksSucceeded, 0);
  assert.ok(logEvents(kernel.config).includes("task.handed_back"));

  const second = await runWorker({ ...kernel, pipelines: [pipeline], idleExit: true });
  assert.equal(second.tasksSucceeded, 1);
  assert.deepEqual(calls, ["one", "two", "three"]);
});

test("worker: stops at the deadline and writes a heartbeat with resource numbers", async () => {
  const kernel = testKernel();
  const deadline = Date.now() - 1;
  const stats = await runWorker({ ...kernel, pipelines: [demoPipeline([])], deadline });
  assert.equal(stats.tasksSucceeded, 0);
  const fs = await import("node:fs");
  const { heartbeatFile } = await import("../src/kernel/worker.ts");
  const beat = JSON.parse(fs.readFileSync(heartbeatFile(kernel.config.dataDir), "utf8")) as Record<string, unknown>;
  assert.equal(beat.state, "stopped");
  assert.equal(beat.deadline, deadline);
  assert.equal(typeof beat.rssMb, "number");
  assert.ok(logEvents(kernel.config).includes("worker.deadline"));
});

test("worker: adds up token usage reported by steps", async () => {
  const kernel = testKernel();
  const pipeline: PipelineDef = {
    kind: "demo",
    steps: [{ id: "think", agent: "triage", run: async () => ({ usage: { tokensIn: 120, tokensOut: 30, costUsd: 0 } }) }],
  };
  kernel.queue.enqueue({ idempotencyKey: "a", kind: "demo", payload: {} });
  const stats = await runWorker({ ...kernel, pipelines: [pipeline], idleExit: true });
  assert.equal(stats.tokensIn, 120);
  assert.equal(stats.tokensOut, 30);
});
