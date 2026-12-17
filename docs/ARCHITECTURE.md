# Architecture

The diagram shows component relationships, not proof of live integrations. See [verification status](TEST_REPORT.md).

## Overview

```mermaid
flowchart LR
  subgraph Night["Night shift process (node src/cli.ts night)"]
    SCH[Scheduler<br/>checks repo every N minutes]
    Q[(Omega work queue<br/>SQLite, idempotency keys,<br/>leases, dead-letter)]
    W[Worker loop<br/>lease, heartbeat, settle]
    P[Omega workflow runner<br/>one tool step per pipeline step]
    CP[(Checkpoints<br/>one file per task)]
    L[(Ledger + run log<br/>JSONL, redacted)]
  end
  SCH -->|enqueue, deduped| Q
  Q -->|lease| W --> P
  P -->|after every step| CP
  P --> L
  W -->|complete / fail / defer| Q

  subgraph Pipelines
    PR[probe<br/>snapshot, inventory,<br/>fingerprint, record]
    SC[scan<br/>sonar issues, npm audit,<br/>secret scan, triage]
    RP[repair<br/>Tirion fix, tests,<br/>quality gate, draft PR]
  end
  P --- PR
  P --- SC
  P --- RP

  RP -.->|tirion --prompt| T[Tirion]:::ext
  SC -.->|Web API| S[SonarQube Cloud]:::ext
  RP -.->|quality gate| S
  RP -.->|draft PR only| G[GitHub]:::ext

  API[Local API 127.0.0.1] --> D[Dashboard]
  L --> API
  Q --> API
  P --> REP[Morning report]
  L --> REP
  CP --> REP
  Q --> REP
  REP --> API

  classDef todo stroke-dasharray: 5 5
  classDef ext fill:#eee,stroke:#999
```

## Security guards (built, step 01)

`src/security/guards.ts` centralises the checks at the repository and prompt boundaries:

- `safePath` resolves relative names under a trusted root. It rejects escapes, absolute paths, NULs,
  `.git` components and existing symlinks below the root. This is a check at resolution time, not
  protection against another process replacing a path afterwards.
- `assertAllowedCommand` checks argument arrays for Git, npm and Tirion. Git pushes require exactly
  a named remote and a `nightsentinel/<name>` branch. The probe also limits Git to `rev-parse`,
  `ls-files` and `log`, then calls `execFile` without a shell. It does not push or modify branches.
- `wrapUntrusted` fences text and escapes closing tags. `looksLikeInjection` flags instruction-like
  language; a negative result does not make the text trusted.
- `findSecrets` uses the same token patterns as `src/redact.ts`. It returns one finding per kind
  per line (one-based), never a matched value. It does not read the environment.

## Findings and triage (built, step 02)

`src/agents/findings.ts` converts supplied data into `Finding` records without running commands,
reading files or contacting a service. Malformed entries do not discard valid neighbours.

- npm audit produces one finding per package in `vulnerabilities`. `moderate` maps to `medium`.
  Only an explicit nonblank `fixAvailable.version` counts as a known fix, not a boolean flag.
- SonarQube findings use the issue key, map the issue type and severity, and take the file path
  after the first colon in `component`. Locations are optional.
- `findSecrets` matches become high-severity findings. The key uses the first 16 hex digits of
  SHA-256 over the path, line number and token kind concatenated in that order. Neither the matched
  value nor its surrounding text is copied into the finding.

`taskKeyFor` identifies a repair by repository ID and finding key alone. Rewording an advisory
or changing severity does not create a different task key.

`src/agents/triage.ts` ranks critical, high, medium, low and informational findings in that order,
breaking ties by finding key. It returns `needs-human` for instruction-like messages, secrets,
critical findings, dependencies without a fixed version and security hotspots. Other findings
receive `auto-fix`. Each decision includes a one-sentence reason. The scan pipeline optionally runs a tool-free
Omega reviewer on fenced data and accepts only downgrades with a reason. It enqueues the final
auto-fixes with `taskKeyFor`; terminal failures are not silently resubmitted by later scans.

## SonarQube client and quality gate (built, step 03)

