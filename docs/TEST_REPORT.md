# Test report

## Step 11 — Windows local verification, 17 December 2026

Base `2f308fc91738d1a6fc7387b1469609ea656fb81e` plus local, uncommitted Step 11 edits. Windows x64, PowerShell 5.1.26100.10248, Node 24.11.1, npm 11.6.2, Git 2.56.0.windows.3, installed `@future-agi/omega-core` 1.4.2. No service credentials or repository `.env` were needed. No published revision or remote test result is implied.

| Check | Observed result |
| --- | --- |
| `npm run accept -- acceptance/01-security-guards.test.ts acceptance/02-findings-triage.test.ts` | **14/14** (8 guards, 6 findings/triage); no acceptance edits |
| `npm run check` | TypeScript passed; **136/136** root and **7/7** dashboard tests, zero failures or skips |
| `npm run coverage` | **143/143**; Node reported **98.10% lines**, **90.20% branches**, **96.62% functions**. LCOV: 4,389/4,474 lines across 39 reported files, including five dashboard modules. No `scripts` file appeared in LCOV. The 80% local line threshold applies to reported files, not the full repository or Sonar new code. |
| `npm --prefix dashboard run build` | `tsc --noEmit` and `node assets.ts` passed with root dependencies. Optional Vite was absent. No live browser or visual result claimed. |
| Windows | Parsed all 12 `scripts/win/*.ps1` with the Windows PowerShell parser. `Assert-Node` and `Assert-Installed` passed. Exercised `crash-test.ps1 -Archive`, `night-6h.ps1 -Hours 0.004` and `morning-report.ps1`. `run-tests.ps1` ran acceptance and stopped on the initial check failure; final check and build verified directly. Fresh-install, config creation, initial Git commit, interactive launchers and Tirion build wrapper were not executed. |
| `tirion --version` / `--help` | `0.5.0.983+a793bae22837`; inspected result-json, permission, tool, request-limit, sandbox and timeout flags. [Adapter tests](../test/tirion.test.ts) inject the process. No live headless repair. |
| Credential protection | Git ignore checks covered `.env`, runtime folders, `dashboard/dist` and `lcov.info`; no tracked `.env`, PEM/key or runtime paths in the checked patterns. Filename checks are not a secret scan or history audit. |

**Failure history:** the initial concurrent Windows runs hit `EPERM` creating temporary links/junctions, process-tree shutdown failure, lease expiry during settlement and a dashboard regression on conflicting gate conditions. The worker now reconciles expiration through Omega; branch authorization rejects conflicting conditions, the CLI gate fails and the dashboard retains the service's reported default status. The unchanged link and timeout tests passed when `npm run check` and `npm run coverage` were run serially outside the restrictive sandbox with `NS_SKIP_DOTENV=1`. No test was skipped or relaxed. [New regression cases](../test/hardening.test.ts) include a genuine lease expiry during a blocked event loop.

### Automated process recovery

[Driver](../scripts/crash-test.ts) · [Fixture boundaries](../test/repair-fixture.ts) · [Reproduction and custody](evidence/README.md)

| Captured bytes | Result | SHA-256 |
| --- | --- | --- |
| [Git probe](evidence/probe-crash-2026-12-17T17-31-48-302Z.json) | **10/10 PASS**, `inventory`, PID 19732 → 4180 | `90730f1be9ae242eac114949a96f2ec5deffee5a5059c9b781b6e83fc250677f` |
| [Repair fixture](evidence/repair-fixture-crash-2026-12-17T17-33-09-109Z.json) | **10/10 PASS**, `quality_gate`, PID 2444 → 19120 | `b27b43e1220061ec53d53bc9eb15d4566300ff4051d2c2dbddd169d0e971dd43` |

Both archives matched the originals byte-for-byte. The same interrupted task resumed after lease expiry. The interrupted step started twice, completed once; prior completed steps did not restart. Real local workers, Git and Omega were used. The repair used real worktrees and a local commit, **fixture** editor, npm, GitHub, push and SonarQube. These captures preceded the final late-lease and contradictory-gate adjustments; the final suites included probe crash recovery, stale-lease and repair integration tests. Neither archive is manual or live-service proof.

### Short timed probe only — not rehearsal or endurance

`NS_SKIP_DOTENV=1`, no remote target or model, separate fresh directory, scan interval 2,000 ms and poll 1,000 ms. Observed `night.started` 17:31:40.867Z → `night.ended` 17:31:55.288Z, **14,421 ms**, PID 23812, completed window. One probe completed, six unchanged observations, **zero security scans**. 23 heartbeat samples, longest observed gap 1,162 ms, RSS 187 → 88 MiB. Local UTC log after report re-export: 62 records, 14,578 bytes. This short sample does not establish a memory trend. Private raw files not published. Strict UTF-8 decoding, byte round-trip and absence of NUL/BOM/replacement characters passed for summary, morning Markdown and JSON; both morning files retained the middle dot. The report re-export reused the finished checkpoint.

### Audit findings and live blockers

- [Queue and workflows](../src/kernel/) use the installed Omega implementation, not a second scheduler. Probe attempts now use the same total-budget semantics as scans and repairs. Heartbeats retain resource history, appends preserve torn-line gaps, and recovery checks require correlated task/PID events. A dirty partial edit can still require a person.
- [Git and HTTP adapters](../src/integrations/) bound retries and timeouts; monitor and repair GitHub requests can stop during quota waits. Origin identity is checked before fetch/push. [Review decisions](../src/chores/proposals.ts) require stored green evidence and a matching open PR and tip. The branch gate is not a cryptographic attestation of the analyzed commit. Worktrees do not sandbox project tests; trust one worker and one decision writer. [Threat model](../SECURITY.md).
- [CI](../.github/workflows/ci.yml) scopes the token to the scan step, disables checkout credential persistence and includes repair branch pushes. [Sonar properties](../sonar-project.properties) include the dashboard, LCOV `reportPaths` and gate wait; the previous script coverage exclusion is removed. Both project identifiers are still placeholders. Action availability, scanner import, branch-analysis entitlement, Cloud findings, Vortex and gate status remain unverified. No live dependency audit or token-expiry check.

