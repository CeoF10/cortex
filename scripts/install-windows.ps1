<#
.SYNOPSIS
  Instalador nativo de Cortex para Windows 10 / 11 (PowerShell).
.DESCRIPTION
  Verifica Node.js y FFmpeg, instala dependencias, compila la app, configura opcionalmente
  Faster-Whisper (subtítulos IA) y crea accesos directos en el Menú Inicio, Escritorio y comando CLI "cortex".
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\install-windows.ps1
  powershell -ExecutionPolicy Bypass -File .\scripts\install-windows.ps1 -WithAI
  powershell -ExecutionPolicy Bypass -File .\scripts\install-windows.ps1 -Uninstall
#>

[CmdletBinding()]
param(
  [switch]$WithAI,
  [switch]$Force,
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'

$RootDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$StartMenuShortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Cortex.lnk'
$DesktopShortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Cortex.lnk'
$CliBinDir = Join-Path $env:LOCALAPPDATA 'Cortex\bin'
$CliShim = Join-Path $CliBinDir 'cortex.cmd'

function Write-Info($msg) { Write-Host "[Cortex] $msg" -ForegroundColor Cyan }
function Write-Ok($msg)   { Write-Host "[OK] $msg" -ForegroundColor Green }
function Write-Warn($msg) { Write-Host "[AVISO] $msg" -ForegroundColor Yellow }
function Write-Fail($msg) { Write-Host "[ERROR] $msg" -ForegroundColor Red; exit 1 }

if ($Uninstall) {
  Write-Info "Desinstalando accesos directos de Cortex..."
  foreach ($item in @($StartMenuShortcut, $DesktopShortcut, $CliShim)) {
    if (Test-Path $item) { Remove-Item -Force $item }
  }
  Write-Ok "Accesos directos y comando CLI de Cortex eliminados."
  exit 0
}

Set-Location $RootDir

# 1. Verificar Node.js y npm
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Fail "Falta Node.js (>= 20). Instálalo con: winget install --id OpenJS.NodeJS.LTS -e"
}
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Write-Fail "Falta npm. Reinstala Node.js LTS."
}

$nodeMajor = [int]((node -p "process.versions.node.split('.')[0]").Trim())
if ($nodeMajor -lt 20) {
  Write-Fail "Se requiere Node.js 20 o superior (detectado: $(node -v))."
}
Write-Ok "Node.js $(node -v) y npm $(npm -v) detectados."

# 2. Verificar FFmpeg y FFprobe
if ((Get-Command ffmpeg -ErrorAction SilentlyContinue) -and (Get-Command ffprobe -ErrorAction SilentlyContinue)) {
  $ffLine = (ffmpeg -version | Select-Object -First 1)
  Write-Ok "FFmpeg detectado: $ffLine"
} else {
  Write-Warn "FFmpeg/FFprobe no encontrado en PATH. Es obligatorio para exportar videos."
  Write-Host "  Instálalo con winget: winget install --id Gyan.FFmpeg -e" -ForegroundColor Gray
  Write-Host "  (Luego cierra y vuelve a abrir PowerShell para refrescar el PATH)" -ForegroundColor Gray
}

# 3. Verificar Rust/Cargo e instalar dependencias de Node.js
if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
  Write-Fail "Falta Rust/Cargo. Instálalo con: winget install --id Rustlang.Rustup -e"
}
Write-Ok "Rust $(rustc --version) detectado."

$RustExe = Join-Path $RootDir 'src-tauri\target\release\cortex.exe'
$ViteBin = Join-Path $RootDir 'node_modules\.bin\vite.cmd'

if ($Force -or -not (Test-Path $ViteBin)) {
  Write-Info "Instalando dependencias de Node.js..."
  if (Test-Path (Join-Path $RootDir 'package-lock.json')) {
    npm ci --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { npm install --no-audit --no-fund }
  } else {
    npm install --no-audit --no-fund
  }
  if ($LASTEXITCODE -ne 0) { Write-Fail "Falló la instalación de dependencias npm." }
} else {
  Write-Ok "Dependencias de Node.js ya instaladas (usa -Force para reinstalar)."
}

