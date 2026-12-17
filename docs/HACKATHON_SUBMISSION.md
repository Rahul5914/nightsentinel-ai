# NightSentinel AI — submission checklist

**Not ready to submit.** Local results are not proof of a connected service, a live repair or an unattended night. [Test report](TEST_REPORT.md) · [Evidence rules](evidence/README.md) · [Judging map](JUDGING_CRITERIA_MAPPING.md) · [Three-minute walkthrough](DEMO_SCRIPT.md)

## Project description

NightSentinel turns a monitored commit into a morning review queue. [Omega](../src/kernel/pipeline.ts) checkpoints [scans](../src/chores/scan.ts) and [repair jobs](../src/chores/repair.ts). [Triage](../src/agents/triage.ts) routes risky findings to people. Eligible file changes go through [Tirion](../src/integrations/tirion.ts) in [linked Git worktrees](../src/agents/repair-worktree.ts). The proposed commit must pass [validation](../src/agents/validate.ts) before branch publication; only an OK branch gate permits a draft. A [human decision](../src/chores/proposals.ts) can request review, not merge. The [report](../src/agents/report.ts) distinguishes failures and missing evidence. These are implementation claims, not a report of live service activity.

## Evidence in hand

- [x] Automated Windows process death and Omega restart: [probe](evidence/probe-crash-2026-12-17T17-31-48-302Z.json) and [repair fixture](evidence/repair-fixture-crash-2026-12-17T17-33-09-109Z.json). No real push, gate, editor or PR in either.
- [x] [Offline regression and build commands](../package.json), [Windows entry points](../scripts/win/) and [local results](TEST_REPORT.md) documented. Re-run against the final submission revision.
- [x] [Tools used](../README.md#tools-used) and [Tirion record](TIRION_IMPLEMENTATION.md#record-of-real-runs) distinguish prior attribution from current verification.

## Operator preflight — pending

- [ ] Confirm event rules, closing time, registration for each member, repository creation window, permissions for all code/data, disclosure of every AI tool and correct copyright holder in [LICENSE](../LICENSE). The name is still a placeholder.
- [ ] Review changes, run `.\scripts\win\run-tests.ps1` and `npm run coverage`; inspect `git status --short` and the staged diff. Never stage credentials, runtime directories or raw private logs. Publish only the approved revision through the owner's normal process. **Public repository URL: pending.**
- [ ] Import the public project, replace both [Sonar keys](../sonar-project.properties), configure CI analysis and the scanner-only secret, and verify the [workflow](../.github/workflows/ci.yml) actually analyzed that revision. A skipped scanner is not a pass. In Tirion use `/mcp` or `/config mcp-servers`, then `/config vortex`; fix reported issues, re-run analysis, verify main is the default branch and `npm run sonar:gate` returns `OK` for the submission project. **SonarQube Cloud project link, analyzed SHA, gate and Vortex evidence: pending.**
- [ ] Separately configure the [target](SETUP.md#7-night-shift). Confirm branch analysis on repair pushes is available under existing entitlements. Protect the default branch. Verify Git origin fetch/push identity, least-privilege Git/API authentication, trusted HTTPS Sonar host, CLI sign-in, quota and expiry **beyond the entire window plus finalization**. No automatic credential refresh. Do not buy services to complete this checklist.
- [ ] Use a disposable, OS-isolated worker for trusted target tests; no unrelated credentials or writable checkouts. Keep `NS_DATA_DIR` private and outside the target. Use one writer, conservative repair/attempt limits and default poll intervals. Verify disk space for worktrees, installs, queue and logs; prevent sleep, updates and reboots. Select an eligible file issue, not a secret or manifest-only dependency.

## Live qualification and delivery — pending

- [ ] Verify one authorized live Tirion change, real target tests, branch analysis, draft identity and human review boundary. Record links only after checking them. No auto-merge.
- [ ] [Close the terminal mid-repair](DEMO_SCRIPT.md#manual-terminal-close-recovery); archive manual verification, notes and unmodified evidence. A fixture cannot satisfy this item.
- [ ] Complete the [15-minute rehearsal](DEMO_SCRIPT.md#rehearsal-then-endurance) and resolve observed failures, resource and rate-limit issues. Run log: pending.
- [ ] Human only: complete one uninterrupted six-hour run. Archive all original UTC log segments, heartbeat and reports, check hashes and fill the [test report](TEST_REPORT.md). Endurance log and report: pending.
- [ ] Record a ≤3-minute demo with actual evidence, review for sensitive data, and supply a working video URL: pending.
- [ ] Confirm all public links work when signed out. Submit project, source, Sonar link, intact log, video and requested feedback on the organizer's site. Verify submission receipt; optional social posts are not technical evidence.
