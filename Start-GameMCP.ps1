#requires -Version 7.0
# Stdio only. Pass the file name of a game process, never a command or a path.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[\p{L}\d_. -]{1,120}\.exe$')][string]$GameExe,
    [ValidatePattern('^[a-z][a-z0-9-]{0,39}$')][string]$Adapter,
    [ValidatePattern('^[a-z0-9_-]{1,32}$')][string]$Profile,
    [ValidateLength(1,80)][string]$Patch,
    [switch]$NoMemory,
    [switch]$SkillMemory,
    [switch]$AllowInput
)
$ErrorActionPreference='Stop'
if($NoMemory -and $SkillMemory){throw 'SkillMemory needs persistent storage. Remove one of the two flags.'}
$root=Join-Path $PSScriptRoot 'limited'
$node=Join-Path $root '.work\node-v24.24.0-win-x64\node.exe'
$server=Join-Path $root 'out-fast'
if(!(Test-Path -LiteralPath $node -PathType Leaf) -or !(Test-Path -LiteralPath "$server\fast\current.json" -PathType Leaf)){
    throw 'Build GameMCP first with pwsh -NoProfile -File limited/install.ps1'
}
# Do not inherit host overrides, API credentials or an ambient GAME_INPUT.
$start=[Diagnostics.ProcessStartInfo]::new()
$start.FileName=$node
$start.WorkingDirectory=$server
$start.UseShellExecute=$false
$start.CreateNoWindow=$true
$start.Environment.Clear()
foreach($key in 'SYSTEMROOT','WINDIR','TEMP','TMP','LOCALAPPDATA','USERPROFILE'){
    $value=[Environment]::GetEnvironmentVariable($key)
    if($value){$start.Environment[$key]=$value}
}
$start.Environment['GAME_EXE']=$GameExe
$start.Environment['GAME_FAST']='1'
$start.Environment['GAME_INPUT']=if($AllowInput){'1'}else{'0'}
$start.Environment['GAME_MEMORY']=if($NoMemory){'0'}else{'1'}
$start.Environment['GAME_SKILLS']=if($SkillMemory){'1'}else{'0'}
if($Adapter){$start.Environment['GAME_ADAPTER']=$Adapter}
if($Profile){$start.Environment['GAME_PROFILE']=$Profile}
if($Patch){$start.Environment['GAME_PATCH']=$Patch}
foreach($flag in '--preserve-symlinks','--preserve-symlinks-main','--disable-proto=throw','--permission','--allow-addons','--allow-fs-read=.'){
    $start.ArgumentList.Add($flag)
}
if(!$NoMemory){$start.ArgumentList.Add('--allow-fs-write=./profiles')}
$start.ArgumentList.Add('server.mjs')
$process=[Diagnostics.Process]::Start($start)
try{
    $process.WaitForExit()
    exit $process.ExitCode
}finally{$process.Dispose()}
