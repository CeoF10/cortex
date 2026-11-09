# Cortex

Editor de video de escritorio para Linux con línea de tiempo multipista, subtítulos automáticos locales y exportación horizontal, vertical o cuadrada. Usa Electron, React y FFmpeg.

![Referencia visual del editor de Cortex](assets/editor-reference.png)

## Inicio rápido en Linux

Instala Node.js 22.12 o posterior dentro de la serie 22, npm y FFmpeg disponible en el `PATH`. Para subtitular, instala también Python 3.10 o superior con soporte para entornos virtuales.

```bash
git clone https://github.com/CeoF10/cortex.git
cd cortex
npm install
npm run dev
```

Para habilitar la transcripción local, ejecuta desde la raíz del proyecto:

```bash
python3 -m venv python/venv
python/venv/bin/python -m pip install -r python/requirements.txt
```

## Primera edición

1. Crea un proyecto y elige un formato. Usa 9:16 para un Short o Reel.
2. Importa un video con voz y arrástralo a la línea de tiempo. Usa `Ctrl+B` para cortar en la posición del cabezal.
3. Genera subtítulos, revisa la transcripción y elige un estilo. El resaltado sigue las marcas de tiempo por palabra.
4. Exporta y reproduce el archivo para comprobar el encuadre, el audio y los subtítulos.

FFmpeg realiza la exportación. Cortex puede usar NVIDIA NVENC cuando está disponible y recurrir a `libx264` para codificar en CPU.

## Funciones

- Edición multipista con recorte, ajuste magnético, zoom y mezcla de audio.
- Subtítulos locales con Faster-Whisper, estilos editables y resaltado por palabra.
- Capas de imagen, filtros de color, transiciones y animaciones.
- Exportación en 16:9, 9:16 y 1:1.

## Compilar y abrir

```bash
npm run build
npm start
```

También puedes abrir la aplicación con `./start.sh`.

## Código

| Ruta | Contenido |
|---|---|
| `src/` | Interfaz React, reproductor y línea de tiempo |
| `electron/` | Proceso principal, puente IPC y exportación con FFmpeg |
| `python/` | Transcripción local y dependencias de Faster-Whisper |
| `shared/effects.mjs` | Definiciones compartidas de efectos |

## Atajos de Teclado Útiles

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

Este proyecto está bajo la Licencia MIT. Consulta el archivo [LICENSE](LICENSE) para más detalles.
