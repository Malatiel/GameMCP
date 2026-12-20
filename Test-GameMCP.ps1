#requires -Version 7.0
[CmdletBinding()]
param([switch]$Compare)
$ErrorActionPreference='Stop'
Push-Location -LiteralPath "$PSScriptRoot\limited"
try {
    $node='.\.work\node-v24.24.0-win-x64\node.exe'
    if(!(Test-Path -LiteralPath 'out-fast\fast\current.json')){throw 'Run limited/install.ps1 first'}
    & $node --test --test-reporter=spec '*.test.mjs' 'fast/*.test.mjs'
    if($LASTEXITCODE){throw 'GameMCP validation failed'}
    if($Compare){
        & $node compare-public.mjs --runs 5
        if($LASTEXITCODE){throw 'Unexpected comparison result'}
    }
} finally { Pop-Location }
