# Runs one build step with Tirion, then the project's checks.
#   .\scripts\win\tirion-step.ps1 -Step 01
# Tirion uses the model and access level you have configured in Tirion itself.
param(
    [Parameter(Mandatory = $true)][ValidatePattern('^(0[1-9]|1[01])$')][string]$Step,
    [ValidateRange(1, 7200)][int]$TimeoutSeconds = 3600,
    [switch]$AllowNetwork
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
$cliArgs = @("--prompt", $instruction, "--cd", $script:Root, "--timeout", "$TimeoutSeconds", "-o", $answer)
if ($AllowNetwork) { $cliArgs += "--allow-network" }
& tirion @cliArgs
if ($LASTEXITCODE -ne 0) { throw "Tirion failed (exit $LASTEXITCODE). Inspect partial work before retrying." }
Write-Host "Now running the project's own checks."
Invoke-Checked npm @("run", "check")
Write-Host "Checks passed. Review the diff (git diff), then commit this step before starting the next one."
