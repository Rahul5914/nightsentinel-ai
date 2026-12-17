> **REAL LOCAL RUN — read-only probe, deliberate crash.** Generated from the Omega records of npm run crash-test -- --step-delay 900. This was not a six-hour night, a security scan or a live repair. No external quality gate was queried.

# Morning report

- Start here: Confirm the interrupted step and recovery for killed PID 24024 against the execution trail.
- Expired leases recovered. No completed security scan recorded.
- Drafts ready for review: 0 · Human actions: 1.

Scope: All retained execution records; latest decision per finding key. Proposals are not evidence of merged fixes.

## Needs a human

- Confirm the interrupted step and recovery for killed PID 24024 against the execution trail.

## Ready to review

No pending green drafts recorded.

## What went wrong tonight

No task or step failures recorded.

### Crash and recovery evidence

- Crash verification: PASS · killed PID 24024 · step inventory
- 2026-12-17T16:56:47.923Z · work-2532afa7-4d77-4769-98b6-71d4c80a0101 changed PID 24024 → 21408 (PID change alone does not prove a crash).
- Expired lease recovered: work-2532afa7-4d77-4769-98b6-71d4c80a0101
- Resumed from checkpoint: work-2532afa7-4d77-4769-98b6-71d4c80a0101

## Numbers

| Measure | Recorded value |
| --- | --- |
| Evidence window (UTC) | 2026-12-17T16:56:36.366Z → 2026-12-17T16:56:50.927Z |
| Window span, including idle time | 14561 ms |
| Last stopped worker runtime | 3044 ms |
| Tasks by outcome | queued: 0 · leased: 0 · done: 1 · failed: 0 · dead: 0 |
| Step records | started: 5 · completed: 4 · skipped: 0 · failed: 0 |
| Distinct findings observed | 0 · critical: 0 · high: 0 · medium: 0 · low: 0 · info: 0 |
| Proposals / ready for review | 0 / 0 |
| Checkpoint files / recovered tasks / resumed tasks / ledger reuses | 1 / 1 / 1 / 0 |
| Heartbeat samples / longest observed gap | 15 / 4870 ms |
| Last heartbeat / state | 2026-12-17T16:56:50.925Z · stopped |
| Last process uptime / user CPU | 8 s / 2000 ms |
| Last RSS / heap used | 284 MiB / 147 MiB |
| Recorded input / output tokens | not recorded / not recorded |
| Recorded cost (USD) | not recorded |

Usage covers reported step values only, not a bill. Missing measurements are not zeros.

### Execution trail

- probe work-2532afa7-4d77-4769-98b6-71d4c80a0101 · done · bf7cbcb94bbfea070ea0c3ea25b7eefe36ff449b
- Checkpoint work-2532afa7-4d77-4769-98b6-71d4c80a0101: finished · completed: input, probe\_snapshot, probe\_inventory, probe\_fingerprint, probe\_record, final
- Validation: not recorded.
- SonarQube quality gate: not recorded.

## Night log

The checkpoint bookmarks came in handy. Follow the recovery trail to see where work picked up.
