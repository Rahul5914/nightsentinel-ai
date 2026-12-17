# Building NightSentinel with Tirion

The hackathon rule: Tirion must be the main tool used to build the project, and other AI coding
tools must be listed in the README. This repository therefore ships a small tested kernel and
leaves the features to Tirion, one step at a time.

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
--allow-network -o tirion\logs\<step>.answer.md`, then `npm run check`.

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
| 05 | `05-tirion-repair-worker.md` | Repair agent: Tirion in a worktree, diff limits | Tests with a fake runner; one real run recorded |
| 06 | `06-validation-agent.md` | Test runner agent with timeouts | Tests on temporary repositories |
| 07 | `07-repair-pipeline.md` | `scan` and `repair` pipelines, optional model-backed triage, approvals | End-to-end test with fakes; crash test on repair |
| 08 | `08-api-server.md` | Loopback API with server-sent events | Server tests |
| 09 | `09-dashboard.md` | React and Tailwind dashboard | Build, smoke test, screenshot |
| 10 | `10-morning-report.md` | Morning report agent | Report tests |
| 11 | `11-hardening-and-evidence.md` | Green gate, crash evidence, dry run | Evidence files |

Steps 01 and 02 come with executable acceptance tests. Those two test files were checked against
throwaway implementations (14 of 14 passed) which were then deleted, so the tests are known to be
satisfiable. For steps 03 to 11 the prompt lists the test cases Tirion must write.

Rough time: steps 01 to 04 about an hour each with review; 05 to 07 are the core and deserve half a
day together; 08 to 10 another half day; then the six-hour run overnight.

## Tirion command line facts used here

From Tirion's site and its "Scripts and CI" page, read on 17 December 2026. **Confirm with
`tirion help` on your version before step 05 depends on them.**

- `--prompt` (`-p`) runs one prompt without the interface and exits. `--cd` sets the folder.
- `--format result-json` prints one JSON object with `final_text`, `outcome`, `session_id`, `usage`.
- `--timeout <seconds>`; `-o <file>` writes the final answer to a file.
- `--prompt-permission-mode fail-on-ask` refuses anything that would ask for approval.
- `--allow-network` is needed for network use in a headless run.
- Exit codes: 0 done, 1 stopped or failed, 2 bad command, 3 unknown name, 75 provider connection
  lost (safe to rerun), 130 or 143 cancelled or timed out.
- `--access` sets the access level; the exact level names for the flag were not on the pages read,
  so the script does not pass it.
- Not confirmed here: the name of a project instruction file that Tirion loads by itself. The
  prompts therefore name `tirion/RULES.md` explicitly.

## Record of real runs

Fill this in as you go; do not add entries for runs that did not happen.

| Step | Date | Tirion version | Model | Result | Commit |
| --- | --- | --- | --- | --- | --- |
| | | | | | |
