# Starts the unattended night shift. Default 6 hours. Leave this window open and do not touch it.
param([ValidateRange(0.000001, 24)][double]$Hours = 6)
. "$PSScriptRoot\_common.ps1"
Assert-Node
Assert-Installed
Write-Host "Starting a $Hours hour night shift at $(Get-Date -Format o)."
Write-Host "Before you walk away: plug in the laptop and stop it sleeping for the night"
Write-Host "(Settings > System > Power > Screen and sleep > 'When plugged in, put my device to sleep after' = Never)."
Write-Host "Logs: logs\run-<UTC-date>.jsonl under NS_DATA_DIR (default .nightsentinel). Configured repair mode can publish branches and drafts."
$duration = $Hours.ToString([System.Globalization.CultureInfo]::InvariantCulture)
Invoke-Checked npm @("run", "-s", "night", "--", "--hours", $duration)
