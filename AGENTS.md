# AGENTS.md — Guía para Agentes IA (Claude Code, Antigravity / AGY, Codex)

Este archivo resume la arquitectura, invariantes críticas y comandos de verificación de **Cortex** para editar el código de forma rápida y segura.

## Arquitectura
- **Frontend**: React 18 + Vite 8 + Tailwind CSS (`src/`).
- **Shell Nativo**: **Tauri v2 (Rust)** en `src-tauri/` (WebKitGTK en Linux, WebView2 en Windows, WebKit en macOS). No existe Electron.
- **Motor de Video**:
  - Vista previa GPU zero-copy: `src/components/CanvasPlayer.jsx` (videos e imágenes en capa DOM GPU con `z-index` por pista + canvas auxiliar para transiciones de 0.8s + canvas superior para textos/subtítulos).
  - Streaming local: `src-tauri/src/media_server.rs` (servidor HTTP `127.0.0.1` con token de sesión y HTTP Range 206 en chunks de 256 KB + endpoint `POST /api/notify` para recarga en vivo desde MCP).
  - Exportación nativa: `src-tauri/src/ffmpeg_export.rs` (FFmpeg con NVIDIA NVENC / VideoToolbox / QSV / AMF / libx264, ruta rápida de video base directo, `-ss` antes de `-i` y composición de pistas de abajo hacia arriba).
- **Subtítulos IA**: `python/transcribe.py` (`faster-whisper` + `BatchedInferencePipeline` + Silero VAD + precarga automática `RTLD_GLOBAL` de `nvidia-cublas-cu12` y `nvidia-cudnn-cu12` para GPU CUDA).
- **Almacenamiento persistente**: `src-tauri/src/storage.rs` guarda de forma atómica (`0600`) en `~/.config/cortex/`:
  - `settings.json` (carpeta fija de importación, última carpeta import/export, carpeta Kit)
  - `library.json` (`★ Mi Kit` permanente compartido entre proyectos)
  - `projects/<id>.json` (proyectos sincronizados en disco para acceso MCP)
  - `bridge.json` (puerto + token temporal para recarga en vivo)
- **Servidor MCP**: `mcp/cortex-mcp.mjs` (JSON-RPC 2.0 sobre stdio, sin dependencias npm extra, compatible con Claude Code, AGY y Codex).

## Invariantes Críticas (NO ROMPER)
1. **Compilación Release obligatoria con `custom-protocol`**:
   ```bash
   npm run build && cargo build --release --offline --features custom-protocol --manifest-path src-tauri/Cargo.toml
   ```
   Sin `--features custom-protocol`, el binario intenta conectarse a `localhost:5173` en lugar de cargar `dist/` incrustado.
2. **Paridad exacta JS ↔ Rust en efectos y animaciones**:
   - Si agregas o ajustas un filtro o transición en `shared/effects.mjs`, actualiza **siempre** su equivalente exacto en `src-tauri/src/effects.rs` (y su renderizado en `src/utils/transitions.js`).
   - Si agregas una animación en `src/utils/animations.js`, actualiza `safe_anim` / `safe_anim_loop`, `build_visual_overlay_config` y `build_ass_content` en `src-tauri/src/ffmpeg_export.rs`.
3. **Reglas estrictas de pistas (`src/utils/tracks.js`)**:
   - Cada pista solo admite una categoría: `visual` (video/imagen), `audio`, `text` o `filter`. Pistas vacías aceptan cualquier tipo.
   - Orden de capas **arriba → abajo**: `Pista 1` (`index 0`) está delante; una pista de filtro en `F` **solo** afecta pistas visuales con `trackIndex > F`.
4. **Seguridad**:
   - Nunca usar shell strings (`exec`, `sh -c`) con rutas de usuario; usar `hidden_command` (Rust) o `execFileSync`/`spawnSync` con arrays de argumentos.
   - Validar todo ID con `is_safe_id` (`[a-zA-Z0-9_-]{1,80}`) y toda ruta multimedia con `resolve_allowed_media_file`.
   - Mantener la CSP única y estricta en `src-tauri/tauri.conf.json`.
5. **Verificación obligatoria antes de commit**:
   ```bash
   npm run check
   ```
   Debe aprobar **11/11** checks (ESLint 0 errores, `cargo test --offline`, sintaxis Python, renderizado SSR de UI, CSP y build `dist/`).
