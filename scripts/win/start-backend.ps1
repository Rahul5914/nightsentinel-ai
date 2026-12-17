# Starts the local API the dashboard reads from. The API is built in Tirion step 08.
. "$PSScriptRoot\_common.ps1"
Assert-Node
Assert-Installed
if (-not (Test-Path "src\server.ts")) {
    throw "The API does not exist yet. Build it with: .\scripts\win\tirion-step.ps1 -Step 08"
}
Invoke-Checked npm @("run", "-s", "api")
