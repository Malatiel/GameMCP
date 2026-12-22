# Run in a new PowerShell process. The build, tools and caches stay in .work\rust.
[CmdletBinding()]
param(
    [switch]$Offline,
    [switch]$Minimal,
    [switch]$PoeReadOnly,
    [string]$VisualStudio,
    [string]$WindowsSdk,
    [ValidatePattern('^\d+\.\d+\.\d+\.\d+$')][string]$SdkVersion,
    [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$work = Join-Path $PSScriptRoot '.work\rust'
if ($PoeReadOnly -and !$Minimal) { throw '-PoeReadOnly requires -Minimal' }
$variant = if ($PoeReadOnly) { Join-Path $work 'poe' } elseif ($Minimal) { Join-Path $work 'minimal' } else { $work }
$source = Join-Path $variant 'source'
$toolchain = Join-Path $work 'toolchain'
if (!$VisualStudio) {
    $locator = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (Test-Path -LiteralPath $locator -PathType Leaf) {
        $VisualStudio = & $locator -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    }
    if (!$VisualStudio) { $VisualStudio = $env:VSINSTALLDIR }
    if (!$VisualStudio) { throw 'MSVC x64 tools not found. Install the C++ workload or provide -VisualStudio.' }
}
$VisualStudio = (Get-Item -LiteralPath $VisualStudio).FullName
$vcVersion = (Get-Content -LiteralPath "$VisualStudio\VC\Auxiliary\Build\Microsoft.VCToolsVersion.default.txt" -Raw).Trim()
$vc = "$VisualStudio\VC\Tools\MSVC\$vcVersion"
foreach ($path in @("$vc\bin\Hostx64\x64\link.exe", "$vc\lib\x64\libcmt.lib")) {
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) { throw "Required MSVC file missing: $path" }
}
$sdkRoots = if ($WindowsSdk) { $WindowsSdk } else {
    # SDK registration can differ between the x86 and x64 registry views.
    foreach ($key in 'SOFTWARE\WOW6432Node','SOFTWARE') {
        Get-ItemPropertyValue -LiteralPath "HKLM:\$key\Microsoft\Windows Kits\Installed Roots" -Name KitsRoot10 -ErrorAction SilentlyContinue
    }
    Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10'
}
$sdk = foreach ($directory in ($sdkRoots | Select-Object -Unique)) {
    $lib = Join-Path $directory 'Lib'
    if (!(Test-Path -LiteralPath $lib -PathType Container)) { continue }
    foreach ($item in (Get-ChildItem -LiteralPath $lib -Directory)) {
        if ($item.Name -notmatch '^10\.0\.\d+\.\d+$' -or ($SdkVersion -and $SdkVersion -ne $item.Name)) { continue }
        if ((Test-Path -LiteralPath "$item\um\x64\kernel32.lib" -PathType Leaf) -and
            (Test-Path -LiteralPath "$item\ucrt\x64\ucrt.lib" -PathType Leaf) -and
            (Test-Path -LiteralPath "$directory\Include\$($item.Name)\um\Windows.h" -PathType Leaf)) {
            [pscustomobject]@{ Parent = $item.Parent.Parent.FullName; Version = [version]$item.Name }
        }
    }
}
$selectedSdk = $sdk | Sort-Object Version -Descending | Select-Object -First 1
if (!$selectedSdk) { throw 'No complete Windows 10 or 11 x64 SDK found. Check -WindowsSdk and -SdkVersion.' }
$WindowsSdk = $selectedSdk.Parent
$SdkVersion = $selectedSdk.Version.ToString()
if ($CheckOnly) {
    [pscustomobject]@{VisualStudio=$VisualStudio; WindowsSdk=$WindowsSdk; SdkVersion=$SdkVersion}
    return
}

function Get-VerifiedBuildFile([string]$url, [string]$file, [string]$sha256) {
    if ((Test-Path -LiteralPath $file -PathType Leaf) -and (Get-FileHash -LiteralPath $file).Hash -eq $sha256) { return }
    if ($Offline) { throw "Missing or invalid local build input: $file" }
    curl.exe -q --proto '=https' --fail --silent --show-error --location --retry 3 --output "$file.part" $url
    if ($LASTEXITCODE -ne 0) { throw "Download failed: $url" }
    if ((Get-FileHash -LiteralPath "$file.part").Hash -ne $sha256) { throw "SHA-256 mismatch: $url" }
    Move-Item -LiteralPath "$file.part" -Destination $file -Force
}

function Set-MinimalEngine([string]$src) {
    # Keep the three original image primitives required by nativeEngine's load probe.
    # A new crate root excludes upstream UIA, L1, VBA, duplication and GPU code.
    $lib = [IO.File]::ReadAllText("$src\lib.rs")
    $entry = @(
        'use napi::bindgen_prelude::*;'
        'use napi_derive::napi;'
        'mod pixel_diff;'
        'mod dhash;'
        'mod limited_ocr;'
        'mod limited_regions;'
        '#[allow(dead_code)] mod win32;'
    )
    foreach ($symbol in 'compute_change_fraction', 'dhash_from_raw', 'hamming_distance') {
        $found = [regex]::Matches($lib, "(?ms)^#\[napi\]\r?\npub fn $symbol\(.*?^\}")
        if ($found.Count -ne 1) { throw "Cannot isolate image primitive $symbol" }
        $entry += $found[0].Value
    }
    [IO.File]::WriteAllLines("$src\lib.rs", [string[]]$entry)

    # Select modules explicitly. In a shared module, only these functions get
    # N-API registration. Private helpers remain available to the Rust compiler.
    $modules = [ordered]@{
        handle = @()
        safety = @()
        types = @()
        window = @(
            'enum_top_level_windows', 'get_foreground_window', 'get_window_text',
            'get_window_rect', 'is_window_visible', 'is_iconic', 'is_zoomed',
            'get_class_name', 'get_window_thread_process_id', 'get_window_long_ptr_w',
            'window_from_point'
        )
        dwm = @('get_window', 'is_window_cloaked', 'is_window_enabled')
        process = @('get_process_identity')
        dpi = @('set_process_dpi_awareness')
        mouse = @('move_cursor_absolute')
        gdi = @('print_window_to_buffer')
        wgc = @('wgc_capture_window')
    }
    if ($PoeReadOnly) { $modules.Remove('mouse') }
    else { $modules.wgc += @('wgc_survey_frame', 'wgc_survey_close') }
    $declarations = foreach ($module in $modules.Keys) {
        $path = "$src\win32\$module.rs"
        $code = [IO.File]::ReadAllText($path)
        $code = [regex]::Replace($code, '(?m)^#\[napi\]\r?\n(?=pub fn win32_(\w+)\()', {
            param($m)
            if ($modules[$module] -ccontains $m.Groups[1].Value) { return $m.Value }
            return ''
        })
        $registered = [regex]::Matches($code, '(?m)^#\[napi\]\r?\npub fn win32_(\w+)\(')
        $expected = $modules[$module]
        if ($registered.Count -ne $expected.Count -or
            [regex]::Matches($code, '(?m)^\s*#\[napi\b(?!\(object\)\])').Count -ne $expected.Count) {
            throw "Unexpected N-API registrations in $module"
        }
        [IO.File]::WriteAllText($path, $code)
        "pub(crate) mod $module;"
    }
    [IO.File]::WriteAllLines("$src\win32\mod.rs", [string[]]$declarations)
}

New-Item -ItemType Directory -Force -Path $work, $source, $toolchain | Out-Null
$settings = @{
    TEMP = $work
    TMP = $work
    CARGO_HOME = "$work\cargo-home"
    RUSTUP_HOME = "$work\rustup-home"
    CARGO_TARGET_DIR = "$variant\target"
    CARGO_PROFILE_RELEASE_LTO = 'false'
    CARGO_PROFILE_RELEASE_OPT_LEVEL = '1'
    CARGO_PROFILE_RELEASE_CODEGEN_UNITS = '16'
    PATH = "$toolchain\bin;$vc\bin\Hostx64\x64;$WindowsSdk\bin\$SdkVersion\x64;$env:PATH"
    LIB = "$vc\lib\x64;$WindowsSdk\Lib\$SdkVersion\ucrt\x64;$WindowsSdk\Lib\$SdkVersion\um\x64"
    INCLUDE = "$vc\include;$WindowsSdk\Include\$SdkVersion\ucrt;$WindowsSdk\Include\$SdkVersion\um;$WindowsSdk\Include\$SdkVersion\shared"
}
$previous = @{}
Push-Location -LiteralPath $work
try {
    foreach ($key in $settings.Keys) {
        $previous[$key] = [Environment]::GetEnvironmentVariable($key)
        [Environment]::SetEnvironmentVariable($key, $settings[$key])
    }

    # Pinned from https://static.rust-lang.org/dist/2026-11-27/channel-rust-stable.toml
    $triple = 'x86_64-pc-windows-msvc'
    $components = [ordered]@{
        cargo = '2b11b1e1838b7a4725d3a1c9a8ada9224725a288a7aefaa2f63a172f2428fc1c'
        'rust-std' = 'd0c5ef973943cc926f5d57716ffbaec82f94f30557da4607a668ba9b09b922a6'
        rustc = '89d7f3846c892f5c025dfbb8b9a0291895cf51c80441b9e9e4a1139b7218ea6c'
    }
    foreach ($pkg in $components.Keys) {
        $name = "$pkg-1.100.1-$triple"
        $part = if ($pkg -eq 'rust-std') { "rust-std-$triple" } else { $pkg }
        Get-VerifiedBuildFile "https://static.rust-lang.org/dist/2026-11-27/$name.tar.xz" "$work\$name.tar.xz" $components[$pkg]
        tar.exe -xf "$name.tar.xz" --strip-components 2 -C $toolchain "$name/$part/"
        if ($LASTEXITCODE -ne 0) { throw "Could not extract $name" }
    }
    # Pinned from https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
    Get-VerifiedBuildFile 'https://nodejs.org/dist/v24.24.0/win-x64/node.lib' "$work\node.lib" 'a0a84aa03917b578d286010b7521837e9ff1136ffb2e4a406c14316c33fd06f7'

    # Keep upstream untouched. Remove only the VBA module and its direct dependency.
    # The workspace member stays in the lockfile. Only desktop-touch-engine is selected.
    foreach ($name in @('Cargo.toml', 'Cargo.lock', 'build.rs', 'src', 'crates')) {
        Copy-Item -LiteralPath (Join-Path $root $name) -Destination $source -Recurse -Force
    }
    Copy-Item -LiteralPath "$work\node.lib" -Destination $source -Force
    $patches = @{
        'src\lib.rs' = '(?m)^#\[cfg\(windows\)\]\r?\nmod vba_bridge;\r?\n'
        'Cargo.toml' = '(?m)^engine-vba-bridge = \{ path = "crates/engine-vba-bridge" \}\r?\n'
        'Cargo.lock' = '(?m)^ "engine-vba-bridge",\r?\n'
    }
    foreach ($name in $patches.Keys) {
        $path = Join-Path $source $name
        $text = [IO.File]::ReadAllText($path)
        $pattern = $patches[$name]
        if ([regex]::Matches($text, $pattern).Count -ne 1) { throw "Expected a single VBA reference in $name" }
        [IO.File]::WriteAllText($path, [regex]::Replace($text, $pattern, ''))
    }
    if ($Minimal) {
        Set-MinimalEngine "$source\src"
        Copy-Item -LiteralPath "$PSScriptRoot\ocr.rs" -Destination "$source\src\limited_ocr.rs" -Force
        Copy-Item -LiteralPath "$PSScriptRoot\regions.rs" -Destination "$source\src\limited_regions.rs" -Force
        # All of these remain locked for the workspace, outside the selected library build.
        # Normalize the isolated copy. Under Git autocrlf a trailing CR moved
        # with the last dependency would otherwise produce an invalid CR CR LF.
        $manifest = [IO.File]::ReadAllText("$source\Cargo.toml").Replace("`r`n", "`n")
        $manifest = $manifest -replace '(?m)^engine-perception = \{ path = "crates/engine-perception" \}\r?\n', ''
        $unused = '(?m)^(crossbeam-queue|bincode|serde) = .+$'
        $dev = [regex]::Matches($manifest, $unused).Value -join "`n"
        $manifest = [regex]::Replace($manifest, $unused, '') -replace '(?m)^\[dev-dependencies\]', "[dev-dependencies]`n$dev"
        $features = '"Globalization", "Graphics_Imaging", "Media_Ocr", "Storage_Streams", "Graphics_Capture",'
        $manifest = $manifest.Replace('"Graphics_Capture",', $features)
        [IO.File]::WriteAllText("$source\Cargo.toml", $manifest)
    }
    if ($PoeReadOnly) {
        Copy-Item -LiteralPath "$PSScriptRoot\manual.rs" -Destination "$source\src\manual.rs" -Force
        [IO.File]::AppendAllText("$source\src\lib.rs", "`nmod manual;`n")
        # Keep upstream RAII teardown. Acquire the first available frame only.
        $wgc = "$source\src\win32\wgc.rs"
        $text = [IO.File]::ReadAllText($wgc)
        $drain = '(?ms)^        // 3\. Drain\..*?^        let frame = FrameGuard\(latest\.ok_or\(WgcError::NoFrame\)\?\);'
        if ([regex]::Matches($text, $drain).Count -ne 1) { throw 'Unexpected WGC capture loop' }
        $first = @'
        let deadline = Instant::now() + Duration::from_millis(opts.timeout_ms as u64);
        let frame = loop {
            if Instant::now() >= deadline {
                return Err(WgcError::NoFrame);
            }
            if let Ok(first) = pool.TryGetNextFrame() {
                break FrameGuard(first);
            }
            std::thread::sleep(Duration::from_millis(10));
        };
'@
        $text = [regex]::Replace($text, $drain, $first)
        $text = $text -replace '(?m)^            2,(?=\r?\n            item_size,)', '            1,'
        [IO.File]::WriteAllText($wgc, $text)
    } else {
        Copy-Item -LiteralPath "$PSScriptRoot\input.rs" -Destination "$source\src\limited_input.rs" -Force
        [IO.File]::AppendAllText("$source\src\lib.rs", "`n#[cfg(windows)]`nmod limited_input;`n")
        if ($Minimal) {
            Copy-Item -LiteralPath "$PSScriptRoot\build-identity.rs" -Destination "$source\src\build_identity.rs" -Force
            [IO.File]::AppendAllText("$source\src\lib.rs", "`n#[cfg(windows)]`nmod build_identity;`n")
        }
    }
    Set-Location -LiteralPath $source
    $cargoArgs = @('build', '--locked', '--no-default-features', '--lib', '-p', 'desktop-touch-engine', '--release', '--jobs', '8')
    if ($Offline) { $cargoArgs += '--offline' }
    & "$toolchain\bin\cargo.exe" @cargoArgs
    if ($LASTEXITCODE -ne 0) { throw 'Native module build failed' }

    $output = "$variant\desktop-touch-engine.win32-x64-msvc.node"
    Copy-Item -LiteralPath "$env:CARGO_TARGET_DIR\release\desktop_touch_engine.dll" -Destination $output -Force
    Write-Host "Built $output (SHA-256 $((Get-FileHash -LiteralPath $output).Hash))"
} finally {
    Pop-Location
    foreach ($key in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($key, $previous[$key])
    }
}