`createSonarClient` makes authenticated, read-only requests. Each attempt has its own timeout
(default 10 seconds). Only HTTP 429 and 5xx trigger exponential backoff, with three retries by
default. Errors omit server bodies and transport details. `searchIssues` fetches up to five pages
of 100 raw issues for `findingsFromSonarIssues`, with optional branch and status filters.

`qualityGateStep` checks the pushed branch, falling back to the repair output, task branch or
project default. It returns a `QualityGate` for `OK` or `NONE` and throws on `ERROR`, so the
pipeline cannot advance past a red gate. The standalone `sonar:gate` command is stricter: only
`OK` succeeds. Neither the client nor the step changes the existing probe pipeline.

## One fix, end to end (step 07)

```mermaid
sequenceDiagram
  participant M as monitor
  participant S as security
  participant T as triage
  participant R as repair
  participant V as validator
  participant Q as quality
  participant H as human
  M->>S: new commit on default branch
  S->>T: findings (Sonar issues, npm audit, secrets)
  T->>R: auto-fix findings, one task each (idempotency key per finding)
  T-->>H: needs-human findings go straight to the report
  R->>R: Tirion edits a worktree on nightsentinel/fix-...
  R->>V: commit
  V->>Q: tests pass
  Q->>H: gate OK: draft pull request, awaiting approval
  Q-->>H: gate red or tests fail: no pull request, reason in the report
```

Nothing in the design merges. Approval marks a proposal approved and comments on the pull request.

## Task life cycle (built)

```mermaid
stateDiagram-v2
  [*] --> queued: enqueue (new idempotency key)
  queued --> leased: worker claims it
  leased --> done: every step finished
  leased --> queued: step failed, attempts left
  leased --> queued: lease expired (worker died), resume from checkpoint
  leased --> queued: shutdown requested, handed back at a step boundary
  leased --> failed: terminal refusal or single attempt exhausted
  leased --> dead: retry budget exhausted
  done --> [*]
  dead --> [*]
```

## Recovery rules

- **Step boundary is the unit of recovery.** A checkpoint is saved after every step. A kill loses
  at most the step that was running.
- **Two records per step.** Omega's checkpoint says where to continue; the ledger holds each
  step's output. If a kill lands after a step finished and before its checkpoint was saved, the
  step is found in the ledger and its result is reused instead of running it again.
- **Steps must be repeatable.** A kill can also land after a side effect and before the ledger
  line. So a step looks for its effect first (branch, commit, pull request) and reuses it.
- **Leases, not locks.** A worker renews its lease every third of `NS_LEASE_VISIBILITY_MS`. A dead
  worker stops renewing, and the next `expireLeases()` re-queues the task.
- **Bounded retries.** Probe, scan and repair use a positive Omega retry budget derived from `NS_MAX_ATTEMPTS` (total executions). With one attempt, failures are terminal; with more, exhausted retries dead-letter. Terminal keys are not automatically resubmitted. An expired lease before settlement is reconciled by the normal expiry loop. Torn JSONL lines remain visible as evidence gaps without swallowing the next appended entry.

## Files on disk (`.nightsentinel/`)

| Path | What |
| --- | --- |
| `queue.db` | Omega work queue event log (SQLite) |
| `checkpoints/<task>.json` | Latest Omega workflow checkpoint for the task |
| `ledger.jsonl` | One line per step start, completion, failure or reuse, with the process id |
| `logs/run-YYYY-MM-DD.jsonl` | Timestamped UTC log; heartbeats include RSS, heap and CPU samples, not proof of elapsed time on their own |
| `heartbeat.json` | Worker state, current task and step, memory, CPU, token totals |
| `probes/`, `reports/` | Probe records, timestamped run summaries and dated morning Markdown / JSON pairs |
| `scans/`, `bases/`, `worktrees/` | Detached monitored commits, test baselines and isolated repairs |
| `findings.json`, `proposals.json` | Human findings with decisions and draft proposals with approval state |

## Local dashboard API (step 08)

