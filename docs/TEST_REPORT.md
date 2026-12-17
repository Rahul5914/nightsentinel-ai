# Test report

## Starter, 17 December 2026

Environment: Linux x64 sandbox, Node.js 22.23.5, npm 10.9, `@future-agi/omega-core` 1.4.2.
**Nothing below was run on Windows.**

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

None in the starter. The two files under `acceptance/` fail by design until Tirion steps 01 and 02
are built; they are not part of `npm test`.

### Not run: needs your machine or your accounts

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

Add real results below as you produce them (date, machine, command, result). The six-hour run
belongs here with its start time, end time, tasks done, failures, restarts, and the log file name.
