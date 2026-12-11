#!/usr/bin/env bash
# Lanzador nativo de Cortex (Tauri + Rust) para Linux / macOS
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

BIN_RELEASE="$DIR/src-tauri/target/release/cortex"
BIN_DEBUG="$DIR/src-tauri/target/debug/cortex"

notify() {
  if command -v notify-send >/dev/null 2>&1; then
    notify-send "Cortex" "$1" || true
  fi
}

# Evitar pantalla negra de WebKitGTK en Wayland con GPU NVIDIA/híbrida
if [ -n "${WAYLAND_DISPLAY:-}" ] && [ -z "${WEBKIT_DISABLE_DMABUF_RENDERER:-}" ]; then
  export WEBKIT_DISABLE_DMABUF_RENDERER=1
fi

# Compilar interfaz si falta dist/
if [ ! -f "$DIR/dist/index.html" ]; then
  notify "Compilando interfaz de Cortex…"
  npm run build >/dev/null 2>&1
fi

# Compilar binario nativo Rust si no existe (con custom-protocol para incrustar dist/)
if [ ! -x "$BIN_RELEASE" ]; then
  if command -v cargo >/dev/null 2>&1; then
    notify "Compilando motor nativo Rust (primera vez)…"
    cargo build --release --features custom-protocol --manifest-path "$DIR/src-tauri/Cargo.toml"
  else
    notify "Falta Rust/Cargo. Ejecuta './scripts/install-linux.sh' en $DIR"
    echo "Error: falta Rust/Cargo. Instala rustup y ejecuta 'npm run build:desktop'." >&2
    exit 1
  fi
fi

exec "$BIN_RELEASE" "$@"
