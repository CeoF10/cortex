# Cortex

Editor de video de escritorio multiplataforma (**Linux** y **Windows**) con línea de tiempo multipista, 20 filtros de color, 20 transiciones, subtítulos automáticos locales con IA (Faster-Whisper) y exportación nativa con FFmpeg (aceleración NVIDIA NVENC o CPU `libx264`).

![Referencia visual del editor de Cortex](assets/editor-reference.png)

---

## Instalación rápida desde GitHub (Linux)

### 1. Instalar requisitos previos (Node.js 20+, Git y FFmpeg)

Elige el comando según tu distribución:

**Arch Linux / Omarchy / Manjaro**
```bash
sudo pacman -S --needed git nodejs npm ffmpeg python
```

**Ubuntu / Debian / Pop!_OS / Mint**
```bash
sudo apt update && sudo apt install -y git nodejs npm ffmpeg python3 python3-venv
```

**Fedora**
```bash
sudo dnf install -y git nodejs npm ffmpeg python3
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
# Modo desarrollo (Vite HMR + Electron)
npm run dev

# Compilar interfaz de producción
npm run build

# Abrir la app compilada
npm start

# Verificar seguridad, portabilidad (Windows/Linux) e integridad del build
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

- **Aislamiento de Electron**: `webSecurity: true`, `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webviewTag: false`, permisos web bloqueados por defecto y validación estricta de origen en todos los canales IPC.
- **Protocolo `media://` seguro**: streaming local por rangos de bytes compatible con Windows y Linux, validado con lista blanca de extensiones multimedia, resolución `realpath` y protección contra lectura de rutas del sistema.
- **Exportación y transcripción endurecidas**: sin invocaciones de shell (`execFile`/`spawn`), sanitización estricta de filtros FFmpeg y archivos `.ass`, y archivos temporales seguros vía `tempfile.mkstemp` / `crypto.randomBytes`.
- **CSP estricta**: generada automáticamente en producción sin scripts remotos ni `eval`.

---

## Estructura del código

| Ruta | Contenido |
|---|---|
| `src/` | Interfaz React, reproductor Canvas, línea de tiempo y paneles |
| `electron/` | Proceso principal, puente IPC (`preload.cjs`) y exportador nativo FFmpeg |
| `python/` | Transcripción local (`transcribe.py`) y dependencias de Faster-Whisper |
| `shared/effects.mjs` | Definiciones compartidas de filtros y transiciones (Canvas + FFmpeg) |
| `scripts/` | Instaladores nativos (`install-linux.sh`, `install-windows.ps1`) y verificación (`verify.mjs`) |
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
