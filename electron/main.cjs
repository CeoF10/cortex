const { app, BrowserWindow, ipcMain, dialog, protocol, shell, session } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Readable } = require('stream');
const { spawn, execFile } = require('child_process');
const { pathToFileURL } = require('url');
const { exportProjectNatively, detectGpuEncoder, ALLOWED_MEDIA_EXTS } = require('./ffmpeg_export.cjs');

// Migrar datos (proyectos guardados en localStorage) de la carpeta del nombre anterior
(function migrateLegacyUserData() {
  try {
    const newDir = app.getPath('userData');
    const legacyDir = path.join(app.getPath('appData'), 'capcut-desktop');
    if (!fs.existsSync(newDir) && fs.existsSync(legacyDir)) {
      fs.cpSync(legacyDir, newDir, { recursive: true });
    }
  } catch (e) {
    console.error('No se pudieron migrar los datos anteriores:', e);
  }
})();

// Permitir reproducción inmediata de audio sin bloqueo por falta de interacción inicial
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let mainWindow = null;
let currentExportSession = null;

const VIDEO_EXTS = ['mp4', 'mov', 'webm', 'mkv', 'avi'];
const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'gif'];
const AUDIO_EXTS = ['mp3', 'wav', 'aac', 'm4a', 'ogg', 'flac'];
const MAX_CACHE_ENTRIES = 200;

const DIST_INDEX_PATH = path.resolve(__dirname, '../dist/index.html');
const DIST_INDEX_URL = pathToFileURL(DIST_INDEX_PATH).href;

// Utilidad de caché con límite superior para evitar crecimiento infinito en sesiones largas
function setBoundedCache(map, key, value) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  if (map.size > MAX_CACHE_ENTRIES) {
    const oldestKey = map.keys().next().value;
    map.delete(oldestKey);
  }
}

// Convierte una ruta local absoluta (Linux o Windows) al esquema seguro media://local/?path=...
function toMediaUrl(filePath) {
  return `media://local/?path=${encodeURIComponent(filePath)}`;
}

