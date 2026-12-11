<div align="center">

<img src="assets/cortex-cyan.png" alt="Cortex Logo" width="88" />

# Cortex

**Editor de video multipista de escritorio, 100 % local y open-source — alternativa rápida estilo CapCut para Linux y Windows.**

Construido en **Rust (Tauri v2)** y **React**, con vista previa GPU *zero-copy*, capas de filtro independientes, subtítulos automáticos offline con **Faster-Whisper (CUDA)**, exportación nativa con **FFmpeg / NVIDIA NVENC** e integración **MCP** para editar proyectos en vivo desde **Claude Code, Antigravity y Codex**.

<p>
  <img src="https://img.shields.io/badge/Tauri_v2-Rust-0f172a?style=flat-square&logo=rust&logoColor=22d3ee" alt="Tauri v2 Rust" />
  <img src="https://img.shields.io/badge/Plataformas-Linux_%7C_Windows-0f172a?style=flat-square&logo=linux&logoColor=e2e8f0" alt="Linux y Windows" />
  <img src="https://img.shields.io/badge/Exportación-FFmpeg_%7C_NVENC-0f172a?style=flat-square&logo=ffmpeg&logoColor=22d3ee" alt="FFmpeg y NVIDIA NVENC" />
  <img src="https://img.shields.io/badge/Subtítulos_IA-Whisper_CUDA-0f172a?style=flat-square&logo=nvidia&logoColor=76b900" alt="Faster-Whisper CUDA" />
  <img src="https://img.shields.io/badge/MCP_Server-Claude_%7C_AGY_%7C_Codex-0891b2?style=flat-square" alt="MCP Ready" />
  <img src="https://img.shields.io/badge/Licencia-MIT-0891b2?style=flat-square" alt="Licencia MIT" />
</p>

