@echo off
setlocal
set ELECTRON_RUN_AS_NODE=
cd /d "%~dp0"
if exist "dist\v2.5.0\ProjectDesk-win32-x64\ProjectDesk.exe" (
  start "" "dist\v2.5.0\ProjectDesk-win32-x64\ProjectDesk.exe"
) else (
  call npm.cmd start
)

