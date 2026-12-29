param([switch]$SkipRust,[switch]$Fast)
$ErrorActionPreference='Stop'
if (!$SkipRust) { & "$PSScriptRoot\build-rust.ps1" -Minimal -Offline }
$work=Join-Path $PSScriptRoot '.work'
$src=Join-Path $work 'source'
$profileDir=if ($Fast) { 'out-fast' } else { 'out-fields-v2' }
$out=Join-Path $PSScriptRoot $profileDir
if (!(Select-String -Quiet -LiteralPath "$src\src\engine\ocr-bridge.ts" -SimpleMatch 'win32LimitedOcr')) {
    throw 'Prepare the isolated source with pack.ps1 first'
}
$node="$work\node-v24.24.0-win-x64\node.exe"
$env:NODE_OPTIONS=$null
$env:NODE_PATH=$null
Copy-Item -LiteralPath "$PSScriptRoot\limited.ts" -Destination "$src\src\limited.ts"
$bundler=(Get-Content -Raw -LiteralPath "$PSScriptRoot\bundle.mjs")
if (!$bundler.Contains('../../out/dist/engine/limited.mjs')) {throw 'Inspect new output layout'}
Set-Content -LiteralPath "$src\fields.mjs" -Value $bundler.Replace('../../out/dist/engine/limited.mjs',"../../$profileDir/dist/engine/limited.mjs") -Encoding utf8NoBOM
if (!(Test-Path -LiteralPath $out)) {
    Copy-Item -LiteralPath "$PSScriptRoot\out" -Destination $out -Recurse
}
$moduleName='desktop-touch-engine.win32-x64-msvc.node'
$nativeFile=Join-Path "$work\rust\minimal" $moduleName
if ($Fast) {
    # Windows may still have the previous addon mapped into a running session.
    $moduleName='desktop-touch-engine.'+(Get-FileHash -LiteralPath $nativeFile).Hash.ToLowerInvariant()+'.node'
}
$installed=Join-Path $out $moduleName
if (!(Test-Path -LiteralPath $installed) -or
    (Get-FileHash -LiteralPath $nativeFile).Hash -ne (Get-FileHash -LiteralPath $installed).Hash) {
    Copy-Item -LiteralPath $nativeFile -Destination $installed -Force
}
Push-Location $src
try {
    & $node node_modules/typescript/bin/tsc --project tsconfig.json --sourceMap false --declaration false --declarationMap false
    if ($LASTEXITCODE) {throw 'Typecheck failed'}
    & $node fields.mjs
    if ($LASTEXITCODE) {throw 'Bundle failed'}
}finally{Pop-Location}
Copy-Item -LiteralPath "$PSScriptRoot\preview.mjs" -Destination $out -Force
if (Select-String -LiteralPath "$out\dist\engine\limited.mjs" -Quiet -Pattern '^(?!\s*(\*|//)).*(node:child_process|node:http|node:net|node:dns|node:dgram|key_locker|screenshot-cache|win-ocr\.exe|\beval\()') {throw 'Unexpected capabilities in bundle'}
if ($Fast) {
    $entry=[IO.File]::ReadAllText("$PSScriptRoot\native.js").Replace('desktop-touch-engine.win32-x64-msvc.node',$moduleName)
    [IO.File]::WriteAllText("$out\dist\index.js",$entry)
    $profiles=Join-Path $out 'profiles'
    if (!(Test-Path -LiteralPath $profiles)) { New-Item -ItemType Directory -Path $profiles | Out-Null }
    if ((Get-Item -LiteralPath $profiles).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'Unexpected link for game profiles'
    }
    $target=Join-Path $out 'fast'
    if (!(Test-Path -LiteralPath $target)) { New-Item -ItemType Directory -Path $target | Out-Null }
    if ((Get-Item -LiteralPath $target).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'Unexpected link for fast releases'
    }
    $version='v'+[datetime]::UtcNow.Ticks+'-'+[guid]::NewGuid().ToString('N').Substring(0,8)
    $release=Join-Path $target $version
    New-Item -ItemType Directory -Path $release | Out-Null
    foreach($part in 'api','layout','events','observe','cards','rank','memory','scan','knowledge','fingerprints','card-retry','market-review','transfer','character','geometry','icons','decision') {
        Copy-Item -LiteralPath "$PSScriptRoot\fast\$part.mjs" -Destination $release
    }
    Copy-Item -LiteralPath "$PSScriptRoot\hot.mjs","$PSScriptRoot\server.mjs","$PSScriptRoot\profile-store.mjs","$PSScriptRoot\flow.mjs","$PSScriptRoot\routes.mjs" -Destination $out -Force
    Copy-Item -LiteralPath "$PSScriptRoot\adapters.mjs" -Destination $out -Force
    Copy-Item -LiteralPath "$PSScriptRoot\skill-library.mjs","$PSScriptRoot\skill-store.mjs" -Destination $out -Force
    Copy-Item -LiteralPath "$PSScriptRoot\memory-model.mjs","$PSScriptRoot\memory-store.mjs" -Destination $out -Force
    foreach($part in 'inventory','inventory-scan','inventory-focus','inventory-triage','inventory-rules','inventory-shapes','inventory-highlight','inventory-aim',
        'inventory-atlas','inventory-visual','inventory-lessons','inventory-space','inventory-sort','inventory-proof','inventory-recovery'){
        Copy-Item -LiteralPath "$PSScriptRoot\$part.mjs" -Destination $out -Force
    }
    Copy-Item -LiteralPath "$PSScriptRoot\director.mjs","$PSScriptRoot\signals.mjs","$PSScriptRoot\changes.mjs","$PSScriptRoot\watch-profiles.mjs" -Destination $out -Force
    foreach($part in 'scene','scene-map','scene-render','scene-memory','scene-queue','scene-survey',
        'scene-adaptive','tooltip-vision','tooltip-ocr','capture-session','insight','intent','session-record','session-frames') {
        Copy-Item -LiteralPath "$PSScriptRoot\$part.mjs" -Destination $out -Force
    }
    $adapters=Join-Path $out 'adapters'
    if (!(Test-Path -LiteralPath $adapters)) { New-Item -ItemType Directory -Path $adapters | Out-Null }
    if ((Get-Item -LiteralPath $adapters).Attributes -band [IO.FileAttributes]::ReparsePoint) {throw 'Unexpected adapter link'}
    foreach($pack in Get-ChildItem -LiteralPath "$PSScriptRoot\adapters" -Filter '*.json' -File) {
        Copy-Item -LiteralPath $pack.FullName -Destination $adapters -Force
    }
    Push-Location $out
    try {
        $digest=& $node --preserve-symlinks --preserve-symlinks-main --disable-proto=throw --permission --allow-fs-read=. hot.mjs --verify $version
        if ($LASTEXITCODE -or $digest -isnot [string] -or $digest -cnotmatch '^[a-f0-9]{64}$') {
            throw 'Fast release verification failed'
        }
    } finally { Pop-Location }
    $tmp=Join-Path $target "$version.tmp"
    $marker=Join-Path $target 'current.json'
    # Bind local validation to the entry point, bundle and native binary
    # actually built. No host paths or profile information in the stamp.
    $stamp=[ordered]@{
        version=(Get-Content -LiteralPath "$PSScriptRoot\..\package.json" -Raw | ConvertFrom-Json).version
        source=(Get-FileHash -LiteralPath "$src\src\limited.ts").Hash.ToLowerInvariant()
        bundle=(Get-FileHash -LiteralPath "$out\dist\engine\limited.mjs").Hash.ToLowerInvariant()
        native=(Get-FileHash -LiteralPath $installed).Hash.ToLowerInvariant()
    }
    [IO.File]::WriteAllText("$out\dist\build.json",($stamp | ConvertTo-Json -Compress))
    $json=@{version=$version;digest=$digest} | ConvertTo-Json -Compress
    [IO.File]::WriteAllText($tmp,$json)
    [IO.File]::Move($tmp,$marker,$true)
    "Published fast release $version"
}
"Local build at $out"
