# Installs dependencies and checks the tools the project needs.
. "$PSScriptRoot\_common.ps1"
Assert-Node
Write-Host "Node $(node --version), npm $(npm --version)"
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    throw "Git was not found. Install Git for Windows from https://git-scm.com and open a new PowerShell window."
}
Invoke-Checked npm @("ci")
if (Get-Command tirion -ErrorAction SilentlyContinue) {
    Write-Host "Tirion found: $(tirion --version)"
} else {
    Write-Warning "Tirion was not found on PATH. It is needed for the build steps in tirion\prompts and for the repair agent."
}
Write-Host "Done. Next: .\scripts\win\init-config.ps1"
