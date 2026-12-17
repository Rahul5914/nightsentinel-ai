# Creates .env from .env.example (never overwrites) and makes sure this folder is a Git repository.
. "$PSScriptRoot\_common.ps1"
if (Test-Path ".env") {
    Write-Host ".env already exists; leaving it alone."
} else {
    Copy-Item ".env.example" ".env"
    Write-Host "Created .env. Open it and fill in the values you have. It is ignored by Git."
}
if (-not (Test-Path ".git")) {
    Write-Warning "This folder is not a Git repository yet. The probe needs one commit. Run .\scripts\win\prepare-github.ps1"
}