# 4. Compilar interfaz de producción y binario nativo Rust (Tauri)
Write-Info "Compilando interfaz de Cortex..."
npm run build
if ($LASTEXITCODE -ne 0) { Write-Fail "Falló la compilación de Vite (npm run build)." }
Write-Ok "Build de producción generado en dist\."

Write-Info "Compilando binario nativo Rust (Tauri con frontend incrustado)..."
cargo build --release --features custom-protocol --manifest-path (Join-Path $RootDir 'src-tauri\Cargo.toml')
if ($LASTEXITCODE -ne 0) { Write-Fail "Falló la compilación del binario Rust." }
if (-not (Test-Path $RustExe)) {
  Write-Fail "No se pudo compilar cortex.exe."
}
Write-Ok "Binario nativo Rust listo en $RustExe."

# 5. Subtítulos IA (opcional con -WithAI)
if ($WithAI) {
  $pyCmd = Get-Command python -ErrorAction SilentlyContinue
  if (-not $pyCmd) { $pyCmd = Get-Command py -ErrorAction SilentlyContinue }
  if (-not $pyCmd) {
    Write-Fail "Falta Python 3.10+. Instálalo con: winget install --id Python.Python.3.12 -e"
  }

  $VenvDir = Join-Path $RootDir 'python\venv'
  $VenvPython = Join-Path $VenvDir 'Scripts\python.exe'
  Write-Info "Configurando entorno virtual de Python y Faster-Whisper..."
  if (-not (Test-Path $VenvPython)) {
    & $pyCmd.Source -m venv $VenvDir
  }
  & $VenvPython -m pip install --upgrade pip
  & $VenvPython -m pip install -r (Join-Path $RootDir 'python\requirements.txt')
  if ($LASTEXITCODE -ne 0) { Write-Fail "Error instalando dependencias de Python." }
  if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
    Write-Info "GPU NVIDIA detectada: instalando librerías CUDA 12/cuDNN para subtítulos IA ultrarrápidos..."
    & $VenvPython -m pip install --upgrade nvidia-cublas-cu12 nvidia-cudnn-cu12
    if ($LASTEXITCODE -ne 0) { Write-Warn "No se pudieron instalar librerías CUDA pip; se usará CPU automáticamente." }
  }
  Write-Ok "Motor de subtítulos IA (Faster-Whisper) instalado."
}

# 6. Crear accesos directos de Windows (Menú Inicio + Escritorio) y comando CLI 'cortex'
$StartVbs = Join-Path $RootDir 'start.vbs'
$StartBat = Join-Path $RootDir 'start.bat'
$WScript = Join-Path $env:SystemRoot 'System32\wscript.exe'

$shell = New-Object -ComObject WScript.Shell
foreach ($shortcutPath in @($StartMenuShortcut, $DesktopShortcut)) {
  $sc = $shell.CreateShortcut($shortcutPath)
  $sc.TargetPath = $WScript
  $sc.Arguments = "//nologo `"$StartVbs`""
  $sc.WorkingDirectory = $RootDir
  $sc.Description = "Cortex - Editor de Video de Escritorio"
  $sc.IconLocation = (Join-Path $RootDir 'src-tauri\icons\icon.ico')
  $sc.Save()
}
Write-Ok "Acceso directo creado en Menú Inicio: $StartMenuShortcut"
Write-Ok "Acceso directo creado en Escritorio : $DesktopShortcut"

New-Item -ItemType Directory -Force -Path $CliBinDir | Out-Null
@"
@echo off
call "$StartBat" %*
"@ | Set-Content -Path $CliShim -Encoding ASCII

$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if (-not $userPath) { $userPath = '' }
if ($userPath -notlike "*$CliBinDir*") {
  $newPath = if ($userPath.Trim()) { "$userPath;$CliBinDir" } else { $CliBinDir }
  [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
  Write-Ok "Se añadió $CliBinDir al PATH de usuario (abre una nueva terminal para usar 'cortex')."
} else {
  Write-Ok "Comando CLI 'cortex' listo en $CliShim."
}

Write-Host ""
Write-Ok "¡Cortex quedó instalado en Windows! Ábrelo desde el Menú Inicio, el Escritorio o ejecutando: cortex"
