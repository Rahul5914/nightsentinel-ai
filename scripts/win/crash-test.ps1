# Pull-the-plug test: starts a real task, kills the worker mid-step, restarts it, checks the evidence.
#   .\scripts\win\crash-test.ps1                      automated
#   .\scripts\win\crash-test.ps1 -Verify .nightsentinel   check evidence after pulling the plug by hand
param([string]$Verify = "", [ValidateSet("probe", "repair")][string]$Kind = "probe", [switch]$Archive)
. "$PSScriptRoot\_common.ps1"
Assert-Node
Assert-Installed
$cliArgs = @("run", "-s", "crash-test", "--")
if ($Verify) { $cliArgs += @("--verify", $Verify) } else { $cliArgs += @("--kind", $Kind) }
if ($Archive) { $cliArgs += "--archive" }
Invoke-Checked npm $cliArgs
