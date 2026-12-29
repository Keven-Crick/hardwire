# Installs Hardwire on Windows, for your user only. No administrator rights.
#
#   powershell -ExecutionPolicy ByPass -File install.ps1        the latest version from GitHub
#   powershell -ExecutionPolicy ByPass -File install.ps1 .      this copy of the repository
#
# It uses uv (https://docs.astral.sh/uv/), and installs that first if you don't have it. uv also brings a Python that is new enough.
# To remove Hardwire again: uv tool uninstall hardwire. Your chats and settings stay in ~\.hardwire.
& {     # so that these settings don't stay in your terminal
    $ErrorActionPreference = 'Stop'
    $PSNativeCommandUseErrorActionPreference = $false     # PowerShell 7 would end here whenever uv has something to say. The exit codes are looked at below
    $source = if ($args) { $args[0] } else { 'https://github.com/Keven-Crick/hardwire/archive/refs/heads/main.tar.gz' }
    $bin = if ($env:XDG_BIN_HOME) { $env:XDG_BIN_HOME } else { "$HOME\.local\bin" }     # where uv puts itself and what it installs
    $uv = Get-Command uv -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source
    if (-not $uv) {
        $uv = "$bin\uv.exe"
        if (-not (Test-Path $uv)) { Invoke-RestMethod https://astral.sh/uv/install.ps1 | Invoke-Expression }
    }
    & $uv tool install --reinstall $source
    if ($LASTEXITCODE) { throw "uv could not install Hardwire, see above. If Hardwire is running, end it first." }
    & $uv tool update-shell     # puts that folder on the PATH of new terminals
    if ($LASTEXITCODE) { Write-Host "  If a new terminal doesn't find hardwire, put $bin on your PATH." }
    Write-Host "`n  Hardwire is installed. Open a new terminal and start it with: hardwire`n  In this one: & `"$bin\hardwire`"`n`n  Optional, to take firmware apart: npm i -g rea-agents`n"
} @args
