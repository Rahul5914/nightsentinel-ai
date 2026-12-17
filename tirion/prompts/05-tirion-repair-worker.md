# Step 05: code repair through Tirion

Follow `tirion/RULES.md`. This step makes every code change go through Tirion.

## Build

`src/integrations/tirion.ts`:

- `runTirion({ cwd, prompt, timeoutSec, allowNetwork?, runner? })` runs
  `tirion --prompt <prompt> --cd <cwd> --format result-json --timeout <sec>
  --prompt-permission-mode fail-on-ask` with `execFile` (argument array). `runner` is injectable.
- Check the flags against `tirion help` on this machine before using them and record the Tirion
  version you verified with in `docs/TIRION_IMPLEMENTATION.md`.
- Parse the JSON on stdout: `final_text`, `outcome`, `session_id`, `usage`. Map documented exit
  codes: 0 done; 1 failed; 75 provider connection lost, which is retryable (throw an error the
  worker retries); 143 timeout.
- Never pass tokens on the command line. Pass a reduced environment to the child: remove
  `SONAR_TOKEN`, `GITHUB_TOKEN` and anything matched by `envSecrets()` except what Tirion itself
  needs for its model provider.

`src/agents/repair.ts`: `repairStep(deps)` returns a `StepDef` (agent `repair`):

1. Branch name `nightsentinel/fix-<slug of finding.key>`. Work in a Git worktree under
   `<dataDir>/worktrees/<slug>`; if the worktree or branch already exists, reuse it.
2. Build the prompt: the task in our words, then the finding fields fenced with `wrapUntrusted`.
   Constraints in the prompt: smallest possible change, only the flagged file unless a test needs
   updating, no new dependencies, do not commit, do not touch CI or Sonar configuration.
3. Run Tirion. Then inspect the diff ourselves: refuse (throw a non-retryable error) when more than
   3 files or 60 lines changed, when a file outside the repository or a workflow/config file
   changed, or when `findSecrets` hits the diff.
4. Commit on the branch with message `fix(<rule>): <short message> [nightsentinel]`. If the tree is
   clean because an earlier attempt already committed, return that commit.
5. Return a `RepairResult` including `usage` so the worker can total tokens and cost.

## Acceptance

- `test/repair.test.ts` on a temporary Git repository with a fake Tirion runner that edits a file:
  happy path; second run reuses branch and commit (no second commit); oversized diff refused;
  diff containing a token refused; exit code 75 surfaces as retryable; hostile finding message
  stays inside the fence in the prompt that reaches the runner.
- `npm run check`.
- Manual: on a scratch repository with one real SonarQube issue, run the step for real and paste
  the actual `RepairResult` into `docs/TIRION_IMPLEMENTATION.md`.