`npm run api` uses `node:http` on `127.0.0.1` only. `NS_API_PORT` defaults to 4317 (0 selects an
available port). Only `localhost` and `127.0.0.1` Host names are accepted. The only cross-origin
browser client allowed is `http://localhost:5173`. Responses are non-cacheable and redacted;
render all returned content, including Markdown, as untrusted data. Reads are unauthenticated and
intended for a trusted single-user machine. The reader opens the existing Omega SQLite log read-only
and calls `refresh()` before listing. It creates no database, runs no worker and never expires leases.

GET responses are JSON unless noted. Missing collections are `[]`; unavailable measurements are
`null`. Errors have `{error}` without filesystem, parser or transport details.

| Route | Response |
| --- | --- |
| `/api/status` | `{repository, heartbeat, stats, uptimeSec, tokensIn, tokensOut, costUsd}`. Repository is the target folder name. The last worker heartbeat includes `ts`, `state`, `current`, PID, worker ID, memory, CPU and recovery counters in `stats`; it is not a claim that the worker is still alive. |
| `/api/tasks` | `{queued, leased, done, failed, dead}` arrays of `{id, kind, state, attempts, maxAttempts, enqueueAt, lastError?}`. No payloads, results or lease credentials. |
| `/api/ledger?taskId=…` | Timeline array in append order, optionally filtered by exact task ID. Ledger fields except raw step output: `ts`, `taskId`, `step`, `agent`, `phase`, `pid` and optional duration/error/retry fields. |
| `/api/logs?since=…&limit=…` | Last 100 parsed run records by default, oldest first. Optional limit 1–1000; `since` is exclusive, epoch milliseconds or UTC ISO timestamp ending in `Z` with seconds or milliseconds. |
| `/api/events` | `text/event-stream`; new complete JSONL records as JSON `data:` messages, including across daily rotation. No replay; use `/api/logs` for history. |
| `/api/findings` | Array of final triage decisions with nested `finding` from the latest scan with completed `enqueue`; falls back to persisted human referrals without a completed scan. |
| `/api/proposals` | Stored draft proposals with repository, commit, approval and optional `readyForReview`. |
| `/api/quality-gate` | `QualityGate` or `null`, cached 60 seconds including unavailable results and shared with health. With Sonar credentials, uses the project's default gate; otherwise reads the latest ledger gate including its branch. A repair branch gate is **not** evidence about the default branch. |
| `/api/health-score` | `{score, inputs: {gateStatus, open, failedTasks}}` as defined below. |
| `/api/reports` and `/api/reports/:name` | Reverse-sorted Markdown and `morning-YYYY-MM-DD.json` names. Returns `text/markdown` or parsed, redacted JSON. Only direct regular files under `reports/` with one link, checked with `safePath`; invalid names return 400 and missing files 404. |

**Health score.** Start at 100. Subtract 30 for `ERROR`, 10 for `NONE` or unavailable, zero for
`OK`. For each open finding subtract 20 critical, 10 high, 5 medium, 2 low or 0 info. `open` returns
all five counts. Open means non-ignored in the findings snapshot; proposing or approving a draft
is not evidence of a fix. Subtract 5 per `failed` or `dead` queue item (not per retry). Floor at zero.
Without any gate, findings or queue items the score is `null`, not a clean bill of health.

**Decisions.** POST `/api/proposals/:findingKey/approve` or `/api/proposals/:findingKey/reject` with
the key encoded as one path segment, no body or an empty JSON object (16 KiB maximum). Each requires
one `x-nightsentinel-token` matching `NS_API_TOKEN`; missing configuration or invalid credentials give
403. GitHub configuration is required (503). The CLI decision path checks the saved repository, PR
and commit, comments, and requests review only for approval. Success returns the saved proposal.
Repeating a decision reuses it; conflicting, concurrent or stale decisions return 409, unknown
proposals 404. The concurrency guard covers this API process; do not run simultaneous decision
writers. No API route creates, pushes, closes or merges a pull request.

## Operations dashboard (step 09)

