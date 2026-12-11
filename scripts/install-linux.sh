#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Instalador nativo de Cortex para Linux (Arch/Omarchy, Ubuntu/Debian, Fedora)
# Uso:
#   ./scripts/install-linux.sh              # Instala Cortex + lanzador de escritorio y CLI
#   ./scripts/install-linux.sh --with-ai    # Incluye entorno Python + Faster-Whisper
#   ./scripts/install-linux.sh --uninstall  # Desinstala lanzador, icono y comando CLI
# ==============================================================================

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_ID="cortex"
DESKTOP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
ICON_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/256x256/apps"
BIN_DIR="$HOME/.local/bin"

WITH_AI=0
UNINSTALL=0
FORCE_INSTALL=0

for arg in "$@"; do
  case "$arg" in
    --with-ai) WITH_AI=1 ;;
    --uninstall) UNINSTALL=1 ;;
    --force) FORCE_INSTALL=1 ;;
    -h|--help)
      echo "Uso: $0 [--with-ai] [--force] [--uninstall]"
      exit 0
      ;;
    *)
      echo "Opción desconocida: $arg" >&2
      exit 1
      ;;
  esac
done

info()  { printf "\033[1;36m[Cortex]\033[0m %s\n" "$1"; }
ok()    { printf "\033[1;32m[OK]\033[0m %s\n" "$1"; }
warn()  { printf "\033[1;33m[AVISO]\033[0m %s\n" "$1"; }
fail()  { printf "\033[1;31m[ERROR]\033[0m %s\n" "$1" >&2; exit 1; }

if [ "$UNINSTALL" -eq 1 ]; then
  info "Desinstalando accesos directos de Cortex..."
  rm -f "$DESKTOP_DIR/$APP_ID.desktop"
  rm -f "$ICON_DIR/$APP_ID.png"
  rm -f "$BIN_DIR/$APP_ID"
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$DESKTOP_DIR" >/dev/null 2>&1 || true
  ok "Cortex fue removido del menú de aplicaciones y de $BIN_DIR."
  exit 0
fi

cd "$DIR"

# 1. Verificar Node.js y npm
command -v node >/dev/null 2>&1 || fail "Falta Node.js (>= 20). Instálalo con tu gestor de paquetes (ej: sudo pacman -S nodejs npm | sudo apt install nodejs npm)."
command -v npm  >/dev/null 2>&1 || fail "Falta npm. Instálalo junto con Node.js."

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 20 ]; then
  fail "Se requiere Node.js 20 o superior (detectado: $(node -v))."
fi
ok "Node.js $(node -v) y npm $(npm -v) detectados."

# 2. Verificar FFmpeg y FFprobe
if command -v ffmpeg >/dev/null 2>&1 && command -v ffprobe >/dev/null 2>&1; then
  ok "FFmpeg detectado: $(ffmpeg -version | head -n 1)"
else
  warn "FFmpeg/FFprobe no encontrado en PATH. Es necesario para exportar videos y generar miniaturas."
  echo "  Arch / Omarchy : sudo pacman -S ffmpeg"
  echo "  Ubuntu / Debian: sudo apt update && sudo apt install -y ffmpeg"
  echo "  Fedora         : sudo dnf install -y ffmpeg"
fi

# 3. Verificar Rust / Cargo e instalar dependencias de Node.js
command -v cargo >/dev/null 2>&1 || fail "Falta Rust/Cargo. Instálalo con: curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh"
ok "Rust $(rustc --version 2>/dev/null || echo '') detectado."

if [ "$FORCE_INSTALL" -eq 1 ] || [ ! -d "$DIR/node_modules" ] || [ ! -x "$DIR/node_modules/.bin/vite" ]; then
  info "Instalando dependencias de Node.js..."
  if [ -f "$DIR/package-lock.json" ]; then
    npm ci --no-audit --no-fund || npm install --no-audit --no-fund
  else
    npm install --no-audit --no-fund
  fi
else
  ok "Dependencias de Node.js ya instaladas (usa --force para reinstalar)."
fi

# 4. Compilar interfaz de producción y binario nativo Rust (Tauri)
info "Compilando interfaz de Cortex..."
npm run build
ok "Build de producción generado en dist/."

RUST_BIN="$DIR/src-tauri/target/release/cortex"
info "Compilando binario nativo Rust (Tauri con frontend incrustado)..."
cargo build --release --features custom-protocol --manifest-path "$DIR/src-tauri/Cargo.toml"
[ -x "$RUST_BIN" ] || fail "No se pudo compilar el binario nativo de Cortex en Rust."
ok "Binario nativo Rust listo en $RUST_BIN."

# 5. Subtítulos IA (opcional con --with-ai)
if [ "$WITH_AI" -eq 1 ]; then
  command -v python3 >/dev/null 2>&1 || fail "Falta python3 para instalar subtítulos con IA."
  info "Configurando entorno virtual de Python y Faster-Whisper..."
  if [ ! -d "$DIR/python/venv" ]; then
    python3 -m venv "$DIR/python/venv"
  fi
  "$DIR/python/venv/bin/python" -m pip install --upgrade pip
  "$DIR/python/venv/bin/python" -m pip install -r "$DIR/python/requirements.txt"
  if command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi >/dev/null 2>&1; then
    info "GPU NVIDIA detectada: instalando librerías CUDA 12/cuDNN para subtítulos IA ultrarrápidos..."
    "$DIR/python/venv/bin/python" -m pip install --upgrade nvidia-cublas-cu12 nvidia-cudnn-cu12 || warn "No se pudieron instalar librerías CUDA pip; se usará CPU automáticamente."
  fi
  ok "Motor de subtítulos IA (Faster-Whisper) instalado."
fi

# 6. Permisos de ejecución e integración con el escritorio de Linux
chmod +x "$DIR/start.sh" "$DIR/scripts/install-linux.sh"

mkdir -p "$DESKTOP_DIR" "$ICON_DIR" "$BIN_DIR"

if [ -f "$DIR/assets/cortex-cyan.png" ]; then
  cp "$DIR/assets/cortex-cyan.png" "$ICON_DIR/$APP_ID.png"
fi

cat > "$DESKTOP_DIR/$APP_ID.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Cortex
GenericName=Editor de Video
Comment=Editor de video de escritorio multipista con subtítulos IA locales y exportación FFmpeg
Exec=$DIR/start.sh %U
Icon=$ICON_DIR/$APP_ID.png
Terminal=false
Categories=AudioVideo;Video;AudioVideoEditing;
StartupNotify=true
StartupWMClass=cortex
EOF
chmod 644 "$DESKTOP_DIR/$APP_ID.desktop"

cat > "$BIN_DIR/$APP_ID" <<EOF
#!/usr/bin/env bash
exec "$DIR/start.sh" "\$@"
EOF
chmod +x "$BIN_DIR/$APP_ID"

command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$DESKTOP_DIR" >/dev/null 2>&1 || true
command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -f -t "${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor" >/dev/null 2>&1 || true

ok "Acceso directo instalado en: $DESKTOP_DIR/$APP_ID.desktop"
ok "Comando CLI instalado en   : $BIN_DIR/$APP_ID"

if [[ ":$PATH:" != *":$BIN_DIR:"* ]]; then
  warn "Añade $BIN_DIR a tu PATH para usar el comando 'cortex' desde cualquier terminal:"
  echo "  export PATH=\"\$HOME/.local/bin:\$PATH\""
fi

echo ""
ok "¡Cortex quedó listo e instalado! Ábrelo desde tu menú de aplicaciones o ejecutando: cortex"
