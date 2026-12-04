# NewsGrid installer for Windows: downloads the latest per-user installer and runs it.
# Installs to %LOCALAPPDATA%\Programs - no administrator rights, no UAC prompt.
#   irm https://raw.githubusercontent.com/vanbaalon/NewsGridAppPrototype/main/scripts/install-win.ps1 | iex
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # makes Invoke-WebRequest much faster
$url = 'https://github.com/vanbaalon/NewsGridAppPrototype/releases/latest/download/NewsGrid-Setup.exe'
$out = Join-Path $env:TEMP 'NewsGrid-Setup.exe'
Write-Host 'Downloading NewsGrid...'
Invoke-WebRequest -Uri $url -OutFile $out -UseBasicParsing
Unblock-File -Path $out
Write-Host 'Installing (no administrator rights needed)...'
# The one-click installer shows a short progress window and then starts NewsGrid.
Start-Process -FilePath $out -Wait
Remove-Item $out -ErrorAction SilentlyContinue
Write-Host 'Done. NewsGrid is in the Start menu.'
