# Step 10: morning report agent

Follow `tirion/RULES.md`. The report is judged on being clear, useful, honest about failures, and
fun. Honest comes first.

## Build

`src/agents/report.ts` and `npm run report`:

- `buildReportData(dataDir)`: pure function over the queue, ledger, run log, findings and
  proposals. It computes the window covered, tasks by outcome, findings by severity, fixes
  proposed with pull request links, what failed and why (dead-lettered tasks with their last
  error), what was skipped for a human and why, crashes and recoveries (pid changes, resumed
  tasks, reused steps), quality gate status, tokens and cost, and longest gap between heartbeats.
- `renderReport(data)`: Markdown to `<dataDir>/reports/morning-YYYY-MM-DD.md`. Layout:
  1. Three-line verdict at the top: what needs you first.
  2. "Needs a human" list, most urgent first.
  3. "Ready to review" pull requests with test and gate status.
  4. "What went wrong tonight": every failure, never omitted, never softened.
  5. Numbers table.
  6. A short "night log" in a light voice.
- Every figure in the rendered text must come from `data`. A model may only write the verdict and
  the night-log paragraph, from `data`, and only when `NS_MODEL` is set; without a model use
  templates. After the model writes, check that every number in its text appears in `data`; if
  not, discard its text and use the template.
- Add the report as the last thing night mode does, and as an idempotent pipeline step (same data
  gives the same file).
- `docs/SAMPLE_MORNING_REPORT.md` is a labelled sample. Once a real report exists, add it next to
  the sample as `docs/REAL_MORNING_REPORT.md` and keep both labels accurate.

## Acceptance

- `test/report.test.ts`: fixtures for a clean night, a night with a dead-lettered task and a
  crash; the failure and the crash appear in the output; a fake model that invents a number is
  rejected and the template is used.
- `npm run check`.
