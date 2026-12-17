# Pull-the-plug test: starts a real task, kills the worker mid-step, restarts it, checks the evidence.
#   .\scripts\win\crash-test.ps1                      automated
#   .\scripts\win\crash-test.ps1 -Verify .nightsentinel   check evidence after pulling the plug by hand
param([string]$Verify = "")
. "$PSScriptRoot\_common.ps1"
Assert-Node
Assert-Installed
if ($Verify) {
    Invoke-Checked npm @("run", "-s", "crash-test", "--", "--verify", $Verify)
} else {
    Invoke-Checked npm @("run", "-s", "crash-test")
}
