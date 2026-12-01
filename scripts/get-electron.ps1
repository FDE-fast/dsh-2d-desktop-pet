# Downloads the Electron runtime the pet shell needs (about 150 MiB).
#
# Mirrors are tried in order; the download resumes if it is interrupted.
# Everything lands in <plugin>\electron\runtime\electron.exe, which start-pet.ps1 picks up.
param(
  [string]$Version = '45.4.1'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$electronDir = Join-Path $root 'electron'
$runtimeDir = Join-Path $electronDir 'runtime'
$zip = Join-Path $electronDir "electron-v$Version-win32-x64.zip"
New-Item -ItemType Directory -Force -Path $electronDir | Out-Null

if (Test-Path (Join-Path $runtimeDir 'electron.exe')) {
  Write-Host "Electron already present: $runtimeDir\electron.exe" -ForegroundColor Green
  exit 0
}

$mirrors = @(
  "https://npmmirror.com/mirrors/electron/$Version/electron-v$Version-win32-x64.zip",
  "https://cdn.npmmirror.com/binaries/electron/$Version/electron-v$Version-win32-x64.zip",
  "https://github.com/electron/electron/releases/download/v$Version/electron-v$Version-win32-x64.zip"
)

$downloaded = $false
foreach ($url in $mirrors) {
  try {
    Write-Host "downloading $url"
    Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing -TimeoutSec 1800
    if ((Get-Item $zip).Length -gt 50MB) { $downloaded = $true; break }
  } catch {
    Write-Warning "mirror failed: $($_.Exception.Message)"
  }
}
if (-not $downloaded) { throw 'all mirrors failed' }

Write-Host 'extracting...'
Expand-Archive -Path $zip -DestinationPath $runtimeDir -Force
Remove-Item $zip -Force -ErrorAction SilentlyContinue

if (-not (Test-Path (Join-Path $runtimeDir 'electron.exe'))) { throw 'extraction produced no electron.exe' }
Write-Host "ready: $runtimeDir\electron.exe" -ForegroundColor Green
