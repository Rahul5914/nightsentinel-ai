# Type-checks and runs the whole test suite, including the real pull-the-plug test.
. "$PSScriptRoot\_common.ps1"
Assert-Node
Assert-Installed
Invoke-Checked npm @("run", "accept", "--", "acceptance/01-security-guards.test.ts", "acceptance/02-findings-triage.test.ts")
Invoke-Checked npm @("run", "check")
Invoke-Checked npm @("--prefix", "dashboard", "run", "build")