// Verifica que una ruta sea un archivo multimedia real, absoluto y fuera de rutas sensibles del sistema
function resolveAllowedMediaFile(filePath, extraExts = null) {
  if (typeof filePath !== 'string' || !filePath || filePath.includes('\0')) return null;
  if (!path.isAbsolute(filePath)) return null;
  // Bloquear rutas de dispositivo en Windows (\\.\, \\?\)
  if (/^\\\\[.?]\\/.test(filePath)) return null;

  const isAllowedExt = (p) => {
    const ext = path.extname(p).toLowerCase().replace(/^\./, '');
    return ALLOWED_MEDIA_EXTS.has(ext) || (extraExts ? extraExts.has(ext) : false);
  };

  if (!isAllowedExt(filePath)) return null;

  try {
    const realPath = fs.realpathSync(filePath);
    if (!isAllowedExt(realPath)) return null;

    // Evitar lectura accidental de archivos en directorios críticos del SO
    const normalized = realPath.replace(/\\/g, '/').toLowerCase();
    if (process.platform !== 'win32') {
      if (/^\/(etc|proc|sys|dev|boot)\//.test(normalized)) return null;
    } else {
      if (/^[a-z]:\/windows\/(system32|syswow64)\//.test(normalized)) return null;
    }

    const stat = fs.statSync(realPath);
    return stat.isFile() ? realPath : null;
  } catch (e) {
    return null;
  }
}

// Comprueba si una URL corresponde únicamente a la propia aplicación (build local o servidor Vite en dev)
function isOwnAppUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  const cleanUrl = url.split('#')[0].split('?')[0];
  if (cleanUrl === DIST_INDEX_URL) return true;

  // En desarrollo (app no empaquetada), permitir el servidor local de Vite
  if (!app.isPackaged) {
    const devServerUrl = process.env.VITE_DEV_SERVER_URL;
    if (devServerUrl && url.startsWith(devServerUrl)) return true;
    if (/^http:\/\/(localhost|127\.0\.0\.1):5173(\/|$)/.test(url)) return true;
  }
  return false;
}

// Convierte "30000/1001" en 29.97 sin usar eval()
function parseFrameRate(rate) {
  if (!rate || typeof rate !== 'string') return 30;
  const [num, den] = rate.split('/').map(Number);
  const fps = den ? num / den : num;
  return isFinite(fps) && fps > 0 ? Math.round(fps * 100) / 100 : 30;
}

// Cache de metadatos por ruta para no relanzar ffprobe en cada importación
const probeCache = new Map();

function getProbeMetadata(filePath) {
  if (probeCache.has(filePath)) return probeCache.get(filePath);
  const promise = probeMetadataUncached(filePath);
  setBoundedCache(probeCache, filePath, promise);
  return promise;
}

function probeMetadataUncached(filePath) {
  return new Promise((resolve) => {
    execFile(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024 * 4 },
      (err, stdout) => {
        if (err || !stdout) return resolve({ duration: 30, width: 1920, height: 1080, fps: 30 });
        try {
          const data = JSON.parse(stdout);
          const formatDur = parseFloat(data.format?.duration);
          const streamDur = parseFloat(data.streams?.find((s) => s.duration && parseFloat(s.duration) > 0)?.duration);
          const duration = (!isNaN(formatDur) && formatDur > 0) ? formatDur : ((!isNaN(streamDur) && streamDur > 0) ? streamDur : 30);
          const videoStream = data.streams?.find((s) => s.codec_type === 'video');
          resolve({
            duration: Math.round(duration * 100) / 100,
            width: videoStream?.width || 1920,
            height: videoStream?.height || 1080,
            fps: parseFrameRate(videoStream?.r_frame_rate)
          });
        } catch (e) {
          resolve({ duration: 30, width: 1920, height: 1080, fps: 30 });
        }
      }
    );
  });
}

// Localiza el script y el ejecutable de Python de forma compatible con Linux, macOS y Windows
function resolvePythonRuntime() {
  const baseDir = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '..');
  const scriptPath = path.join(baseDir, 'python', 'transcribe.py');
  const isWin = process.platform === 'win32';

  const venvCandidates = isWin
    ? [
        path.join(baseDir, 'python', 'venv', 'Scripts', 'python.exe'),
        path.join(baseDir, 'python', '.venv', 'Scripts', 'python.exe')
      ]
    : [
        path.join(baseDir, 'python', 'venv', 'bin', 'python'),
        path.join(baseDir, 'python', 'venv', 'bin', 'python3'),
        path.join(baseDir, 'python', '.venv', 'bin', 'python')
      ];

  for (const candidate of venvCandidates) {
    if (fs.existsSync(candidate)) {
      return { pythonExe: candidate, scriptPath, isVenv: true };
    }
  }

  return {
    pythonExe: isWin ? 'python' : 'python3',
    scriptPath,
    isVenv: false
  };
}

// Comprueba si un binario existe en el PATH
function checkBinary(cmd, args = ['-version']) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: 4000 }, (err) => {
      resolve(!err);
    });
  });
}

// Registrar esquema seguro para streaming de video/audio/imagen local (compatible con webSecurity: true)
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true
    }
  }
]);

