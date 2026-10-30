[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$SourceRoot,
    [Parameter(Mandatory=$true)][string]$BuildRoot,
    [Parameter(Mandatory=$true)][string]$HelpersRoot,
    [Parameter(Mandatory=$true)][string]$RuntimeRoot,
    [string]$Zig = 'zig'
)
# Build the actual CSQTTR source, never relabel an older APK binary. Caller
# supplies cargo-ndk, Android NDK and CMake on PATH (as for the Android app).
$ErrorActionPreference='Stop'
$repoRoot=Split-Path -Parent $PSScriptRoot
$SourceRoot=[IO.Path]::GetFullPath($SourceRoot)
if ($BuildRoot -notmatch '^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+)') { throw 'Use a new absolute build directory' }
$BuildRoot=[IO.Path]::GetFullPath($BuildRoot)
if (Test-Path -LiteralPath $BuildRoot) { throw 'Use a new absolute build directory' }
if ((Get-Content -Raw "$SourceRoot/app/build.gradle.kts") -notmatch 'versionName\s*=\s*"2\.5\.3"') { throw 'Expected CSQTTR Android release 2.5.3' }
New-Item -ItemType Directory -Force "$BuildRoot/source","$BuildRoot/package","$BuildRoot/tmp" | Out-Null
Get-ChildItem "$SourceRoot/rust-client" -Recurse -File -Force | Where-Object { $_.FullName -notmatch '[\\/](target|\.git)[\\/]' } | ForEach-Object {
    $relative=$_.FullName.Substring("$SourceRoot/rust-client/".Length)
    $destination=Join-Path "$BuildRoot/source/rust-client" $relative
    New-Item -ItemType Directory -Force (Split-Path -Parent $destination) | Out-Null
    Copy-Item -LiteralPath $_.FullName -Destination $destination
}
Copy-Item -Recurse "$SourceRoot/shared" "$BuildRoot/source/shared"
Copy-Item "$SourceRoot/domains.txt","$SourceRoot/LICENSE" "$BuildRoot/source/"
$env:CARGO_TARGET_DIR="$BuildRoot/target"
$env:TEMP="$BuildRoot/tmp"
$env:TMP=$env:TEMP
if (-not $env:CARGO_HOME) { $env:CARGO_HOME="$BuildRoot/cargo" }
Push-Location "$BuildRoot/source/rust-client"
try {
    & cargo ndk -t arm64-v8a -P 26 build --release --locked
    if ($LASTEXITCODE -ne 0) { throw 'Client build failed' }
} finally { Pop-Location }
Copy-Item "$BuildRoot/target/aarch64-linux-android/release/client" "$BuildRoot/package/client"
# Only PT_INTERP changes. Executable code and the transport implementation stay
# byte-for-byte identical to this source build; no global Android paths change.
$clientPath="$BuildRoot/package/client"
$elf=[IO.File]::ReadAllBytes($clientPath)
if ($elf.Length -lt 64 -or [Text.Encoding]::ASCII.GetString($elf,1,3) -ne 'ELF' -or $elf[4] -ne 2 -or $elf[5] -ne 1 -or [BitConverter]::ToUInt16($elf,18) -ne 183) { throw 'Expected little-endian ARM64 ELF64' }
$phoff=[BitConverter]::ToUInt64($elf,32)
$phsize=[BitConverter]::ToUInt16($elf,54)
$phcount=[BitConverter]::ToUInt16($elf,56)
$patched=$false
for ($i=0; $i -lt $phcount; $i++) {
    $entry=[int]($phoff + $i*$phsize)
    if ([BitConverter]::ToUInt32($elf,$entry) -ne 3) { continue }
    $offset=[int][BitConverter]::ToUInt64($elf,$entry+8)
    $size=[int][BitConverter]::ToUInt64($elf,$entry+32)
    $replacement=[Text.Encoding]::ASCII.GetBytes("/opt/csqtt250/linker`0")
    if ($offset -lt 0 -or $offset+$size -gt $elf.Length -or $replacement.Length -gt $size) { throw 'Invalid ELF interpreter region' }
    [Array]::Clear($elf,$offset,$size)
    [Array]::Copy($replacement,0,$elf,$offset,$replacement.Length)
    $patched=$true
}
if (-not $patched) { throw 'ELF interpreter is missing' }
[IO.File]::WriteAllBytes($clientPath,$elf)
'2.5.3-apk-router' | Set-Content -Encoding ascii "$BuildRoot/package/client-version"
# Compile the helper with the CLI used by csqtt-run-253.sh. An arbitrary
# prebuilt helper may interpret "fd-only" as MTU and silently leave TUN absent.
& $Zig cc -target aarch64-linux-musl -static -Os -s "$PSScriptRoot/csqtt-tun-fd.c" -o "$BuildRoot/package/csqtt-tun-fd"
if ($LASTEXITCODE -ne 0) { throw 'TUN helper build failed' }
# Build the event adapter from the matching source: old helpers misread
# 2.5.3 workers=/pad= CONFIG metadata as base64 routing and leave TUN without IP.
Copy-Item -Recurse "$PSScriptRoot/csqtt-native-events" "$BuildRoot/source/csqtt-native-events"
& cargo build --release --manifest-path "$BuildRoot/source/csqtt-native-events/Cargo.toml" --target aarch64-unknown-linux-musl
if ($LASTEXITCODE -ne 0) { throw 'Native event adapter build failed (configure the ARM64 musl linker)' }
Copy-Item "$BuildRoot/target/aarch64-unknown-linux-musl/release/csqtt-native-events" "$BuildRoot/package/csqtt-native-events"
Copy-Item -LiteralPath "$HelpersRoot/csqtt-flock" -Destination "$BuildRoot/package/csqtt-flock"
foreach ($name in @('csqtt-run-253.sh','csqtt-dns-sync.sh','csqtt-js-calls.sh','csqtt-api-calls.sh','vk-manual-hashes.sh','S99csqtt')) {
    Copy-Item -LiteralPath "$PSScriptRoot/$name" -Destination "$BuildRoot/package/$name"
}
Copy-Item -Recurse -LiteralPath $RuntimeRoot -Destination "$BuildRoot/package/runtime"
Copy-Item "$SourceRoot/LICENSE" "$BuildRoot/package/LICENSE.CSQTT"
$inputs=Get-ChildItem "$BuildRoot/source" -File -Recurse | Sort-Object FullName | ForEach-Object {
    '{0}  {1}' -f (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLower(),$_.FullName.Substring("$BuildRoot/source/".Length).Replace('\','/')
}
[IO.File]::WriteAllLines("$BuildRoot/source/SHA256SUMS",$inputs,[Text.UTF8Encoding]::new($false))
$sourceHash=(Get-FileHash "$BuildRoot/source/SHA256SUMS" -Algorithm SHA256).Hash.ToLower()
[IO.File]::WriteAllText("$BuildRoot/package/SOURCE","release=CSQTTR-2.5.3`nsource_manifest_sha256=$sourceHash`nclient=rust-client (Cargo package version retained from source)`n",[Text.UTF8Encoding]::new($false))
& tar -czf "$BuildRoot/csqttr-source-2.5.3-router.tar.gz" -C "$BuildRoot/source" .
if ($LASTEXITCODE -ne 0) { throw 'Source archive failed' }
& tar -czf "$BuildRoot/csqtt-client-arm64-v8a.tar.gz" -C "$BuildRoot/package" .
if ($LASTEXITCODE -ne 0) { throw 'Runtime archive failed' }
Get-FileHash "$BuildRoot/csqtt-client-arm64-v8a.tar.gz","$BuildRoot/csqttr-source-2.5.3-router.tar.gz" -Algorithm SHA256
