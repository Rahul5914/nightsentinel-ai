# Node writes UTF-8 directly. Do not use PowerShell 5.1 output redirection for reports.
. "$PSScriptRoot\_common.ps1"
Assert-Node
Assert-Installed
Invoke-Checked npm @("run", "-s", "report")
