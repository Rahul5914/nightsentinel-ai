# Demo walkthrough (maximum three minutes)

## What can be shown locally

Use a clean, credential-free PowerShell window with installed root dependencies and Git history. Never show `.env`, provider settings, raw request headers, usernames or unrelated desktop windows. For a recording, crop private paths; do not edit the underlying evidence. Label any sped-up footage.

```powershell
$env:NS_SKIP_DOTENV='1'
$env:NS_TARGET_REPO=$PWD.Path
npm run crash-test
# Copy the exact printed data directory, not the JSON filename:
$env:NS_DATA_DIR=Read-Host 'Probe data directory'
npm run report
npm run api
```

In a second terminal run `npm run dashboard`, open `http://localhost:5173`, choose the done probe in Task queue, and inspect the PID change at `inventory`. Open Morning report. This is a local probe, not an overnight security scan. Stop the API before switching data directories. For the repair demonstration use `npm run crash-test -- --kind repair`, then repeat the report and API steps on **its** directory. Keep a visible **FIXTURE — no live Tirion, npm validation, GitHub or SonarQube** label. Do not click approval or follow fixture links.

| Time | Show and explain |
| --- | --- |
| 0:00–0:20 | Start with the report's first action. State the scope, time window, and missing evidence. |
| 0:20–0:45 | [Scan](../src/chores/scan.ts) → [Tirion worktree](../src/agents/repair.ts) → [validation](../src/agents/validate.ts) → [branch gate and draft](../src/chores/repair.ts). A branch can be pushed **before** the gate; a draft requires OK. |
| 0:45–1:30 | Show a worker killed in flight, matching task ID, lease expiry, checkpoint resume, second PID and single completions. For now use the [local artifacts](TEST_REPORT.md); only call it manual after the separate test below. |
| 1:30–1:55 | Show actual first/last timestamps, heartbeat gaps and failures. A short smoke test is not endurance proof. Substitute the untouched six-hour evidence only when available. |
| 1:55–2:25 | Show [Omega calls](../src/kernel/pipeline.ts), [Tirion flags](../src/integrations/tirion.ts) and the [CI configuration](../.github/workflows/ci.yml). Show Vortex and the analyzed main revision only if actually verified. |
| 2:25–2:50 | Show the draft review boundary. Approval requests ready-for-review and comments; rejection comments. Neither merges. Do not claim any live mutation from a fixture. |
| 2:50–3:00 | Show the actual public repository URL when available, otherwise the [open checklist](HACKATHON_SUBMISSION.md). |

## Pending: operator-only live captures

**Not a local smoke test.** Obtain permission for model quota, branch pushes and draft creation. Follow [setup](SETUP.md#7-night-shift) and the [preflight](HACKATHON_SUBMISSION.md). Use a dedicated private clone, trusted isolated test environment, protected default branch, one worker, one repo and no other writers. Start a new shell without the offline overrides above. Configure credentials privately, not on the command line. Use a target with a real eligible, file-specific finding. Confirm the target has no old repair branch, worktree or proposal for it. Replaying the same finding across demonstrations is not a new repair.

### Manual terminal-close recovery

1. In terminal A, set `$env:NS_DATA_DIR=Read-Host 'Fresh absolute manual directory'` and run `npm run night -- --hours 0.25`. Observe a real **repair task**. Wait for a completed step and `quality_gate started` while awaiting branch analysis. Close the window with **X**, not Ctrl+C. Record the UTC time, task and PID. A normal graceful stop is not a kill. `NS_STEP_DELAY_MS` does not slow live repairs.
2. In terminal B restore exactly the same target, credentials and `NS_DATA_DIR`; confirm the old worker is gone. Run `npm run night -- --hours 0.25` again. Wait for lease expiry, resume and finalization. Do not manually reset a dirty checkout. If the step finished before the interruption, record that fact and try a separate authorized run.
3. Run `node --no-warnings scripts/crash-test.ts --verify "$env:NS_DATA_DIR"`. Require PASS and inspect the interrupted task, checkpoint, duplicate checks and actual GitHub branch/draft history. Archive as [manual evidence](evidence/README.md) only if independently substantiated. Never use these interrupted windows as the rehearsal or endurance run.

### Rehearsal, then endurance

1. In a **new** private `NS_DATA_DIR` run `npm run night -- --hours 0.25` unattended with live integrations. Review every `monitor.scan_failed`, `task.*`, gate, provider error and usage gap, compare first/last `worker.heartbeat.data.rssMb`, longest heartbeat gap, CPU, disk use and log sizes. Verify actual target activity, not only an exit code. Resolve authentication, branch analysis, rate-limit or resource problems before proceeding.
2. Only the human starts the six-hour run, in another fresh directory: `npm run night -- --hours 6`. Plug in, prevent sleep, and leave it alone until the process exits. A task already running at the deadline can finish later. Do not restart to pad time, touch the log or re-export before archiving. Follow [evidence custody](evidence/README.md). Record real numbers in [TEST_REPORT](TEST_REPORT.md); if interrupted, mark incomplete and keep the original.
