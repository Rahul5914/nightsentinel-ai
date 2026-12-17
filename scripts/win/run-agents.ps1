# Queues work for the target repository's current commit and processes the queue once.
. "$PSScriptRoot\_common.ps1"
Assert-Node
Assert-Installed
Invoke-Checked npm @("run", "-s", "enqueue")
Invoke-Checked npm @("run", "-s", "worker", "--", "--idle-exit")
Invoke-Checked npm @("run", "-s", "status")
