# Cortex

Editor de video de escritorio multiplataforma (**Linux** y **Windows**) construido con **Tauri v2 (Rust) + React**, línea de tiempo multipista, 20 filtros de color, 20 transiciones, subtítulos automáticos locales con IA (Faster-Whisper) y exportación nativa con FFmpeg (aceleración NVIDIA NVENC o CPU `libx264`).

![Referencia visual del editor de Cortex](assets/editor-reference.png)

---

## Instalación rápida desde GitHub (Linux)

### 1. Instalar requisitos previos (Rust, Node.js 20+, WebKitGTK, Git y FFmpeg)

Elige el comando según tu distribución:

**Arch Linux / Omarchy / Manjaro**
```bash
sudo pacman -S --needed git nodejs npm rust webkit2gtk-4.1 gtk3 ffmpeg python
```

**Ubuntu / Debian / Pop!_OS / Mint**
```bash
sudo apt update && sudo apt install -y git nodejs npm build-essential libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev ffmpeg python3 python3-venv
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

**Fedora**
```bash
sudo dnf install -y git nodejs npm webkit2gtk4.1-devel gtk3-devel librsvg2-devel ffmpeg python3
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

### 2. Clonar e instalar Cortex (con acceso directo y comando `cortex`)

```bash
git clone https://github.com/CeoF10/cortex.git && cd cortex && chmod +x scripts/install-linux.sh start.sh && ./scripts/install-linux.sh
```

**Con subtítulos automáticos con IA (Faster-Whisper) incluidos:**
```bash
git clone https://github.com/CeoF10/cortex.git && cd cortex && chmod +x scripts/install-linux.sh start.sh && ./scripts/install-linux.sh --with-ai
```

### 3. Abrir Cortex en Linux
- Desde tu lanzador de aplicaciones buscando **Cortex**
- Desde cualquier terminal:
```bash
cortex
```
- O directamente desde la carpeta del proyecto:
```bash
./start.sh
```

**Desinstalar accesos directos en Linux:**
```bash
./scripts/install-linux.sh --uninstall
```

---

## Instalación rápida desde GitHub (Windows 10 / 11)

Abre **PowerShell** y ejecuta los siguientes bloques.

### 1. Instalar requisitos previos con `winget`

```powershell
winget install --id Git.Git -e --accept-source-agreements --accept-package-agreements
winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
winget install --id Rustlang.Rustup -e --accept-source-agreements --accept-package-agreements
winget install --id Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements
```

*(Opcional, solo si quieres subtítulos con IA local):*
```powershell
winget install --id Python.Python.3.12 -e --accept-source-agreements --accept-package-agreements
```

> **Importante:** Después de instalar los requisitos por primera vez, cierra y vuelve a abrir PowerShell para que se actualice el `PATH`.

### 2. Clonar e instalar Cortex (Menú Inicio, Escritorio y comando `cortex`)

```powershell
git clone https://github.com/CeoF10/cortex.git; Set-Location cortex; powershell -ExecutionPolicy Bypass -File .\scripts\install-windows.ps1
```

**Con subtítulos automáticos con IA (Faster-Whisper) incluidos:**
```powershell
git clone https://github.com/CeoF10/cortex.git; Set-Location cortex; powershell -ExecutionPolicy Bypass -File .\scripts\install-windows.ps1 -WithAI
```

### 3. Abrir Cortex en Windows
- Haz doble clic en **Cortex** en el Escritorio o búscalo en el **Menú Inicio** (inicia sin ventana negra de consola).
- O desde cualquier terminal nueva (PowerShell / CMD):
```powershell
cortex
```
- O directamente desde la carpeta del proyecto:
```powershell
.\start.bat
```

**Desinstalar accesos directos en Windows:**
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-windows.ps1 -Uninstall
```

---

## Comandos útiles de desarrollo y verificación

```bash
# Modo desarrollo (Vite HMR + Tauri/Rust)
npm run dev

# Compilar interfaz de producción
npm run build

# Compilar instalador nativo de escritorio (Tauri)
npm run build:desktop

