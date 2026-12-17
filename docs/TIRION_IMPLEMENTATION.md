# Building NightSentinel with Tirion

The hackathon rule: Tirion must be the main tool used to build the project, and other AI coding
tools must be listed in the README. The [disclosure](../README.md#tools-used) and run record distinguish coding history from live repair evidence.

## Before you start

1. `tirion --version` works in a new PowerShell window.
2. Tirion has a model: ChatGPT sign-in, a Claude plan, or a local model through Ollama or LM Studio
   (Tirion's Providers page lists these). Plan sign-ins use your plan's limits; they are not
   unlimited.
3. The repository is on GitHub and connected to SonarQube Cloud, and Tirion is connected with
   `/config vortex`, so Tirion checks and fixes what it writes.
4. `npm run check` passes.

## Running a step

Scripted:

```powershell
.\scripts\win\tirion-step.ps1 -Step 01
```

It runs `tirion --prompt "<instruction pointing at the prompt file>" --cd <repo> --timeout 3600
-o tirion\logs\<step>.answer.md`, then `npm run check` on success. The optional `-AllowNetwork` switch grants broad network consent; omit it by default. Read prompts before running them: Step 11 includes publication and credentialed operations and must not be run blindly.

Interactive (often better while you are watching): open Tirion in the project folder and type
`Follow tirion/RULES.md and carry out tirion/prompts/01-security-guards.md.`

After each step: read the diff, run the step's acceptance commands, commit, push, and look at the
SonarQube result before starting the next step.

## The steps

| Step | Prompt | Builds | Acceptance |
| --- | --- | --- | --- |
| 01 | `01-security-guards.md` | Path, command and prompt-injection guards; secret finder | `npm run accept -- acceptance/01-security-guards.test.ts` |
| 02 | `02-findings-and-triage.md` | Finding parsers, idempotency keys, triage policy | `npm run accept -- acceptance/02-findings-triage.test.ts` |
| 03 | `03-sonarqube-client.md` | SonarQube Cloud client, quality gate step, `npm run sonar:gate` | Tests with fake fetch; real gate printed |
| 04 | `04-github-client.md` | Draft pull requests only, no merge path | Tests with fake fetch |
| 05 | `05-tirion-repair-worker.md` | Repair agent: Tirion in a worktree, diff limits | `npm run accept -- test/repair.test.ts test/tirion.test.ts`; manual live check outstanding |
| 06 | `06-validation-agent.md` | Test runner agent with timeouts | `npm run accept -- test/validate.test.ts` |
| 07 | `07-repair-pipeline.md` | `scan` and `repair` pipelines, optional model-backed triage, approvals | End-to-end test with fakes; crash test on repair |
| 08 | `08-api-server.md` | Loopback API with server-sent events | Server tests |
| 09 | `09-dashboard.md` | TypeScript dashboard, CSS and Vite proxy | Build, smoke test, screenshot |
| 10 | `10-morning-report.md` | Morning report agent | Report tests |
| 11 | `11-hardening-and-evidence.md` | Green gate, crash evidence, dry run | Evidence files |

Steps 01 and 02 come with executable acceptance tests. Those two test files were checked against
throwaway implementations (14 of 14 passed) which were then deleted, so the tests are known to be
satisfiable. For steps 03 to 11 the prompt lists the test cases Tirion must write.

Rough time: steps 01 to 04 about an hour each with review; 05 to 07 are the core and deserve half a
day together; 08 to 10 another half day; then the six-hour run overnight.

## Tirion command line facts used here

Verified the installed Windows CLI **`tirion 0.5.0.983+a793bae22837`** with `tirion --version`,
`tirion help` and `tirion --help`. These checks inspect the CLI, not a model run. The bundled
headless guide (`docs/external/automate/headless.md` in this version) describes session totals.

- `--prompt` (`-p`) runs one prompt without the interface and exits. `--cd` sets the folder.
- `--format result-json` prints one JSON object with `final_text`, `outcome`, `session_id`, `usage`.
- `--timeout <seconds>`; `-o <file>` writes the final answer to a file.
- `--prompt-permission-mode fail-on-ask` refuses anything that would ask for approval.
- `--allow-network` consents to network requests upfront. The worker omits it by default.
- Exit codes: 0 done, 1 stopped or failed, 2 bad command, 3 unknown name, 75 provider connection
  lost (safe to rerun), 130 or 143 cancelled or timed out.
- `--access` accepts `manual`, `workspace`, `auto` and `full`. The repair step pins `workspace`.

## Step 05: repair worker

Use `repairStep({ targetRepo, dataDir, timeoutSec })` as a `StepDef` in a `PipelineDef` passed to
`runWorker`. The input is `task.payload.finding` (or the finding itself), including `key`, `rule`,
`message` and a repository-relative `file`. This step is separate from the probe and from the
later validation and publishing pipeline. It requires Git and Tirion on PATH, a configured model,
a trusted local Git installation/configuration and a private writable data directory. A linked
worktree isolates checkout files but shares Git history and metadata; it is not a VM for running
untrusted programs.

- `repairSlug(key)` combines a readable stem and a hash. The branch is `nightsentinel/fix-<slug>`
  and the checkout is `<dataDir>/worktrees/<slug>`. Git starts from the target's committed HEAD.
  Source edits are not copied. The step checks registration, repository, branch, index and clean
  state before use. It refuses links, submodules and unexpected branch history.
- `runTirion` uses `execFile` with an argument array, closed stdin, a reduced environment and
  `--prompt-permission-mode fail-on-ask`. It requests Build mode, an ephemeral session, required
  shell sandboxing, no subagents or automatic memory saves, at most 12 model requests, and a tool
  allowlist for reading, searching and editing. No shell tool is on that list. The CLI timeout
  is 1–7200 seconds; the process limit adds two seconds for shutdown. Git calls have a 30-second
  limit. Both honor the step abort signal and cap each output stream at 1 MiB.
- Use Tirion's own sign-in by default. `providerKeyEnv` can opt into one environment-backed
  `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`. No GitHub or SonarQube token is forwarded. The prompt
  contains the task constraints followed by the redacted finding inside one untrusted-data fence.
- A successful result supplies `outcome`, optional session ID and usage. Session totals take
  precedence over last-turn counts; estimated USD micros are converted to dollars. The ledger
  does not receive model prose, prompts or subprocess stderr. Exit 75 retries through Omega;
  failures including 1, timeout 143 and policy refusals are terminal. A dirty checkout after
  interruption or refusal requires human review; the worker never resets it or discards changes.
- The worker checks tracked and untracked changes and inspects the staged patch again. It refuses
  binary or secret-bearing diffs, workflow/config changes, unrelated files, more than three files
  or over 60 lines (additions plus deletions). A clean no-op reports `changed: false`. A local
  repair includes `commit` alongside the `RepairResult` fields. Replay rechecks the previous
  commit, reports `tirionOutcome: "reused"` and does not charge the usage again.

**Evidence boundary:** `test/repair.test.ts` uses temporary Git repositories and an injected
Tirion runner; `test/tirion.test.ts` exercises the subprocess contract with synthetic data.
No live SonarQube issue or model-backed repair was run here. The manual acceptance item remains
open: use an authorized scratch repository and a real file-specific SonarQube finding, run the
step via the worker without a runner override, inspect its local commit and record the actual
redacted `RepairResult` below. No fixture is a substitute for that result.

## Step 06: validation

Place `validateStep({ targetRepo, dataDir, ledger })` after `repairStep` in a worker pipeline.
The validator matches the finding, branch, linked checkout and recorded commit. It tests the
commit's single parent in a separate detached checkout under `<dataDir>/bases/`, not the user's
working copy. Use a private data directory per repository. Completed base suites (green or red)
are recorded as `validate_base` ledger outputs before testing the repair. Another task can reuse
that commit's result for the same command and timeout. An already failing base stops the task
with `verdict: "needs-human"` and the finding key. It does not count as a repair regression.

- Set `NS_TEST_COMMAND` to `npm test` or `npm run <script>` (optional simple arguments after
  `--`). The script must exist. The default is `npm test` only when declared in `package.json`.
  Missing `node_modules` triggers `npm ci --ignore-scripts`, so a compatible lockfile is required.
  The validator refuses project `.npmrc` files, uses a temporary home and npm cache, drops service
  credentials and disables install and automatic pre/post scripts.
- `NS_TEST_TIMEOUT_MS` is 1–7200000 ms, default 600000, per install or test. The step budget allows
  four commands plus two minutes for Git and cleanup. Windows uses Node's bundled npm CLI and
  `taskkill /pid <pid> /T /F`; Linux uses npm alongside Node and `/usr/bin/setsid` for group kill.
  The runner needs permission to terminate its subprocess tree. Other platforms are not verified.
- Success returns `ValidationResult`. Failures throw to stop downstream steps; `ValidationFailure`
  carries the result in `output` on the failed ledger entry, not as a replayable success. The tail
  combines stdout and stderr, keeping at most 40 lines from a bounded buffer after redaction.
- The worker does not interpret repository text as a command line. **npm itself runs project code**,
  including code changed by the repair. Use an isolated, disposable worker without credentials and
  with external network and filesystem controls. A linked checkout and a process timeout are not
  an OS sandbox. The tests use local, dependency-free fixtures and mocked Tirion, never a real agent.

## Record of real runs

| Step | Local record | Limits |
| --- | --- | --- |
| 01–05 | `c73fbce`, `11ffa08`, `4f2925e`, `c2bdbed`, `a6dd241`; earlier README credits Tirion with OpenAI Codex `gpt-6.3-astra` | Historical attribution, not fresh session logs |
| 06–10 | `91b1297`, `6ae799b`, `80dbbaa`, `bf7cbcb`, `2f308fc` implement validation through reporting | Commit history alone cannot identify every authoring tool, model or CLI version. Owner to verify before submission. |
| 11 | 2026-12-17 local Windows session, Tirion / OpenAI Codex `gpt-6.3-astra`; installed `tirion --version` returned `0.5.0.983+a793bae22837`. [Results](TEST_REPORT.md) | Local changes on top of `2f308fc`, no publication. CLI help inspected, not a headless model repair. Cloud, Vortex and live evidence pending. |
