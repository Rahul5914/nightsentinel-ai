# Contributing

## Ground rules

- During the hackathon, features are built with Tirion (`docs/TIRION_IMPLEMENTATION.md`). If you
  use any other AI tool for part of a change, say so in the pull request and add it to the README
  "Tools used" section.
- `tirion/RULES.md` applies to people as well as to Tirion: nothing merges automatically, every
  step is safe to repeat, no shell, no secrets, no mock data presented as real.

## Workflow

1. Branch from `main`.
2. Make the change with tests. `npm run check` must pass.
3. Open a pull request. CI runs the type check, the tests with coverage, and the SonarQube scan.
4. The SonarQube quality gate must be green before merge. Fix findings; do not exclude files or
   relax the gate to get there.

## Code

- TypeScript run directly by Node 22.18 or later. Erasable syntax only: no enums, no parameter
  properties, no namespaces. Relative imports end in `.ts`.
- Prefer `node:` built-ins to new dependencies.
- New pipeline steps are `StepDef` objects with an owner `agent`. Check for the step's effect
  before producing it.
- Log through the logger in `src/log.ts`. Never `console.log` a value that might hold a secret.

## Tests

- `node:test` in `test/`. No network: inject `fetch` and the command runner.
- Anything that claims crash safety needs a test that actually interrupts it.
- Report honestly: a skipped or unrun test is listed as such in `docs/TEST_REPORT.md`.

## Commits

Short imperative subject with a type prefix, for example `feat: draft pull request client` or
`fix: renew lease during long steps`. Mention the Tirion step when there is one.
