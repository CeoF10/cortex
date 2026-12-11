@echo off
setlocal
set "DIR=%~dp0"
if "%DIR:~-1%"=="\" set "DIR=%DIR:~0,-1%"
cd /d "%DIR%"

set "BIN_RELEASE=%DIR%\src-tauri\target\release\cortex.exe"
set "BIN_DEBUG=%DIR%\src-tauri\target\debug\cortex.exe"

if not exist "%DIR%\dist\index.html" (
  call npm run build >nul 2>&1
)

if not exist "%BIN_RELEASE%" if not exist "%BIN_DEBUG%" (
  cargo build --release --manifest-path "%DIR%\src-tauri\Cargo.toml"
)

if exist "%BIN_RELEASE%" (
  start "" "%BIN_RELEASE%" %*
  exit /b 0
)

if exist "%BIN_DEBUG%" (
  start "" "%BIN_DEBUG%" %*
  exit /b 0
)

echo [Cortex] Error: no se pudo compilar el binario nativo Rust. Instala Rust (rustup) y ejecuta: npm run build:desktop
exit /b 1
endlocal