// Defensa en profundidad para cualquier WebContents creado en la app
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });

  contents.on('will-navigate', (event, url) => {
    if (!isOwnAppUrl(url)) {
      event.preventDefault();
    }
  });

  contents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        shell.openExternal(parsed.href);
      }
    } catch (e) {}
    return { action: 'deny' };
  });
});

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#0f0f12',
    title: 'Cortex',
    icon: path.join(__dirname, '../assets/cortex-cyan.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false
    }
  });

  mainWindow.setMenuBarVisibility(false);

  mainWindow.webContents.on('console-message', (event, ...args) => {
    if (event && typeof event === 'object' && event.message !== undefined) {
      console.log(`[RENDERER ${event.level}]:`, event.message, event.sourceId ? `(${event.sourceId}:${event.lineNumber})` : '');
    } else {
      console.log('[RENDERER]:', event, ...args);
    }
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('[RENDERER PROCESS GONE]:', details);
  });

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
      mainWindow.webContents.toggleDevTools();
      event.preventDefault();
    }
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;

  if (devServerUrl && !app.isPackaged) {
    mainWindow.loadURL(devServerUrl);
  } else if (fs.existsSync(DIST_INDEX_PATH)) {
    mainWindow.loadFile(DIST_INDEX_PATH);
  } else if (!app.isPackaged) {
    mainWindow.loadURL('http://localhost:5173');
  } else {
    console.error('No se encontró dist/index.html. Ejecuta "npm run build" antes de iniciar.');
  }
}

