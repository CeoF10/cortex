#!/usr/bin/env bash
# Lanzador nativo de Cortex para Linux / macOS
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

ELECTRON="$DIR/node_modules/electron/dist/electron"

notify() {
  if command -v notify-send >/dev/null 2>&1; then
    notify-send "Cortex" "$1" || true
  fi
}

# Reparar dependencias o binario de Electron si faltan
if [ ! -x "$ELECTRON" ]; then
  notify "Preparando dependencias, espera un momento…"
  [ -d "$DIR/node_modules/electron" ] || npm install --no-audit --no-fund >/dev/null 2>&1
  node "$DIR/node_modules/electron/install.js" >/dev/null 2>&1 || true
fi

# Compilar la interfaz si no existe dist/
if [ ! -f "$DIR/dist/index.html" ] && [ -x "$DIR/node_modules/.bin/vite" ]; then
  "$DIR/node_modules/.bin/vite" build >/dev/null 2>&1
fi

if [ ! -x "$ELECTRON" ]; then
  notify "No se pudo iniciar: falta Electron. Ejecuta './scripts/install-linux.sh' en $DIR"
  echo "Error: falta Electron. Ejecuta './scripts/install-linux.sh' en $DIR" >&2
  exit 1
fi

exec "$ELECTRON" "$DIR" "$@"