[Funcionalidades](#funcionalidades-principales) · [Capturas](#vistas-del-editor) · [Edición con IA (MCP)](#edición-con-ia-servidor-mcp) · [Instalación](#instalación-rápida) · [Atajos](#atajos-de-teclado) · [Arquitectura](#arquitectura-y-seguridad)

<br />

<img src="docs/screenshots/editor-main.png" alt="Interfaz principal del editor de video Cortex" width="100%" />

</div>

---

## ¿Por qué Cortex?

Cortex combina la agilidad de edición moderna estilo **CapCut** con el rendimiento y la privacidad de una aplicación nativa de escritorio: **sin suscripciones, sin marcas de agua, sin límites de exportación y sin subir tus archivos a la nube**.

| Capacidad | En Cortex |
| :--- | :--- |
| **Motor nativo ligero** | Binario Rust + Tauri v2 (~5 MB, sin Electron) con servidor local HTTP Range 206 (`256 KB`). |
| **Vista previa fluida** | Reproductor GPU *zero-copy* con composición de capas en tiempo real y waveforms cacheados. |
| **Flujo estilo CapCut** | Pistas tipadas (`Visual`, `Audio`, `Texto`, `Filtro`), pegado magnético, `★ Mi Kit` reutilizable y formatos `16:9`, `9:16` y `1:1`. |
| **Efectos con paridad exacta** | **34 filtros**, **32 transiciones** (`xfade`) y **29 animaciones** sincronizadas entre vista previa y FFmpeg. |
| **Subtítulos IA offline** | **Faster-Whisper** en GPU NVIDIA CUDA (`float16` + Silero VAD) con 14 temas virales karaoke palabra por palabra. |
| **Exportación acelerada** | Detección automática de **NVIDIA NVENC**, VideoToolbox, QSV, AMF o `libx264` en CPU con `faststart`. |
| **Control por agentes IA** | Servidor **MCP** oficial (14 herramientas) para automatizar cortes, silencios y subtítulos desde Claude Code, AGY o Codex. |

---

## Funcionalidades principales

- **Línea de tiempo multipista estricta**: pistas dedicadas por categoría (`Visual`, `Audio`, `Texto` y `Filtro`) para mantener proyectos complejos ordenados, con corte en el cabezal (`Ctrl+B`), *Dividir Todo*, cierre de huecos, duplicado, pegado magnético y zoom anclado al cabezal.
- **Capas de filtro independientes (34 presets + ajustes finos)**: aplica filtros como clips en pistas propias con jerarquía real de arriba hacia abajo — una capa de filtro afecta exclusivamente a las pistas visuales debajo de ella, igual que las capas de ajuste en CapCut o Premiere.
- **32 transiciones reales y 29 animaciones**: transiciones `xfade` nativas (Fundido, Desenfoque, Zoom, Barridos, Cubo, Giro, Escala) con duración ajustable y borrado en 1 clic; más **21 animaciones de Entrada/Salida** y **8 de Movimiento Continuo** (Ken Burns Acercar/Alejar, Paneo, Flotación, Pulso, Balanceo y Cámara en Mano).
- **Subtítulos automáticos con IA local**: transcripción 100 % offline con `faster-whisper` (`BatchedInferencePipeline` + Silero VAD en CUDA con respaldo automático a CPU), **14 estilos virales karaoke**, **6 modos de fondo**, **14 presets de texto** y colocación automática en una pista dedicada.
- **`★ Mi Kit` y carpeta fija de trabajo**: guarda tus intros, fondos, logos, efectos de sonido y música en una biblioteca permanente disponible en todos tus proyectos, y fija tu carpeta predeterminada de importación y exportación para evitar navegar desde cero cada vez.
- **Exportación nativa de alto rendimiento**: ruta rápida de video base directo, búsqueda rápida por fotograma clave (`-ss` en entrada), fusión de filtros y codificación por hardware (**NVENC** / QSV / AMF / VideoToolbox / `libx264`) en `720p`, `1080p` y `4K`.

---

## Vistas del editor

<table>
  <tr>
    <td width="50%">
      <strong>Capas de filtro independientes (34 filtros)</strong><br />
      <sub>Jerarquía arriba → abajo con intensidad ajustable y paridad exacta en FFmpeg.</sub><br /><br />
      <img src="docs/screenshots/filters-layers.png" alt="Capas de filtro en Cortex" width="100%" />
    </td>
    <td width="50%">
      <strong>32 transiciones y 29 animaciones en 1 clic</strong><br />
      <sub>Transiciones <code>xfade</code> editables/borrables + animaciones de Entrada, Salida y Movimiento Continuo.</sub><br /><br />
      <img src="docs/screenshots/animations-transitions.png" alt="Transiciones y animaciones en Cortex" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>Subtítulos automáticos IA y estilos karaoke</strong><br />
      <sub>Faster-Whisper offline en GPU CUDA con 14 temas virales y 6 fondos listos para Reels/Shorts/YouTube.</sub><br /><br />
      <img src="docs/screenshots/subtitles-ai.png" alt="Subtítulos IA y estilos karaoke en Cortex" width="100%" />
    </td>
    <td width="50%">
      <strong>★ Mi Kit permanente y carpeta fija</strong><br />
      <sub>Biblioteca global de intros, fondos, logos y SFX compartida entre todos tus proyectos.</sub><br /><br />
      <img src="docs/screenshots/mi-kit.png" alt="Mi Kit permanente en Cortex" width="100%" />
    </td>
  </tr>
</table>

<details open>
  <summary><strong>Panel de Inicio y gestión de proyectos (16:9 · 9:16 · 1:1)</strong></summary>
  <br />
  <img src="docs/screenshots/home.png" alt="Pantalla de inicio de Cortex con formatos 16:9, 9:16 y Subtítulos IA" width="100%" />
</details>

---

## Edición con IA (Servidor MCP)

Cortex incluye un servidor **Model Context Protocol (MCP)** nativo sin dependencias externas (`mcp/cortex-mcp.mjs`) con **14 herramientas** y recarga en vivo vía `bridge.json`. Permite pedirle a **Claude Code**, **Antigravity (AGY)** o **Codex** que edite tu proyecto abierto en tiempo real:

- Importar clips desde tu carpeta de medios o desde **`★ Mi Kit`** y ensamblar la línea de tiempo.
- Detectar y recortar silencios automáticamente con FFmpeg (`silencedetect`).
- Aplicar capas de filtro, transiciones, animaciones Ken Burns y presets de texto en lote.
- Generar subtítulos con Faster-Whisper y aplicar un tema karaoke en segundos.

```bash
bash scripts/setup-mcp.sh
```

> El script registra Cortex automáticamente en Claude Code y muestra el bloque JSON listo para Antigravity (AGY) y Codex.

---

## Instalación rápida

### Linux

```bash
git clone https://github.com/CeoF10/cortex.git && cd cortex && ./scripts/install-linux.sh --with-ai
```

> Omite `--with-ai` si no necesitas transcripción local con Whisper. Una vez instalado, abre **Cortex** desde el lanzador de aplicaciones o ejecutando `cortex`.

<details>
  <summary>Requisitos previos por distribución y desinstalación (Linux)</summary>

- **Arch Linux / Omarchy / Manjaro**:
  ```bash
  sudo pacman -S --needed git nodejs npm rust webkit2gtk-4.1 gtk3 ffmpeg python
  ```
- **Ubuntu / Debian / Pop!_OS / Mint**:
  ```bash
  sudo apt update && sudo apt install -y git nodejs npm build-essential libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev ffmpeg python3 python3-venv
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
  ```
- **Fedora**:
  ```bash
  sudo dnf install -y git nodejs npm webkit2gtk4.1-devel gtk3-devel librsvg2-devel ffmpeg python3
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
  ```
- **Desinstalar accesos directos**:
  ```bash
  ./scripts/install-linux.sh --uninstall
  ```

</details>

### Windows 10 / 11

Abre **PowerShell** y ejecuta:

```powershell
git clone https://github.com/CeoF10/cortex.git; Set-Location cortex; powershell -ExecutionPolicy Bypass -File .\scripts\install-windows.ps1 -WithAI
```

> Omite `-WithAI` si no necesitas subtítulos IA locales. Crea acceso directo en Escritorio, Menú Inicio y comando global `cortex`.

<details>
  <summary>Requisitos previos con winget y desinstalación (Windows)</summary>

Instala dependencias base (cierra y reabre PowerShell al terminar para actualizar `PATH`):

```powershell
winget install -e --id Git.Git --accept-source-agreements --accept-package-agreements
winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
winget install -e --id Rustlang.Rustup --accept-source-agreements --accept-package-agreements
winget install -e --id Gyan.FFmpeg --accept-source-agreements --accept-package-agreements
winget install -e --id Python.Python.3.12 --accept-source-agreements --accept-package-agreements # Opcional para IA
```

Desinstalar accesos directos:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-windows.ps1 -Uninstall
```

</details>

---

## Atajos de teclado

| Atajo | Acción |
| :--- | :--- |
| `Espacio` | Reproducir / Pausar |
| `Ctrl + B` | Dividir clip en el cabezal (Split) |
| `Supr` / `Delete` | Eliminar clip o transición seleccionada |
| `Ctrl + Z` / `Ctrl + Y` | Deshacer / Rehacer |
| `Shift + Arrastre` / `Clic Rueda` | Desplazamiento horizontal en la línea de tiempo |
| `F12` / `Ctrl + Shift + I` | Abrir herramientas de desarrollador (DevTools) |

---

## Arquitectura y seguridad

- **Frontend (`src/`)**: React 18 + Vite 8 + Tailwind CSS, reproductor GPU *zero-copy* (`CanvasPlayer.jsx`) y paridad de efectos en `shared/effects.mjs`.
- **Backend nativo (`src-tauri/`)**: Tauri v2 en Rust con CSP estricta sin `eval`, permisos mínimos (`capabilities/default.json`), servidor local `127.0.0.1` con token por sesión y bloqueo de rutas sensibles del sistema operativo.
- **Exportación y transcripción seguras**: sin invocaciones de shell (`exec`/`sh -c`), sanitización estricta de filtros FFmpeg y archivos `.ass` con permisos `0600`, almacenamiento atómico en `~/.config/cortex/` y archivos temporales seguros en `python/transcribe.py`.

<details>
  <summary>Comandos de desarrollo y verificación</summary>

```bash
npm run dev            # Desarrollo (Vite HMR + Tauri/Rust)
npm run build          # Compilar frontend en dist/
npm run build:desktop  # Compilar instalador nativo Tauri
npm run check          # Suite completa (11/11): ESLint, cargo test, Python, SSR UI, CSP y dist/
```

Compilación release del binario nativo con `dist/` incrustado:

```bash
npm run build && cargo build --release --offline --features custom-protocol --manifest-path src-tauri/Cargo.toml
```

</details>

---

## Licencia

Distribuido bajo la **Licencia MIT**. Consulta [LICENSE](LICENSE) para más información.
