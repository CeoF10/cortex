# CLAUDE.md

Lee y sigue [AGENTS.md](./AGENTS.md) como referencia principal de arquitectura, reglas de seguridad y flujo de compilación de Cortex.

## Comandos rápidos
- Verificar todo (ESLint + Rust tests + Python + UI SSR): `npm run check`
- Compilar frontend + binario nativo local: `npm run build && cargo build --release --offline --features custom-protocol --manifest-path src-tauri/Cargo.toml`
- Configurar servidor MCP de edición de video: `bash scripts/setup-mcp.sh`
