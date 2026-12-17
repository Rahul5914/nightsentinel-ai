# NightSentinel AI

An overnight code-review assistant. [Omega](src/kernel/pipeline.ts) runs checkpointed jobs. [Tirion](src/integrations/tirion.ts) edits a separate Git worktree. The [repair pipeline](src/chores/repair.ts) validates the change before pushing a repair branch, then requires an OK branch gate before proposing a draft. A [human decision](src/chores/proposals.ts) can request review. **NightSentinel does not merge.**

## Verified locally, not qualified for submission

- Real Windows worker kill and restart: [Git probe](docs/evidence/probe-crash-2026-12-17T17-31-48-302Z.json) and [repair fixture](docs/evidence/repair-fixture-crash-2026-12-17T17-33-09-109Z.json). Both used real Omega, SQLite and Git. The [repair fixture](test/repair-fixture.ts) substitutes Tirion, npm, GitHub, push and SonarQube. No live PR or gate is demonstrated.
- [Test report](docs/TEST_REPORT.md) separates local checks and a short probe from **pending** live repair, Vortex, Cloud main gate, manual terminal close, 15-minute rehearsal and six-hour endurance evidence. [Sample report](docs/SAMPLE_MORNING_REPORT.md) is illustrative. [Prior real report](docs/REAL_MORNING_REPORT.md) is a local probe only.
- [Submission checklist](docs/HACKATHON_SUBMISSION.md) · [Judging evidence](docs/JUDGING_CRITERIA_MAPPING.md) · [Demo walkthrough](docs/DEMO_SCRIPT.md) · [Evidence handling](docs/evidence/README.md)

## Quick start — offline operation

Use a clone with at least one commit, Git and Node.js 22.18+ ([package](package.json)). Install once with `npm ci` or [install.ps1](scripts/win/install.ps1). The following uses a **clean PowerShell session without service variables**, not an existing operational queue. `NS_SKIP_DOTENV` skips the file; it does not clear exported variables.

```powershell
$env:NS_SKIP_DOTENV='1'
$env:NS_TARGET_REPO=$PWD.Path
$env:NS_DATA_DIR=Join-Path $PWD ('.nightsentinel/local-'+[guid]::NewGuid())
.\scripts\win\run-tests.ps1
npm run coverage
.\scripts\win\run-agents.ps1
.\scripts\win\morning-report.ps1
npm run crash-test
npm run crash-test -- --kind repair
```

[run-tests.ps1](scripts/win/run-tests.ps1) runs both [acceptance files](acceptance/), `npm run check` (typecheck, root and dashboard tests) and `npm --prefix dashboard run build`. [run-agents.ps1](scripts/win/run-agents.ps1) runs `npm run enqueue`, `npm run worker -- --idle-exit` and `npm run status`. The worker drains **all eligible work** in that directory. Each [crash test](scripts/crash-test.ts) creates its own directory and reports the actual path; `--archive` also saves a timeline under `docs/evidence/`.

## How a night works

| Role | Implementation and boundaries |
| --- | --- |
| Monitor | [CLI](src/cli.ts) schedules [scan](src/chores/scan.ts) by GitHub default tip when configured; otherwise it schedules a [read-only probe](src/chores/probe.ts). `enqueue` alone queues a probe. |
| Security | [Scan](src/chores/scan.ts) reads Sonar issues, runs npm audit when there is a lockfile and checks tracked text for [known credential shapes](src/security/guards.ts). Not a comprehensive secret detector. |
| Triage | [Policy](src/agents/triage.ts) refers critical findings, secrets, hotspots, suspicious instructions and dependencies without a fix to a person. Optional [Omega/Ollama review](src/agents/triage-review.ts) can downgrade but not upgrade. |
| Repair | [Fenced finding](src/agents/repair.ts) → [Tirion CLI](src/integrations/tirion.ts) → [diff inspection](src/agents/repair-worktree.ts). Flagged file and tests only, ≤3 files and ≤60 added/deleted lines. No manifests, workflow edits or automatic cleanup of dirty worktrees. |
| Validation | [Validator](src/agents/validate.ts) checks the parent and the repair; a broken base needs human review. `npm test` by default; `NS_TEST_COMMAND` supports restricted npm scripts. [Timeout](src/integrations/validation-command.ts) defaults to ten minutes per command. Project tests run code, not in a security sandbox. |
| Quality | [Publication](src/chores/repair.ts) checks the default branch and remote tip, [Git origin](src/integrations/remote-git.ts) and tested commit. [Gate polling](src/agents/quality.ts) requires branch OK; missing, NONE or red cannot authorize a draft. A branch gate is not independent proof of the analyzed SHA. |
| Recovery | [Omega queue](src/kernel/store.ts), [runner](src/kernel/pipeline.ts) and [worker](src/kernel/worker.ts) use durable keys, renewable leases, atomic checkpoints and a redacted step ledger. Completed steps are reused; an interrupted step can run again. [Tests](test/hardening.test.ts) cover attempt limits, stale leases and torn records. |
| Reporter | [Morning report](src/agents/report.ts) shows human actions, drafts, validation, failures, usage gaps and recovery. [Evidence scope](src/agents/report-records.ts) is all retained records, not just the last worker. |

