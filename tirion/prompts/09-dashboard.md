# Step 09: dashboard

Follow `tirion/RULES.md`. This step may add dependencies, inside `dashboard/` only: Vite, React,
Tailwind CSS, and one chart library if needed. Check current versions and install commands in each
project's own documentation before installing.

## Build

`dashboard/` (its own `package.json`), started with `npm run dashboard` from the root, talking to
the API from step 08 through a Vite dev proxy.

One dark, dense operations screen, responsive down to a laptop at 1280 px and usable on a phone:

- Header: repository, night-shift state, time left, last heartbeat age (turns amber after 30 s,
  red after 90 s).
- Agents row: monitor, security, triage, repair, validator, quality, recovery, reporter. Each shows
  idle or working and its current step, from the heartbeat and the latest log lines.
- Tasks: active, queued, done, failed, dead. Click a task for its ledger timeline (step, phase,
  pid, duration), with a visible marker where a restart happened (pid change).
- Findings by severity and source; bugs found and fixed counts.
- SonarQube gate status with failed conditions and a link to the project.
- Checkpoint and recovery panel: tasks recovered, tasks resumed, steps reused.
- Pull requests awaiting approval with Approve and Reject buttons (asks for the API token once,
  keeps it in memory only, never in localStorage).
- Runtime and cost: uptime, memory, tokens in and out, cost.
- Live log (server-sent events) with agent and level filters.
- Morning report viewer and an Export button (downloads the Markdown; "Export JSON" downloads the
  API responses behind the current view).

Rules: every number comes from the API. Empty states say what is missing and which command
produces it. If you add a "Load demo data" switch, a permanent banner must read
"DEMO DATA, not from a real run" while it is on, and it is off by default.

## Acceptance

- `dashboard` builds with no type errors: `npm --prefix dashboard run build`.
- A smoke test (`dashboard/smoke.test.ts`, run by `npm run check`) renders the app against a fake
  API with empty data and with one finished probe task and finds the key panels.
- Manual: run `npm run api`, `npm run dashboard`, then `npm run crash-test`, and confirm the
  restart marker appears on the task timeline. Add a screenshot to `docs/img/`.
