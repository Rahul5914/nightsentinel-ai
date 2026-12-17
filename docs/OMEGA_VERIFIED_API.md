# Omega API used by this project

The kernel was checked against `@future-agi/omega-core` **1.4.2** on Node 22.23.5 (Linux).
Step 07 checked the installed declarations, loaded the named runtime exports and exercised them
on Node 24.11.1 (Windows), 17 December 2026. If it is not on this page, it has not been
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
- Step 11: a late `queue.renewLease(leaseId)` throws with `code: "lease_expired"`. [A real stalled-worker test](../test/hardening.test.ts) covers expiry before settlement, re-lease and acknowledgement of an already finished checkpoint.
- `queue.expireLeases()` returns the items whose lease ran out. After a killed worker, the item
  came back `queued` with `attempts` raised by one.
- `maxAttempts` is a **positive retry budget**. The installed queue dead-letters when failures
  **exceed** the budget: 1, 2 and 3 produced 2, 3 and 4 claims, respectively. Zero was rejected.
  `probe`, `scan` and `repair` subtract one from the configured total; at a total of one the worker makes
  failures terminal (`failed`) and does not run a second attempt after expiry.
- `queue.lease(workerId, { idempotencyKey })` restricts the lease to one key. Verified against
  `dist/harness-os/process-queue/types.d.ts` and the overflow test: an eligible scan ran while an
  older repair stayed queued at zero attempts. `queue.list()` includes terminal failures, whose
  keys Omega can release. The scan checks that history before submitting work again.
- `queue.list({ state })`, `queue.listDead()`, `queue.close?.()`.
- Step 08: `test/server.test.ts` uses separate SQLite connections. `queue.refresh(): void` before
  `queue.list()` picks up another writer's enqueue, claim, completion and failure. `queue.listEvents()`
  returns the ordered events; the writer observes no new events from API reads.
- `dist/harness-os/process-queue/{index,types,events,sqlite-store}.d.ts` confirms the SQLite factory
  has no read-only option. `src/api/data.ts` uses `DatabaseSync` with `readOnly: true` on the same
  `queue.db` and supplies `createWorkQueue({ eventStore })` with `load()`, `loadAfter(seq)`, a
  throwing `append` and `close()`. The adapter follows 1.4.2's `sqlite-store.js` layout: read
  `omega_work_queue_events.payload_json` by ascending `event_seq` (starting at zero), validate
  with `isWorkQueueEvent(value)` and let Omega replay. Recheck this layout on any Omega upgrade.
- In the types but not exercised here: `queue.get(id)`.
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

## Step 07: optional Ollama review

`scripts/omega-ollama.ts` is the five-line local spike, not part of the offline test suite. With
`NS_MODEL=ollama:gemma3:4b` the installed model returned `OK` for `Ping`, with a succeeded
`review` node of kind `agent`. A bare runner given only `.workflow` and the app runtime instead
failed with `references unknown agent`. Pass the **whole bundle** to the app:

```ts
import { agent, agentStep, createOmega, createProviderFromModel, defineWorkflow } from "@future-agi/omega-core";
const reviewer = agent({ name: "Review", instructions, model, tools: [] });
const bundle = defineWorkflow({ name: "triage-review", steps: [agentStep("review", reviewer)] });
const provider = createProviderFromModel(model, { env: { OLLAMA_HOST }, fetch, totalTimeoutMs: 60_000 });
const result = await createOmega({ providers: [provider] }).runWorkflow(bundle, fencedInput, { signal });
```

Checked `dist/framework.d.ts`, `models.d.ts`, `types.d.ts` and `workflow.d.ts`. The final
`result.output` is text, not a token ledger. `src/agents/triage-review.ts` registers a nonstreaming
provider forwarding `generate(request)` to the installed adapter, accumulating its reported
`usage.inputTokens` and `usage.outputTokens`. No hosted billing estimate is inferred. The
`test/scan-repair.test.ts` fixture injects Ollama HTTP responses, not a fake Omega runtime, and
checks both counts through `runWorker`, fencing, downgrade-only policy and offline fallback.
The outer `triage_review` tool step checkpoints the checked decisions and usage.

## Seen in the type definitions but not run here

Use only after verifying: `runAgent`, `defineCrew`,
`DurableRunController`, `DurableRunWorker`, `SqliteDurableRunStore.open(path)`,
`FileOmegaDurableTaskJournalStore`, `echoModel` (a test double: never present its output as real
agent work), and `@future-agi/omega-core/testing` (`scriptedModel`, `functionModel`).
