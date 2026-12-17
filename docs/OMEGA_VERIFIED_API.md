# Omega API used by this project

Everything below was read from the type definitions of `@future-agi/omega-core` **1.4.2** and then
executed on Node 22.23.5 (Linux) on 17 December 2026. If it is not on this page, it has not been
verified: check the `.d.ts` file and prove it with a test before using it.

Install only from the `@future-agi` scope. The Omega documentation shows `@omega/core` in some
examples; the hackathon rules say never to install from `@omega`.

## Packages

| Package | Version | Used here |
| --- | --- | --- |
| `@future-agi/omega-core` | 1.4.2 | Yes |
| `@future-agi/omega-sdk` | 1.4.2 | No (exists on npm) |
| `@future-agi/omega-memory` | 1.4.2 | Installed as a dependency of core |

Requires Node.js 22.18 or later.

## Durable work queue

```ts
import { createWorkQueue, createWorkQueueSqliteEventStore } from "@future-agi/omega-core/harness-os-process-queue";

const queue = createWorkQueue({
  eventStore: createWorkQueueSqliteEventStore({ databasePath: "queue.db" }),
  leaseVisibilityMs: 15_000, // default 30 000
});
```

Observed behaviour:

- `queue.enqueue({ idempotencyKey, kind, payload, maxAttempts? })` returns `{ item, deduped }`.
  A second enqueue with the same key returns the existing item with `deduped: true`, including
  after the item is `done` and after the process restarts.
- `queue.lease(workerId)` returns `{ item, leaseId }` or `undefined`. A leased item is not handed
  out again until its lease expires.
- `queue.renewLease(leaseId)`, `queue.complete(leaseId, { result })`,
  `queue.fail(leaseId, error, { retryable, retryInMs })`, `queue.defer(leaseId, reason, { retryInMs })`.
- `queue.expireLeases()` returns the items whose lease ran out. After a killed worker, the item
  came back `queued` with `attempts` raised by one.
- After `maxAttempts` failures the item is `dead` and appears in `queue.listDead()`.
- `queue.list({ state })`, `queue.listDead()`, `queue.close?.()`.
- In the types but not exercised here: `queue.get(id)`, `queue.refresh()` (re-read events written
  by another process), `queue.listEvents()`.
- Item states: `queued`, `leased`, `done`, `failed`, `dead`.
- Uses Node's built-in `node:sqlite`, which prints an experimental warning; the npm scripts pass
  `--no-warnings`.

## Checkpointed workflows

```ts
import { AgentWorkflowRunner, createOmega, defineWorkflow, tool, toolStep } from "@future-agi/omega-core";

const myTool = tool({
  name: "probe_snapshot",
  description: "monitor: snapshot",
  inputSchema: { type: "object", additionalProperties: true }, // a step receives the previous step's output
  annotations: { idempotent: true },
  execute: async () => ({ ok: true }),
});

const workflow = defineWorkflow({ name: "demo", steps: [toolStep(myTool.name, myTool)] }).workflow;

const runner = new AgentWorkflowRunner({
  runtime: createOmega({ tools: [myTool] }).runtime,
  journal: false,
  onCheckpoint: (checkpoint) => save(checkpoint),
});

const out = await runner.run(workflow, { input: { taskId: "t1" } });
const resumed = await runner.resume(workflow, { input: { taskId: "t1" } }, { checkpoint: saved });
```

Observed behaviour:

- `defineWorkflow` adds an `input` and a `final` node around the steps and returns
  `{ workflow, agents, tools }`; pass `.workflow` to the runner.
- `onCheckpoint` fires after every superstep with `phase` `after_superstep`, then `finished`, or
  `failed` when a step throws. A checkpoint has `completedNodeIds` and `nextNodeIds`.
- `resume` from an `after_superstep` checkpoint runs only the remaining steps. `resume` from a
  `failed` checkpoint re-runs the failed step. Resuming a `finished` checkpoint is not useful
  (the kernel short-circuits it).
- A tool that throws makes the run end with `status: "failed"` and `output.error` holding the
  message.
- `new OmegaRuntime({ tools: [...] })` with a plain array fails ("tools.get is not a function");
  use `createOmega({ tools }).runtime`.
- An empty `inputSchema: {}` rejects the previous step's output as "not an allowed property"; use
  the schema above.
- With `journal: false` Omega does not replay tool calls itself; this project replays finished
  steps from its own ledger instead.

## Seen in the type definitions but not run here

Use only after verifying: `agentStep`, `agent`, `runAgent`, `defineCrew`, `createProviderFromModel`
(`vendor:model` strings such as `ollama:<model>`; the types mention `OLLAMA_HOST`),
`DurableRunController`, `DurableRunWorker`, `SqliteDurableRunStore.open(path)`,
`FileOmegaDurableTaskJournalStore`, `echoModel` (a test double: never present its output as real
agent work), and `@future-agi/omega-core/testing` (`scriptedModel`, `functionModel`).
