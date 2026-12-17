# Type-checks and runs the whole test suite, including the real pull-the-plug test.
. "$PSScriptRoot\_common.ps1"
Assert-Node
Assert-Installed
Invoke-Checked npm @("run", "check")
