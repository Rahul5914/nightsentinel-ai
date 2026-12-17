# Writes the morning report (Tirion step 10). Until that step is built, writes the plain run summary.
. "$PSScriptRoot\_common.ps1"
Assert-Node
Assert-Installed
if (Test-Path "src\agents\report.ts") {
    Invoke-Checked npm @("run", "-s", "report")
} else {
    Write-Warning "The morning report agent is not built yet (Tirion step 10). Writing the plain run summary instead."
    Invoke-Checked npm @("run", "-s", "summary")
}
