@echo off
rem Double-click to put the avatar on the desktop.
setlocal
set "HERE=%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%HERE%start-pet.ps1"
if errorlevel 1 pause
