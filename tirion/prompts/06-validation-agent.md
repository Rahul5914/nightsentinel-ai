# Step 06: testing and validation agent

Follow `tirion/RULES.md`.

## Build

`src/agents/validate.ts`: `validateStep(deps)` returns a `StepDef` (agent `validator`) that runs in
the repair worktree from step 05:

- Detect the test command: `NS_TEST_COMMAND` if set (must pass `assertAllowedCommand`), else
  `npm test` when `package.json` has a `test` script, else report `passed: false` with a clear
  reason. Never guess other commands.
- Install dependencies first with `npm ci --ignore-scripts` when `node_modules` is missing.
- Run with a timeout (`NS_TEST_TIMEOUT_MS`, default 10 minutes) and kill the whole process tree on
  timeout (on Windows use `taskkill /pid <pid> /T /F` through `execFile`).
- Return a `ValidationResult` with the last 40 lines of output, redacted. Throw when tests fail,
  so the pipeline stops before the quality gate and pull request steps.
- Also run the tests once on the base commit and cache the result per commit in the ledger output.
  If the base is already red, mark the finding `needs-human` instead of blaming the fix.

## Acceptance

- `test/validate.test.ts` using a temporary repository whose `npm test` passes, fails, and hangs
  (use tiny scripts): pass, fail with tail captured, timeout kills the child, base-already-red
  handling, refusal of a non-allowlisted `NS_TEST_COMMAND`.
- `npm run check`.
