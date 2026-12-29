# Builds the tray app on Windows and puts two installers into dist\: an .exe for one user, without administrator rights, and an .msi.
#
# Needs Rust with Microsoft's C++ build tools (https://rustup.rs offers both) and Node.js 22, for Tauri's own build program.
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { 'target' }
$bundle = "$target\release\bundle"

cargo test --locked
if ($LASTEXITCODE) { throw 'The tests failed.' }
# Tauri leaves the installers of older versions in its folder.
'dist', $bundle | Where-Object { Test-Path $_ } | Remove-Item -Recurse
npx --yes '@tauri-apps/cli@2.13.1' build --bundles 'nsis,msi' -- --locked
if ($LASTEXITCODE) { throw 'The build failed.' }

New-Item -ItemType Directory dist | Out-Null
Copy-Item "$bundle\nsis\*.exe", "$bundle\msi\*.msi" dist
Get-ChildItem dist | Get-FileHash -Algorithm SHA256 | ForEach-Object { "$($_.Hash.ToLower())  $(Split-Path $_.Path -Leaf)" }
