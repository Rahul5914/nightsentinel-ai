# Starts the dashboard. The dashboard is built in Tirion step 09.
. "$PSScriptRoot\_common.ps1"
Assert-Node
Assert-Installed
if (-not (Test-Path "dashboard\package.json")) {
    throw "The dashboard does not exist yet. Build it with: .\scripts\win\tirion-step.ps1 -Step 09"
}
Invoke-Checked npm @("run", "-s", "dashboard")