| Required live evidence | Status |
| --- | --- |
| Main analysis link, revision, Vortex fixes and `npm run sonar:gate` | **Pending**, no credentials used or push made |
| Live Tirion edit, repository tests, branch analysis, GitHub draft and human review | **Pending** |
| Manual terminal-close repair verification and remote effect reconciliation | **Pending**, no manual file |
| 15-minute credentialed rehearsal, rate limits, token validity and resource growth | **Pending**, no rehearsal log |
| Human-only six-hour run: start/end, elapsed, gaps, RSS, tasks, failures, proposals, usage, original segments, hashes and morning report | **Pending**, not started; no values inferred |

Follow the [submission checklist](HACKATHON_SUBMISSION.md) and [operator walkthrough](DEMO_SCRIPT.md). The following is retained history, not a current test result.

## Starter, 17 December 2026

Environment: Linux x64 sandbox, Node.js 22.23.5, npm 10.9, `@future-agi/omega-core` 1.4.2.
**The starter results in this section are Linux-only.**

### Passing

| What | Command | Result |
| --- | --- | --- |
| Type check | `npm run typecheck` | No errors |
| Unit and integration tests | `npm test` | 27 passed, 0 failed, about 18 s |
| Coverage | `npm run coverage` | 94.5% of lines in `src` (992 of 1050), `lcov.info` written |
| Pull-the-plug, automated | `npm run crash-test` | PASS, 8 of 8 checks |
| Night mode smoke run | `npm run night -- --hours 0.004` | Ran 15 s, probed one commit, skipped it three times as already done, stopped at the deadline, wrote a summary |
| Acceptance tests are satisfiable | steps 01 and 02 against throwaway implementations | 14 passed; implementations deleted afterwards |

What the 27 tests cover:

- Secret redaction: token shapes, bearer headers, `name=value` secrets, environment values, nested
  objects, and that ordinary text is left alone.
- Configuration: defaults, bounds, a missing repository.
- Run log: timestamped JSON lines, redaction on write, a torn last line is skipped.
- Queue: duplicate prevention by idempotency key, persistence across a reopen.
- Pipeline: order, a checkpoint per step, resume after failure without redoing finished steps,
  reuse of a step recorded in the ledger when its checkpoint was lost, a finished checkpoint is
  not re-run, step timeout, invalid step ids.
- Worker: retry then success, dead-letter after the attempt limit, unknown task kind, graceful
  shutdown that hands the task back at a step boundary, deadline, heartbeat, token totals.
- Probe: Git allowlist refuses `push` and `reset`, one commit is queued once, four steps recorded.
- Crash: a real child process is killed with SIGKILL during step two and a second process
  finishes the task; and the verifier reports FAIL for a run that was never interrupted.

Crash test ledger from the run in this environment (pid shows which process did the work):

```
08:56:42.783Z  pid 1140  snapshot     started
08:56:44.361Z  pid 1140  snapshot     completed
08:56:44.370Z  pid 1140  inventory    started      <- killed here
08:56:46.822Z  pid 1195  inventory    started
08:56:48.366Z  pid 1195  inventory    completed
08:56:49.909Z  pid 1195  fingerprint  completed
08:56:51.423Z  pid 1195  record       completed
```

### Failing

None in the starter. The two files under `acceptance/` required steps 01 and 02, which were not
part of the starter. They run separately from `npm test`.

### Not run in the original Linux starter (superseded by Step 11 above)

| What | Why not | How to run it |
| --- | --- | --- |
| Everything on Windows, including all PowerShell scripts | No Windows or PowerShell in the build environment | `docs/SETUP.md` |
| Six-hour unattended run | Must be a real six-hour run; none has been done | `.\scripts\win\night-6h.ps1` |
| Pull-the-plug by closing the terminal | Needs a person | `docs/DEMO_SCRIPT.md` |
| Tirion in any form | Not installed in the build environment | `tirion-step.ps1` |
| SonarQube Cloud analysis and quality gate | Needs your account and a pushed repository | `docs/SETUP.md` section 5 |
| GitHub Actions workflow | Needs a pushed repository | Push to `main` |
| GitHub API, pull requests | Not built yet (step 04) | |
| Ollama and model-backed agents | Not built yet (step 07) | |
| API, dashboard, morning report | Not built yet (steps 08 to 10) | |
| More than one worker at once | Not tested | |

## Later runs

### Step 02, 17 December 2026

Windows x64, Node.js 24.11.1, npm 11.6.2. The parsers used synthetic fixtures, not live services.

| Command | Result |
| --- | --- |
| `npm run accept -- acceptance/01-security-guards.test.ts` | 8 passed |
| `npm run accept -- acceptance/02-findings-triage.test.ts` | 6 passed |
| `node --no-warnings --test --experimental-test-coverage --test-coverage-include="src/agents/**" --test-coverage-lines=80 test/findings.test.ts` | 8 passed; 100% line coverage in both `findings.ts` and `triage.ts` |
| `npm run check` | Type check passed; 45 tests passed, 0 failed, 0 skipped on the final run |

The full check ran in a temporary copy without `.env` because the crash test starts the CLI.
The first full run passed 44 tests but Windows denied junction creation in the Step 01 `safePath`
test (`EPERM`). The unchanged junction test and then the full check passed outside the sandbox.