`dashboard/` is a local TypeScript and CSS client. Its Vite dev proxy forwards relative `/api/`
requests to loopback. Reads refresh every five seconds, with independent errors per route.
`EventSource` tails `/api/events`; `/api/logs` supplies the initial history and reconnect backfill.
The visible buffer retains up to 300 events, newest first. Agent activity matches the current
heartbeat's PID, task and step with recent step events; last activity is not an active claim.
Heartbeat age turns amber after 30 seconds and red after 90. An expired heartbeat is not evidence
of continued progress. Timed workers include `heartbeat.deadline` (epoch milliseconds); untimed
workers and older heartbeats have no inferred countdown. For a custom HTTPS SonarQube host,
`/api/status` also includes `sonarOrigin` without credentials, path or query.

Counters cover the last worker process. Steps reused refers to `stepsSkipped` (ledger replay),
not all nodes omitted by Omega checkpoint resume. A PID change is marked only within a single
task's ledger. Bugs found are `kind: bug` in the returned snapshot. Tested repairs match those
keys to non-rejected proposals with passing tests and gate. Upstream bugs fixed is unavailable:
Step 08 supplies no resolution evidence. Reports are displayed as text, including plain run summaries.
JSON export contains available route responses, including the merged log window and selected
ledger and Markdown, never decision headers. Decisions re-read and compare the draft before the
header-only POST; only the server authorizes decisions and checks the live pull request.

## Morning report (step 10)

`npm run report` runs the same `runWorker` finalizer as night mode, without polling the queue,
expiring leases or overwriting the last worker heartbeat. The normal night summary is separate.
`buildReportData` reads the existing read-only Omega queue replay, ledger, daily logs, checkpoint
metadata, last heartbeat, optional crash evidence, referrals and proposals. The `morning` pipeline
checkpoints `compose` and `publish` using an identity derived from the snapshot and editor settings.
It excludes its own task records from the next snapshot. A repeat reuses the checked text and can
restore missing files. Each export uses an atomic rename; after a kill between renames run
`npm run report` again. A hard kill cannot run a finalizer by itself.

- The UTC date comes from the last retained execution event (export day if no event exists).
  The snapshot spans the data directory, **not just the latest shift**. Each timed night is listed;
  latest runtime uses its start and end, never the planned hours. Without a timed night the last
  stopped worker's heartbeat supplies its elapsed time. Missing ends, pending work and corrupt
  records are flagged. There is no cross-file transaction: export again after a worker stops.
- `worker.heartbeat` records actual heartbeat timestamps in the run log without console chatter.
  Longest gap compares consecutive available samples, including idle periods between workers;
  fewer than two samples means unknown. Memory, uptime and user CPU are last-process readings,
  not peaks or totals. [Usage](COST_REPORT.md#token-use) excludes reused ledger results.
- Findings are distinct observed keys, not an assertion that they are still open. The ledger
  retains partial scans; `findings.json` supplies saved human referrals. `proposals.json` overrides
  earlier proposal decisions. A failed attempt stays visible even after a successful retry.
  Validation and gate records include failures. The gate is branch-specific, not live status.
  Only same-task PID transitions are shown; a new PID alone is not proof of a crash.
- The optional Ollama editor receives only fenced candidate sentences. Output must reuse exact
  data-bound sentences in their own slots and every number must appear in the snapshot. Invalid
  output cannot change the findings, counts or any body section. Templates work offline.
- The dashboard prefers the latest morning report, refreshes same-day replacements and keeps
  manual selection of older summaries. JSON downloads are offered only for a listed pair.

See [the local crash probe](REAL_MORNING_REPORT.md) and [the illustrative sample](SAMPLE_MORNING_REPORT.md).

## Operational limits

- One worker process at a time is the tested setup. The queue supports more, but concurrent
  workers have not been tested here.
- Recovery waits for the dead worker's lease to expire (default 15 s) before resuming.
- The probe is read-only. Repair pushes only a validated NightSentinel branch. The gate is branch-scoped,
  not an independent attestation of the analyzed SHA. The proposal step rechecks GitHub's branch SHA.
- The worker derives nightly admissions from distinct repair starts in the ledger. Retries of admitted
  tasks do not use another slot; a slot limits tasks, not individual model requests.
- Step 05 still refuses manifest changes and findings without a flagged file. These attempts stop
  before Tirion. A partially edited worktree after a kill requires manual inspection, not automatic reset.
