# Evidence custody and reproduction

[Results and artifact index](../TEST_REPORT.md) · [Submission checklist](../HACKATHON_SUBMISSION.md) · [Walkthrough](../DEMO_SCRIPT.md)

## Local, no service calls

From a clean PowerShell session in the repository root, with no service variables set:

```powershell
$env:NS_SKIP_DOTENV='1'
$env:NS_TARGET_REPO=$PWD.Path
npm run crash-test -- --archive
npm run crash-test -- --kind repair --archive
```

[The driver](../../scripts/crash-test.ts) starts separate Node workers, kills one during a recorded step and restarts against the same Omega database. It writes `crash-evidence.json` locally and `--archive` copies those bytes here without overwriting an older capture. The public file contains the directory basename, not the absolute path, and a ledger **timeline**, not tool outputs, error bodies or a substitute run log. Inspect `verdict` and each check, including the same task ID, interrupted step, new PID and recovery → resume → success. A failed verification is not a pass. The directory's original logs, checkpoints and database remain local. A hash detects subsequent change, not authenticity of the original run.

- `probe-crash-*`: real local Git reads; no model, scan or repair.
- `repair-fixture-crash-*`: **FIXTURE**, real [repair pipeline](../../src/chores/repair.ts), Omega, worker death, Git worktrees and local commit. [Fixture adapters](../../test/repair-fixture.ts) replace Tirion, npm, GitHub, push and SonarQube. The interrupted step is normally `quality_gate`, **not** a live editor call. No PR exists.
- `existing-data-crash-*`: verifier of existing files only. The filename does **not** prove a terminal was closed, an operator was absent or the services were real. Keep operator notes and independent draft/gate evidence. Never rename an automated file as manual evidence.

## Human-only captures — pending

Use distinct, fresh, private directories **outside Git** for manual recovery, the 15-minute live rehearsal and the six-hour unattended run. Never point these at an old queue. Follow [the runbook](../DEMO_SCRIPT.md); these operations may spend quota, push a repair branch and create drafts. Get explicit authorization first. Keep the original evidence intact even when a run fails.

1. For manual recovery, preserve `crash-evidence.json`, the original run logs, task ID, interrupted step, old/new PID, UTC times and independent remote checks. Report an interrupted editor that leaves a dirty tree as a refusal, not a successful recovery.
2. After each timed run ends and the finalizer exits, archive **every** `logs/run-*.jsonl` (UTC day boundaries), `heartbeat.json`, `reports/run-summary-*.md` and `reports/morning-*.{md,json}` before any re-export. Do not concatenate, extend, re-encode, redact or edit originals. Inspect privately for secrets, paths, names and private repository data. If unsafe, withhold them and record the gap; revoke exposed credentials. Never publish `.env`, queue databases, worktrees, raw model output or the full data folder.
3. Only for safe, authorized files, use this byte-copy procedure for each run. Set `$label` to `manual`, `rehearsal` or `endurance` and `$env:NS_DATA_DIR` to the actual source folder. Use a new archive directory; do not replace earlier evidence.

```powershell
$ErrorActionPreference='Stop'
$src = (Resolve-Path $env:NS_DATA_DIR).Path
$dest = New-Item -ItemType Directory -Path "docs/evidence/$label"
$files = @(Get-ChildItem "$src/logs/run-*.jsonl", "$src/reports/run-summary-*.md", "$src/reports/morning-*.md", "$src/reports/morning-*.json", "$src/heartbeat.json" -File)
if ($label -eq 'manual') { $files += Get-Item "$src/crash-evidence.json" }
foreach ($file in $files) {
  $copy = Copy-Item -LiteralPath $file.FullName -Destination $dest.FullName -PassThru
  if ((Get-FileHash $file.FullName).Hash -ne (Get-FileHash $copy.FullName).Hash) { throw 'Hash mismatch' }
  Get-FileHash $copy.FullName -Algorithm SHA256
}
```

4. Record hashes, exact revision, operator, target, duration, heartbeat gap and memory trend, task counts, usage gaps, failures and links in [TEST_REPORT](../TEST_REPORT.md). Check `night.started` and `night.ended` for the same PID, `completedWindow: true`, measured elapsed time ≥ the claimed duration, and non-probe activity. A deadline alone, a summary ledger window or two unrelated processes cannot prove unattended operation.
