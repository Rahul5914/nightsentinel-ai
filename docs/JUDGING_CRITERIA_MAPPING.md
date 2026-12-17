# Judging criteria mapping

Criteria and weights are from the Night Shift page (read 17 December 2026). "Now" is what exists
in this starter. "After Tirion steps" is the plan; it earns nothing until it is built and has
evidence. Update this file as evidence appears, and delete any row you cannot back up.

## Qualification (all required)

| Requirement | Now | What is still needed |
| --- | --- | --- |
| Built with Tirion, repository connected to SonarQube, gate passing on `main` | Not met. The starter was generated with Claude | Build steps 01 to 11 with Tirion; connect SonarQube Cloud; green gate |
| Agents run on Omega, unattended for 6 hours, with a log | Omega kernel and night mode exist; only a 15 s run was tried | A real six-hour run; keep `.nightsentinel/logs/run-*.jsonl` |
| Pull-the-plug: stop mid-job, restart, resume without redoing finished work | Passes for the probe pipeline (`npm run crash-test`) on Linux | Repeat on your machine, on the repair pipeline, and once by closing the terminal |
| Demo video, 3 minutes or less | Not done | `docs/DEMO_SCRIPT.md` |

## Scored criteria (finalists, out of 100)

### Tirion and SonarQube, 25 points

| Feature | Evidence | State |
| --- | --- | --- |
| Project built with Tirion, step by step | `tirion/prompts/`, the run record in `docs/TIRION_IMPLEMENTATION.md`, commit history | Planned |
| Vortex loop: Tirion checks and fixes its own code with SonarQube | SonarQube project history | Planned |
| Quality gate green on `main`, with coverage | `sonar-project.properties`, `.github/workflows/ci.yml`, project link | Configured, never run |
| Tirion used headlessly as the repair agent | `src/integrations/tirion.ts` | Step 05 |

### Omega, 25 points (agent roles, saved progress, no repeated work after restart, readable log)

| Feature | Evidence | State |
| --- | --- | --- |
| Saved progress: Omega workflow checkpoint after every step | `src/kernel/pipeline.ts`, test "runs every step once" | Built |
| No repeated work after restart | `scripts/crash-test.ts`, `crash-evidence.json`, test "pull the plug" | Built |
| Durable queue with idempotency, leases, retries, dead-letter | `src/kernel/store.ts`, `src/kernel/worker.ts`, kernel tests | Built |
| Readable log: timestamped JSONL plus one console line per event | `src/log.ts`, `.nightsentinel/logs/` | Built |
| Agent roles | Step owners `monitor`, `recovery`, `reporter` today; security, triage, repair, validator, quality after steps 02 to 07 | Partly built |
| Model-backed Omega agents (triage review, report voice) | | Step 07, 10 |

### The two tools working together, 20 points (tie-break)

| Tier from the rules | How NightSentinel reaches it | State |
| --- | --- | --- |
| Good: built with Tirion, runs on Omega | Steps 01 to 11 on the Omega kernel | Planned |
| Better: Omega agents read SonarQube results and act on them | `scan` pipeline turns SonarQube issues into repair tasks | Step 03, 07 |
| Best: every code change goes through Tirion, nothing merges until SonarQube passes | `repair` pipeline: Tirion is the only editor; red gate means no pull request; there is no merge code at all | Step 05, 07 |

### Would a real team leave this running? 20 points

| Feature | Evidence | State |
| --- | --- | --- |
| Never merges, never force-pushes, never touches the default branch | Read-only Git allowlist in the probe today; command allowlist and draft-only GitHub client | Built for probe; steps 01, 04 |
| Survives crashes and bad tasks without a person | Crash test, dead-letter test | Built |
| Graceful stop and restart | Test "a shutdown request hands the task back" | Built |
| Secrets stay out of logs | Redaction tests | Built |
| Prompt-injection resistance for repository text | | Step 01, 05 |
| Bounded cost | Step timeouts and attempt limits today; repair cap per night | Built; step 07 |
| Human approval before anything is ready to merge | | Step 07, 09 |

### Demo video, 10 points

`docs/DEMO_SCRIPT.md`. Not recorded.

## Bonus: best morning report (clear, useful, honest about failures, fun)

Step 10. The design puts failures in their own section that cannot be omitted, and rejects model
text containing numbers that are not in the data. `docs/SAMPLE_MORNING_REPORT.md` is a sample only.
