# Starts the 2D desktop pet.
#
#   1. reads pet/settings.json (repo = your mesh-avatar-studio checkout)
#   2. copies pet/page/* into <repo>/work/pet so the dev server serves it
#   3. launches the Electron shell with that project
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts\start-pet.ps1
#   powershell ... -File scripts\start-pet.ps1 -Repo "D:\mesh-avatar-studio" -Project sakura
param(
  [string]$Repo = '',
  [string]$Project = '',
  [string]$Electron = '',
  [string]$Node = '',
  [int]$Height = 0
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$petDir = Join-Path $root 'pet'
$settingsPath = Join-Path $petDir 'settings.json'

if (-not (Test-Path $settingsPath)) { throw "missing $settingsPath" }
$settings = Get-Content $settingsPath -Raw -Encoding UTF8 | ConvertFrom-Json

if ($Repo) { $settings.repo = $Repo }
if ($Project) { $settings.project = $Project }
if ($Electron) { $settings.electron = $Electron }
if ($Node) { $settings.node = $Node }
if ($Height -gt 0) { $settings.height = $Height }

if (-not $settings.repo) {
  throw "settings.repo is empty. Edit pet\settings.json (repo = path to your mesh-avatar-studio checkout) or pass -Repo."
}
if (-not (Test-Path $settings.repo)) { throw "repo not found: $($settings.repo)" }

# The avatar page has to live inside the checkout so the dev server can serve it.
$pageTarget = Join-Path $settings.repo 'work\pet'
New-Item -ItemType Directory -Force -Path $pageTarget | Out-Null
Copy-Item (Join-Path $petDir 'page\*') $pageTarget -Force

if (-not $settings.electron) {
  $candidate = Join-Path $root 'electron\runtime\electron.exe'
  if (Test-Path $candidate) { $settings.electron = $candidate }
}
if (-not $settings.electron -or -not (Test-Path $settings.electron)) {
  throw "Electron not found. Run scripts\get-electron.ps1 once, or set electron in pet\settings.json."
}

# Persist whatever was resolved so the next launch needs no arguments.
$settings | ConvertTo-Json -Depth 5 | Set-Content $settingsPath -Encoding UTF8

$env:PET_REPO = $settings.repo
$env:PET_PROJECT = $settings.project

Write-Host "2D desktop pet" -ForegroundColor Cyan
Write-Host "  repo    = $($settings.repo)"
Write-Host "  project = $($settings.project)"
Write-Host "  log     = $env:APPDATA\dsh-2d-desktop-pet\pet.log"
Write-Host "  drag = move, right-click = menu" -ForegroundColor DarkGray

Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
& $settings.electron $petDir --no-sandbox
