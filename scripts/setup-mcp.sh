#!/usr/bin/env bash
set -euo pipefail

# Configura el servidor MCP de Cortex para Claude Code, Antigravity (AGY) y Codex.
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MCP_SCRIPT="$DIR/mcp/cortex-mcp.mjs"
NODE_BIN="$(command -v node)"

chmod +x "$MCP_SCRIPT"

echo "================================================================"
echo "  Cortex MCP Server — Configuración para Claude / AGY / Codex"
echo "================================================================"
echo "Comando: $NODE_BIN $MCP_SCRIPT"
echo ""

if command -v claude >/dev/null 2>&1; then
  echo "[1] Registrando en Claude Code..."
  claude mcp remove cortex >/dev/null 2>&1 || true
  claude mcp add cortex -- "$NODE_BIN" "$MCP_SCRIPT" && echo "  [OK] Claude Code configurado." || echo "  [AVISO] No se pudo registrar automáticamente en Claude Code."
else
  echo "[1] Claude Code: ejecuta cuando lo instales:"
  echo "    claude mcp add cortex -- $NODE_BIN $MCP_SCRIPT"
fi

echo ""
echo "[2] Antigravity (AGY) / Codex — agrega esta entrada en tu mcp_config.json:"
cat <<EOF
{
  "mcpServers": {
    "cortex": {
      "command": "$NODE_BIN",
      "args": ["$MCP_SCRIPT"]
    }
  }
}
EOF
echo ""
echo "[OK] Cuando Cortex esté abierto, cualquier edición hecha por un agente"
echo "     se sincroniza en vivo a través de ~/.config/cortex/bridge.json."
