# Makes this folder a Git repository with a first commit. It does NOT push anything and does not
# touch your GitHub account: it prints the commands for you to run.
. "$PSScriptRoot\_common.ps1"

if (-not (Test-Path ".git")) {
    Invoke-Checked git @("init", "-b", "main")
} else {
    & git rev-parse --verify --quiet HEAD | Out-Null
    if ($LASTEXITCODE -eq 0) {
        Write-Host "Repository already has a commit. Leaving index and history untouched."
        return
    }
}

if (Test-Path ".env") {
    & git check-ignore -q .env
    if ($LASTEXITCODE -ne 0) {
        throw ".env is not ignored by Git. Stop and fix .gitignore before committing anything."
    }
}

Invoke-Checked git @("status", "--short")
if ((Read-Host "Review all paths for private data. Type COMMIT to stage and commit this initial tree") -cne "COMMIT") {
    throw "Initial commit cancelled."
}
Invoke-Checked git @("add", "-A")
$staged = & git diff --cached --name-only
if ($LASTEXITCODE -ne 0) { throw "Could not inspect staged paths." }
if ($staged) {
    Invoke-Checked git @("commit", "-m", "chore: NightSentinel AI starter (kernel, tests, Tirion prompt pack)")
} else {
    Write-Host "Nothing new to commit."
}

Write-Host ""
Write-Host "Next, create an EMPTY public repository at https://github.com/new (no README, no licence), then run:"
Write-Host "  git remote add origin https://github.com/<your-user>/nightsentinel-ai.git"
Write-Host "  git push -u origin main"
