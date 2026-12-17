# Demo video script (3 minutes or less)

The video must show: built with Tirion with a green SonarQube gate, agents on Omega with a
six-hour log, and the pull-the-plug test. Record only real runs. Speed up waiting, never fake it,
and say on screen when footage is sped up.

Record at 1080p with the terminal font large. Have the dashboard, the SonarQube project and the
six-hour log open in tabs before you start.

| Time | Screen | Say |
| --- | --- | --- |
| 0:00 to 0:15 | Morning report at the top of the dashboard | "This is what was waiting for me this morning. NightSentinel is a crew of Omega agents that fixes the safe security and quality issues overnight, through Tirion, behind the SonarQube gate. It never merges." |
| 0:15 to 0:40 | Dashboard agents row and a task timeline | "Eight roles. Monitor spots a commit. Security collects SonarQube issues, audit results and secrets. Triage keeps anything risky for a human. Repair hands the fix to Tirion on its own branch. Validator runs the tests. Quality checks the gate. Only then is a draft pull request opened." |
| 0:40 to 1:25 | Terminal: start night mode with a repair task, then **close the terminal window** mid-step. Open a new one, start again. Then the dashboard timeline with the restart marker, then `crash-test --verify` output | "Pull the plug. I close the terminal during the repair step. Start it again: it waits for the dead worker's claim to expire, loads the Omega checkpoint and resumes. The ledger shows two process ids, the finished steps ran once, and there is one pull request, not two." |
| 1:25 to 1:55 | The six-hour run log: first and last timestamps, heartbeat, then the run summary | "The six-hour run. Started at ___, ended at ___, nobody touched it. ___ commits checked, ___ findings, ___ fixes proposed, ___ failures, all in the log." |
| 1:55 to 2:25 | SonarQube Cloud: gate passed on `main`; a pull request with the gate check; Tirion session with Vortex | "The project itself was built with Tirion, with SonarQube checking every change. The gate on main is green. And the same gate decides what the agents may propose: a red gate means no pull request." |
| 2:25 to 2:50 | Morning report "What went wrong tonight" section; the approve button | "The report is honest. Here is what failed and why, and here is what it left for me. I approve one; it is marked ready for review. A person still merges." |
| 2:50 to 3:00 | Repository URL | "NightSentinel AI. Built with Tirion, runs on Omega, gated by SonarQube." |

## Pull-the-plug by hand

```powershell
# Terminal 1: slow the steps down so there is time to act
$env:NS_STEP_DELAY_MS = "8000"
npm run enqueue -- --force
npm run worker
# wait for "inventory started", then close this window with the X button

# Terminal 2
npm run worker -- --idle-exit
node --no-warnings scripts\crash-test.ts --verify .nightsentinel
```

The verifier prints PASS only if a step was really interrupted and nothing completed twice.
With the starter this demonstrates the probe pipeline; after step 07 do it on a repair task.
