# Shared helpers for the NightSentinel PowerShell scripts. Dot-sourced by the others.
$ErrorActionPreference = "Stop"
$script:Root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Set-Location $script:Root

function Assert-Node {
    $node = Get-Command node -ErrorAction SilentlyContinue
    if (-not $node) {
        throw "Node.js was not found. Install Node.js 22.18 or later from https://nodejs.org and open a new PowerShell window."
    }
    $version = [version]((node --version).TrimStart("v"))
    if ($version -lt [version]"22.18.0") {
        throw "Node.js $version is too old. Omega needs 22.18 or later."
    }
}

function Assert-Installed {
    if (-not (Test-Path (Join-Path $script:Root "node_modules\@future-agi\omega-core\package.json")) -or
        -not (Test-Path (Join-Path $script:Root "node_modules\typescript\bin\tsc"))) {
        throw "Dependencies are not installed yet. Run .\scripts\win\install.ps1 first."
    }
}

function Invoke-Checked {
    param([string]$Command, [string[]]$Arguments)
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$Command $($Arguments -join ' ') failed with exit code $LASTEXITCODE."
    }
}