app.whenReady().then(() => {
  // Denegar todos los permisos web por defecto (cámara, micrófono, geolocalización, notificaciones, etc.),
  // permitiendo únicamente pantalla completa para la propia interfaz del editor.
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const allowed = permission === 'fullscreen' && isOwnAppUrl(webContents?.getURL?.() || '');
    callback(allowed);
  });
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
    return permission === 'fullscreen' && isOwnAppUrl(webContents?.getURL?.() || '');
  });

  // Protocolo seguro para reproducir archivos multimedia locales con soporte completo para Windows y Linux
  protocol.handle('media', (request) => {
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Timing-Allow-Origin': '*'
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    try {
      let requestedPath = '';
      try {
        const parsed = new URL(request.url);
        if (parsed.searchParams.has('path')) {
          requestedPath = parsed.searchParams.get('path') || '';
        } else {
          // Compatibilidad con URLs antiguas media:///ruta/archivo.mp4
          let p = decodeURIComponent(parsed.pathname || '');
          if (process.platform === 'win32' && /^\/[a-zA-Z]:\//.test(p)) {
            p = p.slice(1);
          }
          requestedPath = p;
        }
      } catch (e) {
        const rawPath = request.url.replace(/^media:\/\//, '');
        requestedPath = decodeURIComponent(rawPath.startsWith('/') ? rawPath : '/' + rawPath);
      }

      const filePath = resolveAllowedMediaFile(requestedPath);
      if (!filePath) {
        return new Response('Forbidden or Not Found', { status: 404, headers: corsHeaders });
      }

      const stat = fs.statSync(filePath);
      const fileSize = stat.size;
      const range = request.headers.get('range');
      const ext = path.extname(filePath).toLowerCase();

      const mimeMap = {
        '.mp3': 'audio/mpeg',
        '.wav': 'audio/wav',
        '.ogg': 'audio/ogg',
        '.m4a': 'audio/mp4',
        '.aac': 'audio/aac',
        '.flac': 'audio/flac',
        '.mp4': 'video/mp4',
        '.webm': 'video/webm',
        '.mov': 'video/quicktime',
        '.mkv': 'video/x-matroska',
        '.avi': 'video/x-msvideo',
        '.webp': 'image/webp',
        '.gif': 'image/gif',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg'
      };
      const mimeType = mimeMap[ext] || 'application/octet-stream';

      const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
      if (range && !match) {
        return new Response('Range Not Satisfiable', {
          status: 416,
          headers: { ...corsHeaders, 'Content-Range': `bytes */${fileSize}` }
        });
      }

      if (match) {
        let start;
        let end;
        if (match[1] === '') {
          const suffix = parseInt(match[2], 10) || 0;
          start = Math.max(0, fileSize - suffix);
          end = fileSize - 1;
        } else {
          start = parseInt(match[1], 10);
          end = match[2] ? Math.min(parseInt(match[2], 10), fileSize - 1) : fileSize - 1;
        }
        if (start >= fileSize || start > end) {
          return new Response('Range Not Satisfiable', {
            status: 416,
            headers: { ...corsHeaders, 'Content-Range': `bytes */${fileSize}` }
          });
        }
        const chunkSize = (end - start) + 1;
        const nodeStream = fs.createReadStream(filePath, { start, end });
        nodeStream.on('error', () => {});
        const webStream = Readable.toWeb(nodeStream);

        return new Response(webStream, {
          status: 206,
          headers: {
            ...corsHeaders,
            'Content-Range': `bytes ${start}-${end}/${fileSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(chunkSize),
            'Content-Type': mimeType
          }
        });
      }

      const nodeStream = fs.createReadStream(filePath);
      nodeStream.on('error', () => {});
      const webStream = Readable.toWeb(nodeStream);
      return new Response(webStream, {
        status: 200,
        headers: {
          ...corsHeaders,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(fileSize),
          'Content-Type': mimeType
        }
      });
    } catch (err) {
      console.error('Error cargando media local con esquema media://:', err);
      return new Response('Error', { status: 500, headers: corsHeaders });
    }
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (currentExportSession) {
    currentExportSession.cancel();
    currentExportSession = null;
  }
  if (process.platform !== 'darwin') app.quit();
});

// Solo la ventana propia puede invocar los canales IPC del sistema
function isTrustedSender(event) {
  const url = event.senderFrame?.url || '';
  return isOwnAppUrl(url);
}

function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedSender(event)) {
      throw new Error(`IPC bloqueado desde un origen no confiable: ${channel}`);
    }
    return fn(event, ...args);
  });
}

// IPC: Abrir explorador de archivos
handle('dialog:openFiles', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Seleccionar videos, fotos o audios',
    properties: ['openFile', 'multiSelections'],
    filters: [
      {
        name: 'Archivos Multimedia',
        extensions: [...VIDEO_EXTS, ...IMAGE_EXTS, ...AUDIO_EXTS]
      },
      { name: 'Videos', extensions: VIDEO_EXTS },
      { name: 'Imágenes', extensions: IMAGE_EXTS },
      { name: 'Audios', extensions: AUDIO_EXTS }
    ]
  });

  if (result.canceled) return [];

  return describeFiles(result.filePaths);
});

async function describeFiles(filePaths) {
  const valid = filePaths
    .slice(0, 200)
    .map((p) => resolveAllowedMediaFile(p))
    .filter(Boolean);

  return Promise.all(
    valid.map(async (filePath) => {
      const ext = path.extname(filePath).toLowerCase().replace('.', '');
      let type = 'video';
      if (IMAGE_EXTS.includes(ext)) type = 'image';
      if (AUDIO_EXTS.includes(ext)) type = 'audio';

      const stats = fs.statSync(filePath);
      const meta = (type === 'video' || type === 'audio') ? await getProbeMetadata(filePath) : { duration: 3 };

      return {
        id: 'media_' + crypto.randomUUID().slice(0, 12),
        name: path.basename(filePath),
        path: filePath,
        url: toMediaUrl(filePath),
        type,
        size: stats.size,
        duration: meta.duration || (type === 'image' ? 3 : 30)
      };
    })
  );
}

// IPC: Describir archivos soltados con arrastrar y soltar
handle('media:describeFiles', async (_event, filePaths) => {
  if (!Array.isArray(filePaths)) return [];
  return describeFiles(filePaths.filter((p) => typeof p === 'string'));
});

// IPC: Guardar archivo MP4 dialog
handle('dialog:saveFile', async (_event, defaultName = 'mi_video_cortex.mp4') => {
  let safeName = path.basename(String(defaultName || 'mi_video_cortex.mp4')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
  if (!/\.mp4$/i.test(safeName)) safeName += '.mp4';

  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Exportar Video',
    defaultPath: path.join(app.getPath('videos'), safeName),
    filters: [{ name: 'Video MP4', extensions: ['mp4'] }]
  });
  return result.canceled ? null : result.filePath;
});

// IPC: Obtener metadatos reales con FFprobe
handle('media:getMetadata', async (_event, filePath) => {
  const validPath = resolveAllowedMediaFile(filePath);
  if (!validPath) return { duration: 30, width: 1920, height: 1080, fps: 30 };
  return getProbeMetadata(validPath);
});

// Cache en memoria para formas de onda de audio
const waveformCache = new Map();

// IPC: Extraer ondas de sonido (waveform) de audio o video
handle('media:getWaveform', async (_event, filePath) => {
  const validPath = resolveAllowedMediaFile(filePath);
  if (!validPath) return [];
  if (waveformCache.has(validPath)) return waveformCache.get(validPath);

  return new Promise((resolve) => {
    const proc = spawn(
      'ffmpeg',
      [
        '-v', 'quiet',
        '-i', validPath,
        '-ac', '1',
        '-ar', '20',
        '-f', 'f32le',
        'pipe:1'
      ],
      { windowsHide: true }
    );

    const chunks = [];
    let totalBytes = 0;
    const maxBytes = 1024 * 1024 * 8; // límite de 8MB (~28 horas de audio a 20Hz)

    proc.stdout.on('data', (d) => {
      totalBytes += d.length;
      if (totalBytes <= maxBytes) chunks.push(d);
    });

    proc.on('close', (code) => {
      if (code !== 0 || chunks.length === 0) return resolve([]);
      const buf = Buffer.concat(chunks);
      const numSamples = Math.floor(buf.length / 4);
      if (numSamples === 0) return resolve([]);

      const raw = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + numSamples * 4));
      let maxVal = 0.0001;
      for (let i = 0; i < numSamples; i++) {
        const val = Math.abs(raw[i]);
        raw[i] = val;
        if (val > maxVal) maxVal = val;
      }

      const normalized = new Array(numSamples);
      for (let i = 0; i < numSamples; i++) {
        const ratio = raw[i] / maxVal;
        normalized[i] = Math.round(Math.pow(ratio, 0.7) * 100) / 100;
      }

      setBoundedCache(waveformCache, validPath, normalized);
      resolve(normalized);
    });

    proc.on('error', () => resolve([]));
  });
});

// IPC: Extraer thumbnail (execFile evita inyección de comandos con rutas que contengan comillas)
const thumbnailCache = new Map();
handle('media:extractThumbnail', async (_event, filePath) => {
  const validPath = resolveAllowedMediaFile(filePath);
  if (!validPath) return null;
  if (thumbnailCache.has(validPath)) return thumbnailCache.get(validPath);

  const promise = new Promise((resolve) => {
    execFile(
      'ffmpeg',
      ['-v', 'quiet', '-ss', '1', '-i', validPath, '-frames:v', '1', '-q:v', '3', '-vf', 'scale=320:-1', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1'],
      { encoding: 'buffer', maxBuffer: 1024 * 1024 * 8, windowsHide: true, timeout: 15000 },
      (err, stdout) => {
        if (err || !stdout || stdout.length === 0) return resolve(null);
        resolve(`data:image/jpeg;base64,${stdout.toString('base64')}`);
      }
    );
  });
  setBoundedCache(thumbnailCache, validPath, promise);
  return promise;
});

// IPC: Subtítulos automáticos con Python + Whisper
handle('subtitles:transcribe', async (_event, { filePath, model = 'base', language = 'es' } = {}) => {
  return new Promise((resolve) => {
    const validPath = resolveAllowedMediaFile(filePath);
    if (!validPath) {
      return resolve({ status: 'error', message: 'El archivo multimedia a transcribir no existe o no es compatible.' });
    }

    const { pythonExe, scriptPath } = resolvePythonRuntime();
    if (!fs.existsSync(scriptPath)) {
      return resolve({ status: 'error', message: 'No se encontró el módulo python/transcribe.py.' });
    }

    const ALLOWED_MODELS = new Set(['tiny', 'base', 'small', 'medium', 'large-v3', 'large-v3-turbo', 'distil-large-v3']);
    const safeModel = ALLOWED_MODELS.has(String(model)) ? String(model) : 'base';
    const safeLanguage = /^([a-z]{2,3}|auto)$/i.test(String(language)) ? String(language).toLowerCase() : 'es';
    const args = [scriptPath, `--input=${validPath}`, `--model=${safeModel}`, `--language=${safeLanguage}`];

    execFile(
      pythonExe,
      args,
      {
        maxBuffer: 1024 * 1024 * 10,
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }
      },
      (err, stdout) => {
        if (stdout) {
          try {
            return resolve(JSON.parse(stdout.trim()));
          } catch (e) {
            // salida no JSON: se informa abajo
          }
        }
        if (err && err.code === 'ENOENT') {
          return resolve({
            status: 'error',
            code: 'PYTHON_MISSING',
            message: 'Python no está disponible. Ejecuta el instalador con soporte de subtítulos IA (--with-ai / -WithAI).'
          });
        }
        resolve({
          status: 'error',
          message: err ? err.message : 'Error al transcribir el audio con Whisper.'
        });
      }
    );
  });
});

// IPC: Exportación de video nativa ultrarrápida con FFmpeg
let effectsModulePromise = null;
function loadEffects() {
  if (!effectsModulePromise) {
    effectsModulePromise = import(pathToFileURL(path.join(__dirname, '../shared/effects.mjs')).href);
  }
  return effectsModulePromise;
}

handle('export:start', async (_event, options) => {
  const outputPath = options?.outputPath;
  if (
    typeof outputPath !== 'string' ||
    outputPath.includes('\0') ||
    !path.isAbsolute(outputPath) ||
    !/\.mp4$/i.test(outputPath)
  ) {
    throw new Error('Ruta de exportación no válida (debe ser un archivo .mp4 absoluto).');
  }

  const parentDir = path.dirname(outputPath);
  if (!fs.existsSync(parentDir) || !fs.statSync(parentDir).isDirectory()) {
    throw new Error('La carpeta de destino no existe.');
  }

  const effects = await loadEffects();
  return new Promise((resolve, reject) => {
    try {
      if (currentExportSession) {
        currentExportSession.cancel();
        currentExportSession = null;
      }

      currentExportSession = exportProjectNatively(
        options,
        (progress) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('export:progress', progress);
          }
        },
        (finalPath) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('export:completed', finalPath);
          }
          currentExportSession = null;
          resolve({ status: 'completed', outputPath: finalPath });
        },
        (error) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('export:error', error.message);
          }
          currentExportSession = null;
          reject(error);
        },
        effects
      );
    } catch (e) {
      reject(e);
    }
  });
});

handle('export:cancel', async () => {
  if (currentExportSession) {
    currentExportSession.cancel();
    currentExportSession = null;
  }
  return true;
});

handle('shell:showItemInFolder', (_event, filePath) => {
  const validPath = resolveAllowedMediaFile(filePath);
  if (!validPath) return false;
  shell.showItemInFolder(validPath);
  return true;
});

// IPC: Información de aceleración por GPU
handle('system:getGpuInfo', async () => {
  return detectGpuEncoder();
});

// IPC: Diagnóstico rápido de dependencias del sistema
handle('system:checkDependencies', async () => {
  const { pythonExe, isVenv } = resolvePythonRuntime();
  const [ffmpegOk, ffprobeOk, pythonOk] = await Promise.all([
    checkBinary('ffmpeg', ['-version']),
    checkBinary('ffprobe', ['-version']),
    checkBinary(pythonExe, ['--version'])
  ]);
  return {
    platform: process.platform,
    ffmpeg: ffmpegOk,
    ffprobe: ffprobeOk,
    python: pythonOk,
    pythonVenv: isVenv
  };
});