[Configuration](src/config.ts) defaults to three total attempts and five distinct repair admissions per local noon-to-noon window. Policy refusals can be terminal immediately. Overflow remains queued. Limits are not a billing guarantee. [Architecture](docs/ARCHITECTURE.md) · [Omega API notes](docs/OMEGA_VERIFIED_API.md) · [Costs](docs/COST_REPORT.md)

## Dashboard and report

From the same environment run `npm run api`. In another terminal run `npm run dashboard` and open `http://localhost:5173`. [The dev server](dashboard/dev.ts) supports Vite if installed and a Node fallback using the same [compiled assets](dashboard/assets.ts). [The API](src/server.ts) binds to `127.0.0.1:4317` by default; use the same `NS_API_PORT` in both terminals. Local reads do not require authentication. Never expose or forward the ports. [Setup](docs/SETUP.md#8-dashboard) · [Dashboard tests](dashboard/smoke.test.ts)

`npm run report` re-exports UTF-8 `reports/morning-YYYY-MM-DD.md` and `.json` under `NS_DATA_DIR`. Same-day exports can replace the pair. `npm run summary` creates a separate [timestamped summary](src/summary.ts). Archive originals first. [JSONL logs](src/log.ts) rotate at UTC midnight. The report uses templates unless [optional Ollama editing](src/agents/report.ts) is configured; missing usage does not mean free service.

## Live mode — operator authorization required

Read [security limits](SECURITY.md), [Windows setup](docs/SETUP.md) and the [operator checklist](docs/HACKATHON_SUBMISSION.md) first. From a new session, configure an isolated target clone, private data directory, separate Git authentication, GitHub owner/repository/token and Sonar project/token. **Configured `night` and workers with pending repairs can push branches and open drafts before human review.** Do not run on untrusted projects. Leave the [six-hour run](docs/DEMO_SCRIPT.md#rehearsal-then-endurance) to the human operator.

- [Sonar configuration](sonar-project.properties) still needs organization and project keys. [CI](.github/workflows/ci.yml) skips scanning without its secret. `npm run sonar:gate` reads the configured default-project gate; it does not launch analysis or establish which commit was scanned.
- [CLI](src/cli.ts): `node src/cli.ts approve <findingKey>` requests ready-for-review and comments. Permission denial may leave a draft. `node src/cli.ts reject <findingKey>` comments without closing. Verify the live PR before retrying interrupted decisions. [API writes](src/api/guards.ts) are disabled without `NS_API_TOKEN`; supply it only in `x-nightsentinel-token`, never a URL. [GitHub operations](src/integrations/github.ts) have no merge endpoint.

## Tools used

- **Claude (Anthropic)** — original starter kernel, tests, scripts, documents and [prompt pack](tirion/prompts/), as recorded by the starter authors.
- **Tirion (Sonar), OpenAI Codex `gpt-6.3-astra`** — previously credited for steps 01–05; this Step 11 session audited and hardened the project, ran checks and prepared evidence. [Build record](docs/TIRION_IMPLEMENTATION.md#record-of-real-runs) separates known attribution from missing session details for 06–10.
- **Future AGI Omega Core 1.4.2** — [runtime orchestration](src/kernel/pipeline.ts), not a replacement editor. **Ollama / Gemma 3 4B** — [historical optional local model spike](docs/OMEGA_VERIFIED_API.md#step-07-optional-ollama-review), not used for these crash captures. **SonarQube Cloud / Vortex** — intended analysis and feedback loop; live status pending, not claimed as performed.

[MIT license](LICENSE) · [Contributing](CONTRIBUTING.md)
