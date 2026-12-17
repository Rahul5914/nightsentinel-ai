# Runs one build step with Tirion, then the project's checks.
#   .\scripts\win\tirion-step.ps1 -Step 01
# Tirion uses the model and access level you have configured in Tirion itself.
param(
    [Parameter(Mandatory = $true)][string]$Step,
    [int]$TimeoutSeconds = 3600
)
. "$PSScriptRoot\_common.ps1"
Assert-Node
Assert-Installed
if (-not (Get-Command tirion -ErrorAction SilentlyContinue)) {
    throw "Tirion was not found on PATH. Open a new PowerShell window after installing it, then try again."
}
$prompt = Get-ChildItem "tirion\prompts" -Filter "$Step-*.md" | Select-Object -First 1
if (-not $prompt) {
    throw "No prompt file starts with '$Step-' in tirion\prompts."
}
$relative = "tirion/prompts/$($prompt.Name)"
New-Item -ItemType Directory -Force "tirion\logs" | Out-Null
$answer = "tirion\logs\$($prompt.BaseName).answer.md"
$instruction = "Read tirion/RULES.md and docs/OMEGA_VERIFIED_API.md, then carry out every instruction in $relative. Run its acceptance commands and fix failures until they pass. Finish with a list of the files you changed and anything left undone."
Write-Host "Running Tirion on $relative (time limit $TimeoutSeconds s). Its final answer goes to $answer"
& tirion --prompt $instruction --cd $script:Root --timeout $TimeoutSeconds --allow-network -o $answer
Write-Host "Tirion exited with code $LASTEXITCODE (0 done, 1 stopped or failed, 75 connection lost and safe to rerun, 143 timed out)."
Write-Host "Now running the project's own checks."
Invoke-Checked npm @("run", "check")
Write-Host "Checks passed. Review the diff (git diff), then commit this step before starting the next one."
