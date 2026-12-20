#requires -Version 7.0
# Source build. No elevation, system installs, MCP client configuration or game access.
[CmdletBinding()]
param(
    [switch]$Offline,
    [string]$CacheFrom,
    [string]$VisualStudio,
    [string]$WindowsSdk,
    [string]$SdkVersion,
    [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or [Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture -ne 'X64') {
    throw 'Use PowerShell 7 x64 on Windows.'
}
$root = Split-Path -Parent $PSScriptRoot
$work = Join-Path $PSScriptRoot '.work'
foreach ($file in 'LICENSE','src\engine\ocr-bridge.ts','crates\engine-perception\Cargo.toml',
        'crates\engine-vba-bridge\Cargo.toml','Cargo.toml','Cargo.lock','build.rs',
        'package.json','package-lock.json','release\package.json','release\package-lock.json',
        'tsconfig.json','index.js','index.d.ts') {
    if (!(Test-Path -LiteralPath (Join-Path $root $file) -PathType Leaf)) {
        throw "Missing $file. Build from the complete source checkout including the parent of limited/."
    }
}
foreach ($folder in '.work','out','out-fast') {
    $item = Get-Item -LiteralPath (Join-Path $PSScriptRoot $folder) -Force -ErrorAction SilentlyContinue
    if ($item -and (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint))) {
        throw "Expected an ordinary directory for $folder."
    }
}
$options = @{}
foreach ($name in 'VisualStudio','WindowsSdk','SdkVersion') {
    if ($PSBoundParameters.ContainsKey($name)) { $options[$name] = $PSBoundParameters[$name] }
}
$tools = & "$PSScriptRoot\build-rust.ps1" -CheckOnly @options
Get-Command -Name tar.exe -CommandType Application | Out-Null
if (!$Offline) { Get-Command -Name curl.exe -CommandType Application | Out-Null }
Write-Host "Found MSVC at $($tools.VisualStudio) and Windows SDK $($tools.SdkVersion)."

# Only bring over archives and package caches. Never import credentials,
# extracted code, profiles, screenshots, build outputs or a Cargo config.
function Import-GameBuildCache([string]$RelativePath) {
    $from = Join-Path $CacheFrom $RelativePath
    $to = Join-Path $work $RelativePath
    $source = Get-Item -LiteralPath $from -Force
    if ($source.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Cache link refused at $from" }
    if ($CheckOnly) { return }
    if ($source.PSIsContainer) {
        foreach ($child in Get-ChildItem -LiteralPath $from -Force) {
            Import-GameBuildCache (Join-Path $RelativePath $child.Name)
        }
    } else {
        [void][IO.Directory]::CreateDirectory((Split-Path -Parent $to))
        [IO.File]::Copy($from, $to, $true)
    }
}
if ($CacheFrom) {
    $CacheFrom = (Get-Item -LiteralPath $CacheFrom -Force).FullName.TrimEnd('\')
    if ($CacheFrom -ne $work) {
        foreach ($inputName in 'node-v24.24.0-win-x64.zip','cache\_cacache\content-v2','cache\_cacache\index-v5',
                'rust\node.lib','rust\cargo-home\registry\cache','rust\cargo-home\registry\index',
                'rust\cargo-1.100.1-x86_64-pc-windows-msvc.tar.xz','rust\rust-std-1.100.1-x86_64-pc-windows-msvc.tar.xz',
                'rust\rustc-1.100.1-x86_64-pc-windows-msvc.tar.xz') {
            Import-GameBuildCache $inputName
        }
    }
}
if ($CheckOnly) { return }

# The build tools set process-level environment variables. Isolate each
# step so that neither the calling shell nor later build steps inherit them.
function Invoke-GameBuildStep([string]$ScriptName, [string[]]$Arguments = @()) {
    Write-Host "Running $ScriptName"
    & "$PSHOME\pwsh.exe" -NoLogo -NoProfile -NonInteractive -File "$PSScriptRoot\$ScriptName" @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$ScriptName failed with exit code $LASTEXITCODE" }
}
$networkArgs = @()
if ($Offline) { $networkArgs += '-Offline' }
$nativeArgs = @('-Minimal','-VisualStudio',$tools.VisualStudio,'-WindowsSdk',$tools.WindowsSdk,'-SdkVersion',$tools.SdkVersion)
Invoke-GameBuildStep 'prepare-node.ps1' $networkArgs
Invoke-GameBuildStep 'build-rust.ps1' ($nativeArgs + $networkArgs)
Invoke-GameBuildStep 'pack.ps1'
Invoke-GameBuildStep 'build-fields.ps1' @('-Fast','-SkipRust')
Write-Host "Build ready in $PSScriptRoot\out-fast"
