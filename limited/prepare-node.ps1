[CmdletBinding()]
param([switch]$Offline)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
$work=Join-Path $PSScriptRoot '.work'
$build=Join-Path $work 'source'
$tool=Join-Path $work 'node-v24.24.0-win-x64'
foreach($folder in @($work,$build,"$work\tmp","$work\user","$work\cache")){[void](New-Item $folder -ItemType Directory -Force)}
$env:PATH="$tool;$env:SystemRoot\System32;$env:SystemRoot"
$env:HOME=$env:USERPROFILE=$env:APPDATA=$env:LOCALAPPDATA="$work\user"
$env:TEMP=$env:TMP="$work\tmp"
$env:NPM_CONFIG_CACHE="$work\cache"
$env:NPM_CONFIG_USERCONFIG="$work\user\.npmrc"
$env:NPM_CONFIG_GLOBALCONFIG="$work\user\global.npmrc"
$env:NO_UPDATE_NOTIFIER="1"
$env:NPM_CONFIG_IGNORE_SCRIPTS="true"
$env:NPM_CONFIG_AUDIT="false"
$env:NPM_CONFIG_UPDATE_NOTIFIER="false"
if($Offline){ $env:NPM_CONFIG_OFFLINE='true' }
foreach($key in @('GH_TOKEN','GITHUB_TOKEN','NODE_OPTIONS','NODE_PATH','NODE_AUTH_TOKEN','NPM_TOKEN')){[Environment]::SetEnvironmentVariable($key,$null,'Process')}
$nodeZip=Join-Path $work "node-v24.24.0-win-x64.zip"
if(!(Test-Path -LiteralPath "$tool\node.exe")) {
  # Pinned from https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
  $hash='97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
  if(!(Test-Path -LiteralPath $nodeZip -PathType Leaf) -or (Get-FileHash -LiteralPath $nodeZip).Hash -ne $hash){
    if($Offline){throw 'No verified cached Node distribution'}
    Invoke-WebRequest 'https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip' -OutFile "$nodeZip.part"
    if((Get-FileHash -LiteralPath "$nodeZip.part").Hash -ne $hash){throw 'Node digest mismatch'}
    Move-Item -LiteralPath "$nodeZip.part" -Destination $nodeZip -Force
  }
  [IO.Compression.ZipFile]::ExtractToDirectory($nodeZip,$work,$true)
}
$node="$tool\node.exe"
$npm="$tool\node_modules\npm\bin\npm-cli.js"
if ((Get-AuthenticodeSignature -LiteralPath $node).Status -ne 'Valid'){throw 'Node signature not valid'}
foreach($file in @('package.json','package-lock.json','tsconfig.json','index.js','index.d.ts')) {Copy-Item -LiteralPath (Join-Path $root $file) -Destination $build}
Copy-Item -LiteralPath "$root\src" -Destination $build -Recurse -Force
Push-Location $build
try{
 & $node $npm ci --include=dev --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org/ --fetch-retries=1
 if($LASTEXITCODE){throw "npm ci failed"}
 & $node node_modules/typescript/bin/tsc --project tsconfig.json --sourceMap false --declaration false --declarationMap false
 if($LASTEXITCODE){throw 'tsc failed'}
}finally{Pop-Location}
$prod=Join-Path $work 'production'
[void](New-Item $prod -ItemType Directory -Force)
Copy-Item -Path "$root\release\package*.json" -Destination $prod -Force
Push-Location $prod
try {
 & $node $npm ci --omit=dev --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org/ --prefer-offline
 if($LASTEXITCODE){throw 'prod install failed'}
}finally{Pop-Location}
