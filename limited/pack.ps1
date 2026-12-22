param([switch]$PoeReadOnly,[switch]$BundleOnly)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
$work=Join-Path $PSScriptRoot '.work'
$out=Join-Path $PSScriptRoot $(if($PoeReadOnly){'poe-out'}else{'out'})
$variant=if($PoeReadOnly){'poe'}else{'minimal'}
$node="$work\node-v24.24.0-win-x64\node.exe"
$src="$work\source"
$prod="$work\production"
$env:NODE_OPTIONS=$null
$env:NODE_PATH=$null
Copy-Item "$PSScriptRoot\limited.ts" "$src\src\limited.ts"
if($PoeReadOnly){
 foreach($m in 'poe','hud','grid','staff','bag','lab'){
   Copy-Item "$PSScriptRoot\$m.ts" "$src\src\$m.ts"
 }
}
if($BundleOnly -and (!$PoeReadOnly -or !(Test-Path -LiteralPath "$out\server.mjs"))){
 throw 'BundleOnly requires an existing PoE read-only deployment'
}
Copy-Item "$PSScriptRoot\bundle.mjs","$PSScriptRoot\components.mjs" -Destination $src
# Change only the isolated copy of the upstream OCR transport. The project's recognition,
# geometry and word grouping stay intact. The original process-spawning code is not emitted.
$bridge=Get-Content -LiteralPath "$root\src\engine\ocr-bridge.ts" -Raw
$start=$bridge.IndexOf('// Resolve bin/win-ocr.exe')
$end=$bridge.IndexOf('// Word merging')
if ($start -lt 0 -or $end -lt $start) {throw 'Inspect new OCR source layout before building'}
$bridge=$bridge.Substring(0,$start)+$bridge.Substring($end)
$bridge=$bridge -replace '(?m)^import .* from "node:(child_process|fs|url|path)";\r?\n',''
$start=$bridge.IndexOf('  if (!existsSync(EXE_PATH))')
$end=$bridge.IndexOf('  const parsed = JSON.parse(output)', $start)
if ($start -lt 0 -or $end -lt $start) {throw 'No OCR bridge insertion point'}
$native=@'
  const ocr=nativeEngine as unknown as {win32LimitedOcr(png:Buffer, language:string):Promise<string>};
  const output=await ocr.win32LimitedOcr(Buffer.from(pngBase64,"base64"),language);
'@
$bridge=$bridge.Substring(0,$start)+$native+[char]10+$bridge.Substring($end)
Set-Content -LiteralPath "$src\src\engine\ocr-bridge.ts" -Value $bridge -Encoding utf8NoBOM
Push-Location $src
try {
 & $node node_modules/typescript/bin/tsc --project tsconfig.json --sourceMap false --declaration false --declarationMap false
 if ($LASTEXITCODE){throw 'Typecheck failed'}
 if($PoeReadOnly){ & $node bundle.mjs --poe }else{ & $node bundle.mjs }
 if ($LASTEXITCODE){throw 'Bundle failed'}
 if(!$PoeReadOnly){ & $node bundle.mjs --components }
 if ($LASTEXITCODE){throw 'Component test bundle failed'}
}finally{Pop-Location}
if(!$BundleOnly){
foreach($dir in @('dist','node_modules','node_modules\@img')){[void](New-Item (Join-Path $out $dir) -ItemType Directory -Force)}
Copy-Item "$PSScriptRoot\server.mjs","$root\LICENSE" -Destination $out
Copy-Item "$PSScriptRoot\native.js" -Destination "$out\dist\index.js"
Copy-Item "$work\rust\$variant\desktop-touch-engine.win32-x64-msvc.node" -Destination $out
Set-Content "$out\package.json" '{"type":"module","private":true}' -Encoding utf8NoBOM
foreach($pkg in @('sharp','@img\colour','@img\sharp-win32-x64','semver','detect-libc')) {
  $parent=Split-Path "$out\node_modules\$pkg"
  Copy-Item -LiteralPath "$prod\node_modules\$pkg" -Destination $parent -Recurse -Force
}
}
Copy-Item -LiteralPath "$PSScriptRoot\preview.mjs" -Destination $out -Force
$bad=Get-ChildItem -LiteralPath $out -Recurse -File | Where-Object { $_.Extension -in @('.ps1','.bat','.cmd','.vbs','.exe') }
if (Select-String -LiteralPath "$out\dist\engine\limited.mjs" -Quiet -Pattern '^(?!\s*(\*|//)).*(node:child_process|node:http|node:net|node:dns|node:dgram|key_locker|screenshot-cache|win-ocr\.exe|\beval\()') {throw 'Unexpected capabilities in bundle'}
if ($bad) { throw "Unexpected executable in output: $($bad.Name -join ', ')" }
"Local build at $out"