# Abrir el binario nativo compilado en Rust
npm start

# Linter estático (ESLint + React Hooks)
npm run lint

# Suite completa: ESLint + cargo test + seguridad Tauri + renderizado UI
npm run check
```

---

## Primera edición

1. Crea un proyecto y elige un formato (`16:9` horizontal, `9:16` vertical para Reels/Shorts/TikTok o `1:1` cuadrado).
2. Importa videos, fotos o audios (con el botón **Importar** o arrastrando archivos a la ventana) y añádelos a la línea de tiempo. Usa `Ctrl+B` para cortar en el cabezal.
3. Aplica filtros, transiciones, animaciones o genera subtítulos locales con IA y elige un estilo con resaltado por palabra.
4. Exporta a MP4 y abre la carpeta de destino directamente al terminar.

FFmpeg realiza la exportación. Cortex detecta automáticamente NVIDIA NVENC cuando está disponible y usa `libx264` en CPU como respaldo.

---

## Funciones principales

- **Edición multipista**: recorte, división, ajuste magnético, zoom, formas de onda reales y mezcla de audio.
- **Subtítulos IA locales**: transcripción offline con Faster-Whisper, estilos editables y resaltado karaoke palabra por palabra.
- **Efectos unificados**: 20 filtros de color y 20 transiciones compartidos entre la vista previa Canvas y FFmpeg (`shared/effects.mjs`).
- **Formatos nativos**: exportación en `16:9`, `9:16` y `1:1` con `faststart` para reproducción inmediata.

---

## Arquitectura y seguridad

- **Motor nativo en Rust (Tauri v2)**: binario ligero (~5 MB) con permisos mínimos en `src-tauri/capabilities/default.json` y CSP estricta aplicada desde `src-tauri/tauri.conf.json` sin `eval` ni scripts remotos.
- **Servidor local de streaming en Rust**: transmisión por rangos de bytes (`HTTP 206 Partial Content`) en bloques de 64 KB en `127.0.0.1` con token por sesión, lista blanca de extensiones, `canonicalize` y bloqueo de rutas sensibles del SO.
- **Exportación y transcripción endurecidas**: sin invocaciones de shell, sanitización estricta de filtros FFmpeg y archivos `.ass` (con permisos `0600`), fallback automático CUDA → CPU en Faster-Whisper y archivos temporales seguros.
- **Calidad automatizada**: `npm run check` ejecuta ESLint, pruebas unitarias en Rust (`cargo test`), comprobación de Python y pruebas de renderizado de todos los componentes React.

---

## Estructura del código

| Ruta | Contenido |
|---|---|
| `src/` | Interfaz React, reproductor Canvas, línea de tiempo, paneles y puente Tauri (`src/api/`) |
| `src-tauri/` | Backend nativo en Rust: streaming local, FFmpeg/GPU export, efectos, ffprobe y seguridad |
| `python/` | Transcripción local (`transcribe.py`) y dependencias de Faster-Whisper |
| `shared/effects.mjs` | Definiciones de filtros y transiciones para la vista previa Canvas (paridad con `src-tauri/src/effects.rs`) |
| `scripts/` | Instaladores nativos (`install-linux.sh`, `install-windows.ps1`) y suite de verificación (`verify.mjs`) |
| `start.sh` / `start.bat` / `start.vbs` | Lanzadores nativos para Linux y Windows |

---

## Atajos de teclado útiles

| Atajo | Acción |
| :--- | :--- |
| `Espacio` | Reproducir / Pausar |
| `Ctrl + B` | Cortar clip en el cabezal (Split) |
| `Supr` / `Delete` | Eliminar clip seleccionado |
| `Ctrl + Z` / `Ctrl + Y` | Deshacer / Rehacer |
| `F12` o `Ctrl + Shift + I` | Abrir herramientas de desarrollador (DevTools) |
| `Shift + Arrastre` o `Clic Rueda` | Paneo horizontal en la línea de tiempo |

---

## Licencia

Este proyecto está bajo la Licencia MIT. Consulta [LICENSE](LICENSE) para más detalles.
