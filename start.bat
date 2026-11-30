@echo off
setlocal
set "DIR=%~dp0"
if "%DIR:~-1%"=="\" set "DIR=%DIR:~0,-1%"
cd /d "%DIR%"

set "ELECTRON=%DIR%\node_modules\electron\dist\electron.exe"

if not exist "%ELECTRON%" (
  if not exist "%DIR%\node_modules\electron" (
    call npm install --no-audit --no-fund >nul 2>&1
  )
  node "%DIR%\node_modules\electron\install.js" >nul 2>&1
)

if not exist "%DIR%\dist\index.html" (
  if exist "%DIR%\node_modules\.bin\vite.cmd" (
    call "%DIR%\node_modules\.bin\vite.cmd" build >nul 2>&1
  )
)

if not exist "%ELECTRON%" (
  echo [Cortex] Error: falta Electron. Ejecuta: powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1
  exit /b 1
)

start "" "%ELECTRON%" "%DIR%" %*
endlocal
