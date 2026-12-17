# NightSentinel AI

**Your autonomous overnight AI security and code reliability engineer.**

An overnight crew of [Omega](https://github.com/future-agi/omega) agents that watches a GitHub
repository, finds bugs and security problems, sends every fix through
[Tirion](https://github.com/tirioncode/tirion) on an isolated branch, lets nothing through a red
SonarQube quality gate, and leaves a draft pull request and a morning report for a human.
It never merges.

Built for the WeMakeDevs **Night Shift** hackathon (17 to 23 December 2026).

## Honest status

Steps 01–10 have implementations. The remote workflow is tested with fixtures, not a live GitHub or
SonarQube deployment. The [real morning report](docs/REAL_MORNING_REPORT.md) covers a short,
read-only Omega crash-recovery probe, not an overnight scan or repair.

| Part | State | Where |
| --- | --- | --- |
| Durable kernel on Omega: SQLite work queue, idempotency keys, leases, retries, dead-letter list | Built, tested | `src/kernel/` |
| Checkpointed pipelines on Omega workflows, resume after a kill | Built, tested | `src/kernel/pipeline.ts` |
| Pull-the-plug test with evidence file | Built, passes on Linux | `scripts/crash-test.ts` |
| Unattended night mode with heartbeat, deadline, graceful shutdown | Built; a 15 second run was tried, **no six-hour run has been done** | `src/cli.ts` |
| Timestamped JSONL run log with secret redaction | Built, tested | `src/log.ts`, `src/redact.ts` |
| Read-only repository probe | Built, tested | `src/chores/probe.ts` |
| Path and command guards, prompt fencing, injection detection and token scanning | Built, tested (step 01) | `src/security/guards.ts` |
| Finding parsers, stable task keys and deterministic triage | Built, tested (step 02) | `src/agents/findings.ts`, `src/agents/triage.ts` |
| SonarQube client and quality gate agent | Built, tested offline (step 03) | `src/integrations/sonar.ts`, `src/agents/quality.ts` |
| GitHub client and default-branch change detection | Built, tested offline (step 04) | `src/integrations/github.ts`, `src/agents/monitor.ts` |
| Tirion repair step in a separate Git worktree | Built, tested with mocked Tirion (05); live repair not verified | `src/agents/repair.ts`, `src/integrations/tirion.ts` |
| Repair validation against the base commit | Step 06 implemented; offline Git/npm fixtures | `src/agents/validate.ts` |
| Scan, repair, branch gate, draft and approval | Step 07; offline integration and process recovery tests | `src/chores/`, `test/scan-repair.test.ts` |
| Loopback dashboard API and live log stream | Step 08; local HTTP tests | `src/server.ts`, `src/api/`, `test/server.test.ts` |
| Dashboard UI | Step 09; offline render and interaction tests | `dashboard/`, `dashboard/smoke.test.ts` |
| Morning report agent | Step 10; checkpointed Markdown and JSON exports | `src/agents/report.ts`, `test/report.test.ts` |
| SonarQube Cloud project, six-hour run log, demo video | **Not done**; needs your accounts and your machine | `docs/HACKATHON_SUBMISSION.md` |

## The crew

| Agent | Job | State |
| --- | --- | --- |
| monitor | Notices new commits; one task per commit, never twice | Local probe and GitHub default-branch monitoring |
| security | SonarQube issues, `npm audit`, secret scan | Scan worktree pinned to the monitored commit |
| triage | Decides what is safe to fix overnight and what needs a person | Deterministic policy; optional downgrade-only Ollama review |
| repair | Hands the fix to Tirion in a separate worktree and branch | Integrated |
| validator | Tests the repair and its parent; flags an already failing base for human review | Integrated |
| quality | Reads the SonarQube quality gate; red gate stops the task | Bounded branch poll; only OK proceeds |
| recovery | Checkpoints, lease expiry, resume, dead-letter | Built |
| reporter | Morning report | Prioritized handoff, evidence, recovery and recorded usage |

## Quick start (Windows PowerShell)

Needs Node.js 22.18 or later and Git. No accounts or keys are needed for the starter.

```powershell
cd NightSentinel-AI
.\scripts\win\install.ps1
.\scripts\win\init-config.ps1
.\scripts\win\prepare-github.ps1     # local git init + first commit; pushes nothing
.\scripts\win\run-tests.ps1
.\scripts\win\run-agents.ps1
.\scripts\win\crash-test.ps1
```

If PowerShell refuses to run scripts, run this once in the same window:
`Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass`

The same commands without PowerShell: `npm ci`, `npm run check`, `npm run enqueue`,
`npm run worker -- --idle-exit`, `npm run crash-test`, `npm run night -- --hours 6`.

## How it survives a pulled plug

1. A task is added to Omega's durable work queue with an idempotency key (for the probe:
   repository plus commit). Adding it again returns the existing task.
2. The worker claims the task with a lease and renews the lease while it works.
3. The task runs as an Omega workflow, one tool step per pipeline step. After every step Omega
   emits a checkpoint, which is saved to disk atomically. Each step's result is also appended to a
   ledger.
4. If the process dies, the lease expires, the next worker re-queues the task, loads the
   checkpoint and calls Omega's `resume`. Finished steps do not run again. The step that was in
   flight starts again, which is why every step must be safe to repeat.
5. A task that keeps failing is dead-lettered after `NS_MAX_ATTEMPTS`.

`npm run crash-test` does this for real: it kills the worker with no warning during the second
step, restarts it, and checks eight conditions from the ledger and the log.

## Findings and triage

Step 02 works on supplied scan results and file text. It ranks findings by severity and sends
suspected prompt injection, secrets, critical findings, security hotspots and dependencies without
a known fixed version to a person. The scan queues one repair per repository and `auto-fix` key.

## SonarQube Cloud

`npm run sonar:gate` reads the configured project's default-branch gate and prints JSON, including
failed conditions. Only `OK` exits successfully. Set `SONAR_TOKEN` and `SONAR_PROJECT_KEY` in the
environment or local `.env`; see [setup](docs/SETUP.md#5-connect-sonarqube-cloud). The probe and
offline tests do not require SonarQube credentials.

## GitHub

`detectChanges(client, lastSeenSha)` compares the current default branch's tip with the last seen
SHA. The GitHub client reuses an open pull request for the same `owner:branch` or creates a draft.
It can post comments but cannot merge, close or change branches. The local probe does not call
GitHub. See [setup](docs/SETUP.md#github-client) for token permissions and offline tests.

## Tirion repair worker

`repairStep({ targetRepo, dataDir, timeoutSec })` takes a file-specific finding from an Omega task.
It runs the installed Tirion CLI in a linked worktree, not in your working copy. Only the flagged
file and tests are eligible, with a limit of three files and 60 added plus deleted lines. The worker
checks the diff for secrets and protected paths before making a local commit, and reuses that
commit on replay. It never pushes. The probe CLI does not start a repair.

The [implementation notes](docs/TIRION_IMPLEMENTATION.md#step-05-repair-worker) cover setup,
limits, retries and the outstanding live check. The tests below use real temporary Git repositories
but no live model, SonarQube or GitHub calls.

## Repair validation

`validateStep({ targetRepo, dataDir, ledger })` follows `repairStep` in an Omega pipeline. It uses
`npm test` when defined, or an explicit npm script from `NS_TEST_COMMAND`. A missing test command,
failed install, timeout or failed suite stops the pipeline. The ledger records the redacted last
40 lines and caches the base result by commit, command and timeout. `NS_TEST_TIMEOUT_MS` defaults
to ten minutes per command. See [validation limits](docs/TIRION_IMPLEMENTATION.md#step-06-validation)
before running repository tests: worktrees are not a security sandbox.

## Night repair pipeline

With the [GitHub and SonarQube settings](docs/SETUP.md#7-night-shift) configured, `npm run night -- --hours 6`
monitors the default branch. **This mode can push repair branches and open drafts.** Without a
configured target, night mode keeps the read-only probe. `npm run enqueue` still queues only a probe.
Use one dedicated clone and data directory per target. Only run tests on trusted projects.

The worker checkpoints scan and repair steps in Omega, writes `findings.json` for human triage and
`proposals.json` for green drafts, and lists queued repairs in `reports/`. `NS_MAX_REPAIRS_PER_NIGHT`
defaults to 5 distinct tasks per local noon-to-noon window. `NS_MODEL` unset skips model review;
`ollama:<model>` enables a second opinion that can only downgrade. Tirion still handles repairs.

`node src/cli.ts approve <findingKey>` requests review and comments; if permission is unavailable it
records and comments only. `node src/cli.ts reject <findingKey>` records rejection and comments
without closing the PR. Neither command merges. The tests and crash demos below use no live services.

## Morning report

`npm run night` finishes with the existing timestamped run summary and a morning report. To export
again, including after a hard kill, use `npm run report` with the same `NS_DATA_DIR`. It does not
drain the queue, request a live gate, or contact GitHub. The dashboard's **Morning report** panel
previews the latest morning Markdown and offers both that file and its report JSON. The separate
page-wide JSON export still saves the dashboard snapshot.

- `reports/morning-YYYY-MM-DD.md` and `.json` share a UTC evidence date. Re-exporting a changed
  snapshot on that date replaces the pair, not the timestamped summaries.
- The report covers **all retained records in that data directory**. Use a dedicated directory for
  an isolated run. It distinguishes a timed night from a worker session and a probe from a scan.
- Start with human actions, then review draft links, test outcomes and branch gates. A proposal
  does not prove a fix was merged. Gaps, failures and interrupted runs stay visible. Missing usage
  is not free service. See [evidence rules](docs/ARCHITECTURE.md#morning-report-step-10).
- Templates need no model. With `NS_MODEL=ollama:<model>`, only the verdict and night log can use
  the local editor. Unsupported, unavailable or unverified responses fall back to templates.

## Local dashboard API

After installing root dependencies, run `npm --prefix dashboard install` for the Vite dev proxy.
Start `npm run api` and `npm run dashboard` in separate terminals. Open **http://localhost:5173**.
The dashboard shows the worker heartbeat and deadline, agent events, task timelines, checkpoints,
findings, proposals, SonarQube gate, health score and resource usage. Select a task to inspect PID
changes. Filter the live log by agent and level. Export JSON saves the displayed API data; Morning
report shows escaped Markdown and downloads the selected report. [Setup and crash demo](docs/SETUP.md#8-dashboard).

Run `npm run api` in a separate terminal with the worker's `NS_DATA_DIR`. It listens only on
`127.0.0.1:4317` (`NS_API_PORT` overrides the port). Open `http://127.0.0.1:4317/api/status` or
use `Invoke-RestMethod http://127.0.0.1:4317/api/tasks`. Start a probe
with `npm run enqueue` and `npm run worker -- --idle-exit`; `npm run summary` writes a Markdown report.
The API never runs work. Missing data appears as empty lists or `null`.

**Reads are available to local processes.** Use a trusted machine and data directory; do not expose
or forward this port. Only the dashboard dev origin `http://localhost:5173` receives CORS access.
Leave `NS_API_TOKEN` unset for read-only use. To enable decisions, supply a long random token via the
environment or local `.env` and configure GitHub as for the CLI. Send it only in the
`x-nightsentinel-token` header, never a URL. Approval and rejection have the same GitHub effects as
the CLI above. See [routes, guardrails and score](docs/ARCHITECTURE.md#local-dashboard-api-step-08).

## Building the rest with Tirion

```powershell
npm run accept -- acceptance/01-security-guards.test.ts
npm run accept -- acceptance/02-findings-triage.test.ts
npm run accept -- test/sonar.test.ts
npm run accept -- test/github.test.ts
npm run accept -- test/repair.test.ts test/tirion.test.ts
npm run accept -- test/validate.test.ts
npm run accept -- test/scan-repair.test.ts
npm run accept -- test/server.test.ts test/report.test.ts
npm run crash-test -- --kind repair
```

The remaining build prompt is 11. Details: `docs/TIRION_IMPLEMENTATION.md`.

## Documents

- `docs/SETUP.md` installation, accounts, credentials
- `docs/ARCHITECTURE.md` design and diagrams
- `docs/OMEGA_VERIFIED_API.md` the Omega calls this project uses, each one run for real
- `docs/TIRION_IMPLEMENTATION.md` the build plan
- `docs/TEST_REPORT.md` what was run, where, and what was not
- `docs/COST_REPORT.md` what is free and what could cost money
- `docs/JUDGING_CRITERIA_MAPPING.md`, `docs/HACKATHON_SUBMISSION.md`, `docs/DEMO_SCRIPT.md`
- `docs/SAMPLE_MORNING_REPORT.md` an illustrative sample; `docs/REAL_MORNING_REPORT.md` a local recovery probe
- `SECURITY.md`, `CONTRIBUTING.md`

## Tools used

The hackathon asks for every AI coding tool to be listed. Keep this section true as you build.

- **Tirion (Sonar)**: implemented steps 01 (security guards), 02 (findings and triage), 03
  (SonarQube client and quality gate), 04 (GitHub client and monitor) and 05 (Tirion repair worker) with OpenAI Codex,
  configured model `gpt-6.3-astra`.
- **Claude (Anthropic)**: generated this starter on 17 December 2026: the kernel in `src/`, the
  tests in `test/` and `acceptance/`, the scripts, the documents, and the prompt pack in `tirion/`.
- **Omega (Future AGI)** runs the agents. **SonarQube Cloud** gates the code.

## Licence

MIT. See `LICENSE`.
