#!/usr/bin/env node
/**
 * Cortex MCP Server (Model Context Protocol — JSON-RPC 2.0 sobre stdio)
 * Permite a Claude Code, Antigravity (AGY) y Codex editar proyectos de video de Cortex
 * directamente con recarga en vivo, seguridad estricta y sin dependencias externas.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import http from 'node:http';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { FILTER_PRESETS, TRANSITIONS } from '../shared/effects.mjs';
import { TEXT_PRESETS, SUBTITLE_THEMES, SUBTITLE_BG_MODES } from '../src/utils/presets.js';
import { ANIMATION_LIST, CONTINUOUS_ANIMATION_LIST } from '../src/utils/animations.js';
import { getClipTrackCategory, getTrackCategory, isTrackCompatibleWithType } from '../src/utils/tracks.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.aac', '.m4a', '.ogg', '.flac']);
const BLOCKED_UNIX_PREFIXES = ['/etc/', '/proc/', '/sys/', '/dev/', '/boot/'];
const ALLOWED_WHISPER_MODELS = new Set([
  'tiny',
  'base',
  'small',
  'medium',
  'large-v3',
  'large-v3-turbo',
  'distil-large-v3'
]);

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'cortex-video-editor', version: '1.2.0' };

// --- Almacenamiento seguro en ~/.config/cortex ---

function getDataDir() {
  const base =
    process.platform === 'win32'
      ? process.env.APPDATA || os.homedir()
      : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  const dir = path.join(base, 'cortex');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function getProjectsDir() {
  const dir = path.join(getDataDir(), 'projects');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function isSafeId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id);
}

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.${path.basename(filePath)}.tmp.${crypto.randomBytes(6).toString('hex')}`);
  const payload = JSON.stringify(data, null, 2);
  fs.writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

function resolveAllowedMediaFile(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) return null;
  if (rawPath.startsWith('\\\\.\\') || rawPath.startsWith('\\\\?\\')) return null;
  if (!path.isAbsolute(rawPath)) return null;
  const ext = path.extname(rawPath).toLowerCase();
  if (!VIDEO_EXTS.has(ext) && !IMAGE_EXTS.has(ext) && !AUDIO_EXTS.has(ext)) return null;
  let canonical;
  try {
    canonical = fs.realpathSync(rawPath);
  } catch {
    return null;
  }
  const cExt = path.extname(canonical).toLowerCase();
  if (!VIDEO_EXTS.has(cExt) && !IMAGE_EXTS.has(cExt) && !AUDIO_EXTS.has(cExt)) return null;
  const norm = canonical.replace(/\\/g, '/').toLowerCase();
  if (process.platform !== 'win32') {
    for (const pfx of BLOCKED_UNIX_PREFIXES) {
      if (norm.startsWith(pfx)) return null;
    }
  }
  try {
    if (!fs.statSync(canonical).isFile()) return null;
  } catch {
    return null;
  }
  return canonical;
}

function mediaTypeFromExt(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  return 'video';
}

function toMediaUrl(canonicalPath) {
  return `media://local/?path=${encodeURIComponent(canonicalPath)}`;
}

function probeDuration(filePath) {
  try {
    const out = execFileSync(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { encoding: 'utf8', timeout: 15000 }
    );
    const json = JSON.parse(out);
    const fmtDur = Number(json?.format?.duration);
    if (Number.isFinite(fmtDur) && fmtDur > 0) return Math.round(fmtDur * 100) / 100;
    for (const st of json?.streams || []) {
      const sd = Number(st?.duration);
      if (Number.isFinite(sd) && sd > 0) return Math.round(sd * 100) / 100;
    }
  } catch {
    // fallback
  }
  return mediaTypeFromExt(filePath) === 'image' ? 5.0 : 30.0;
}

function describeMediaFile(rawPath, idPrefix = 'media') {
  const canonical = resolveAllowedMediaFile(rawPath);
  if (!canonical) return null;
  const type = mediaTypeFromExt(canonical);
  const stat = fs.statSync(canonical);
  const duration = type === 'image' ? 5.0 : probeDuration(canonical);
  return {
    id: `${idPrefix}_${crypto.randomBytes(6).toString('hex')}`,
    name: path.basename(canonical),
    path: canonical,
    url: toMediaUrl(canonical),
    type,
    size: stat.size,
    duration,
    thumbnail: type === 'image' ? toMediaUrl(canonical) : null
  };
}

function listProjects() {
  const dir = getProjectsDir();
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  const projects = [];
  for (const f of files) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (isSafeId(data?.id)) projects.push(data);
    } catch {
      // skip invalid file
    }
  }
  projects.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  return projects;
}

function readProject(projectId) {
  if (!isSafeId(projectId)) throw new Error('ID de proyecto no válido.');
  const p = path.join(getProjectsDir(), `${projectId}.json`);
  if (!fs.existsSync(p)) throw new Error(`Proyecto no encontrado: ${projectId}`);
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function recalcProjectStats(proj) {
  let maxTime = 10;
  let count = 0;
  for (const t of proj.tracks || []) {
    for (const c of t.clips || []) {
      count += 1;
      maxTime = Math.max(maxTime, (Number(c.start) || 0) + (Number(c.duration) || 0));
    }
  }
  proj.totalDuration = Math.round(maxTime * 100) / 100;
  proj.clipCount = count;
  proj.updatedAt = new Date().toISOString();
  return proj;
}

function saveProject(proj) {
  if (!isSafeId(proj?.id)) throw new Error('ID de proyecto no válido.');
  recalcProjectStats(proj);
  writeJsonAtomic(path.join(getProjectsDir(), `${proj.id}.json`), proj);
  notifyRunningCortex({ kind: 'project', projectId: proj.id });
  return proj;
}

function readLibrary() {
  const p = path.join(getDataDir(), 'library.json');
  if (!fs.existsSync(p)) return [];
  try {
    const arr = JSON.parse(fs.readFileSync(p, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveLibrary(items) {
  const bounded = items.slice(0, 500);
  writeJsonAtomic(path.join(getDataDir(), 'library.json'), bounded);
  notifyRunningCortex({ kind: 'library' });
  return bounded;
}

function notifyRunningCortex(payload) {
  try {
    const bridgePath = path.join(getDataDir(), 'bridge.json');
    if (!fs.existsSync(bridgePath)) return;
    const bridge = JSON.parse(fs.readFileSync(bridgePath, 'utf8'));
    if (!bridge?.url || !bridge?.token) return;
    const u = new URL('/api/notify', bridge.url);
    if (u.hostname !== '127.0.0.1') return;
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: Number(u.port),
        path: '/api/notify',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': body.length,
          Authorization: `Bearer ${bridge.token}`
        },
        timeout: 1500
      },
      (res) => {
        res.resume();
      }
    );
    req.on('error', () => {});
    req.write(body);
    req.end();
  } catch {
    // Cortex GUI no está abierto; el cambio ya está guardado en disco.
  }
}

function findOrCreateCompatibleTrack(proj, clipType, explicitTrackId = null) {
  if (!Array.isArray(proj.tracks)) proj.tracks = [];
  if (explicitTrackId) {
    const idx = proj.tracks.findIndex((t) => t.id === explicitTrackId);
    if (idx !== -1 && isTrackCompatibleWithType(proj.tracks[idx], clipType)) {
      return idx;
    }
  }

  const cat = getClipTrackCategory(clipType);
  if (cat === 'filter') {
    const existing = proj.tracks.findIndex((t) => getTrackCategory(t) === 'filter');
    if (existing !== -1) return existing;
    const firstVisual = proj.tracks.findIndex((t) => getTrackCategory(t) === 'visual');
    const newTrack = {
      id: `track_${Date.now()}_filter`,
      name: 'Filtros',
      muted: false,
      hidden: false,
      clips: []
    };
    if (firstVisual !== -1) {
      proj.tracks.splice(firstVisual, 0, newTrack);
      return firstVisual;
    }
    proj.tracks.unshift(newTrack);
    return 0;
  }

  if (cat === 'text') {
    const existing = proj.tracks.findIndex((t) => getTrackCategory(t) === 'text');
    if (existing !== -1) return existing;
    const empty = proj.tracks.findIndex((t, i) => i > 0 && (t.clips || []).length === 0);
    if (empty !== -1) {
      proj.tracks[empty].name = 'Subtítulos';
      return empty;
    }
    proj.tracks.push({
      id: `track_${Date.now()}_text`,
      name: 'Texto / Subtítulos',
      muted: false,
      hidden: false,
      clips: []
    });
    return proj.tracks.length - 1;
  }

  if (cat === 'audio') {
    const existing = proj.tracks.findIndex((t) => getTrackCategory(t) === 'audio');
    if (existing !== -1) return existing;
    for (let i = proj.tracks.length - 1; i >= 0; i--) {
      if ((proj.tracks[i].clips || []).length === 0) return i;
    }
    proj.tracks.push({
      id: `track_${Date.now()}_audio`,
      name: 'Audio',
      muted: false,
      hidden: false,
      clips: []
    });
    return proj.tracks.length - 1;
  }

  // visual (video / image)
  if (clipType === 'image') {
    const hasVideo = proj.tracks.some((t) => (t.clips || []).some((c) => c.type === 'video'));
    if (hasVideo) {
      const overlayTrack = proj.tracks.findIndex(
        (t) => isTrackCompatibleWithType(t, 'image') && !(t.clips || []).some((c) => c.type === 'video')
      );
      if (overlayTrack !== -1) return overlayTrack;
      proj.tracks.unshift({
        id: `track_${Date.now()}_overlay`,
        name: 'Fotos / Superposición',
        muted: false,
        hidden: false,
        clips: []
      });
      return 0;
    }
  }
  const existingVisual = proj.tracks.findIndex((t) => getTrackCategory(t) === 'visual');
  if (existingVisual !== -1) return existingVisual;
  const empty = proj.tracks.findIndex((t) => (t.clips || []).length === 0);
  if (empty !== -1) return empty;
  proj.tracks.push({
    id: `track_${Date.now()}_visual`,
    name: 'Video',
    muted: false,
    hidden: false,
    clips: []
  });
  return proj.tracks.length - 1;
}

function resolvePythonBin() {
  const candidates =
    process.platform === 'win32'
      ? [path.join(REPO_ROOT, 'python', 'venv', 'Scripts', 'python.exe'), 'python']
      : [path.join(REPO_ROOT, 'python', 'venv', 'bin', 'python'), 'python3'];
  for (const c of candidates) {
    if (c.includes(path.sep) ? fs.existsSync(c) : true) return c;
  }
  return 'python3';
}

// --- Definición de herramientas MCP ---

const TOOLS = [
  {
    name: 'cortex_list_projects',
    description: 'Lista todos los proyectos de Cortex guardados en disco con su id, nombre, formato y duración.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'cortex_get_project',
    description: 'Lee el estado completo de un proyecto (pistas, clips, filtros, transiciones, animaciones, subtítulos y medios).',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' } },
      required: ['projectId']
    }
  },
  {
    name: 'cortex_create_project',
    description: 'Crea un nuevo proyecto de video en Cortex (16:9, 9:16 o 1:1) y notifica a la app.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        aspectRatio: { type: 'string', enum: ['16:9', '9:16', '1:1'] }
      },
      required: ['name']
    }
  },
  {
    name: 'cortex_list_library',
    description: 'Lista todos los recursos guardados en "★ Mi Kit" permanente (fondos, intros, fotos, audios reutilizables).',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'cortex_add_to_library',
    description: 'Añade archivos multimedia locales a "★ Mi Kit" permanente para reutilizarlos en todos los proyectos.',
    inputSchema: {
      type: 'object',
      properties: { filePaths: { type: 'array', items: { type: 'string' } } },
      required: ['filePaths']
    }
  },
  {
    name: 'cortex_import_media',
    description: 'Importa archivos multimedia locales (video, foto, audio) a la biblioteca de un proyecto.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        filePaths: { type: 'array', items: { type: 'string' } }
      },
      required: ['projectId', 'filePaths']
    }
  },
  {
    name: 'cortex_add_clip',
    description:
      'Añade un clip (video, image, audio, text o filter) al proyecto respetando las reglas estrictas por tipo de pista y el orden arriba/abajo de filtros.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        type: { type: 'string', enum: ['video', 'image', 'audio', 'text', 'filter'] },
        filePath: { type: 'string', description: 'Ruta absoluta para video/image/audio' },
        start: { type: 'number', description: 'Segundo de inicio en la línea de tiempo' },
        duration: { type: 'number', description: 'Duración en segundos (opcional para video/audio)' },
        trackId: { type: 'string', description: 'ID de pista destino opcional (si es compatible)' },
        text: { type: 'string', description: 'Contenido si type=text' },
        textPresetId: { type: 'string', description: 'ID opcional de TEXT_PRESETS' },
        filterId: { type: 'string', description: 'ID de filtro si type=filter (ver cortex_list_effects)' },
        filterIntensity: { type: 'number' },
        scale: { type: 'number' },
        posX: { type: 'number' },
        posY: { type: 'number' },
        animIn: { type: 'string' },
        animOut: { type: 'string' },
        animLoop: { type: 'string' }
      },
      required: ['projectId', 'type']
    }
  },
  {
    name: 'cortex_update_clip',
    description:
      'Modifica cualquier propiedad de un clip existente (start, duration, offset, scale, posX, posY, opacity, volume, speed, filterId, transition, animIn, animOut, animLoop, text, etc.).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        clipId: { type: 'string' },
        fields: { type: 'object' }
      },
      required: ['projectId', 'clipId', 'fields']
    }
  },
  {
    name: 'cortex_delete_clip',
    description: 'Elimina un clip del proyecto (con opción magnetic=true para cerrar huecos automáticamente).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        clipId: { type: 'string' },
        magnetic: { type: 'boolean' }
      },
      required: ['projectId', 'clipId']
    }
  },
  {
    name: 'cortex_split_clip',
    description: 'Divide un clip en dos partes exactas en el segundo indicado (splitTime).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        clipId: { type: 'string' },
        splitTime: { type: 'number' }
      },
      required: ['projectId', 'clipId', 'splitTime']
    }
  },
  {
    name: 'cortex_generate_subtitles',
    description:
      'Transcribe un video/audio con Faster-Whisper en GPU CUDA (RTX 3060) y crea los subtítulos karaoke en su propia pista dedicada.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        filePath: { type: 'string' },
        model: { type: 'string', enum: ['tiny', 'base', 'small', 'medium', 'large-v3-turbo'] },
        language: { type: 'string' },
        themeId: { type: 'string' },
        bgModeId: { type: 'string' },
        startOffset: { type: 'number', description: 'Desplazamiento inicial en segundos si el clip no empieza en 0' }
      },
      required: ['projectId', 'filePath']
    }
  },
  {
    name: 'cortex_edit_subtitles',
    description:
      'Edita subtítulos en lote: corregir palabras/textos específicos por clipId, o aplicar un tema viral/fondo/tamaño/posición a todos los subtítulos del proyecto.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        themeId: { type: 'string' },
        bgModeId: { type: 'string' },
        fontSize: { type: 'number' },
        positionY: { type: 'number' },
        updates: {
          type: 'array',
          items: {
            type: 'object',
            properties: { clipId: { type: 'string' }, text: { type: 'string' } },
            required: ['clipId', 'text']
          }
        }
      },
      required: ['projectId']
    }
  },
  {
    name: 'cortex_auto_cut_silences',
    description:
      'Detecta silencios con FFmpeg silencedetect en un clip de video o audio y recorta automáticamente todos los tiempos muertos juntando las partes activas.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        clipId: { type: 'string' },
        noiseDb: { type: 'number', description: 'Umbral de silencio en dB (por defecto -32)' },
        minSilenceSec: { type: 'number', description: 'Duración mínima de silencio a cortar en segundos (por defecto 0.6)' },
        paddingSec: { type: 'number', description: 'Margen de respiración antes/después de hablar (por defecto 0.08)' }
      },
      required: ['projectId', 'clipId']
    }
  },
  {
    name: 'cortex_list_effects',
    description:
      'Devuelve el catálogo completo de IDs válidos en Cortex: 35 filtros, 32 transiciones, 14 presets de texto, 14 temas de subtítulos, 22 animaciones In/Out y 8 animaciones continuas (Ken Burns, Paneo, etc.).',
    inputSchema: { type: 'object', properties: {} }
  }
];

function handleToolCall(name, args = {}) {
  switch (name) {
    case 'cortex_list_projects': {
      const list = listProjects().map((p) => ({
        id: p.id,
        name: p.name,
        aspectRatio: p.aspectRatio || '16:9',
        totalDuration: p.totalDuration || 0,
        clipCount: p.clipCount || 0,
        updatedAt: p.updatedAt
      }));
      return { projects: list };
    }

    case 'cortex_get_project': {
      const proj = readProject(args.projectId);
      return { project: proj };
    }

    case 'cortex_create_project': {
      const ratio = ['16:9', '9:16', '1:1'].includes(args.aspectRatio) ? args.aspectRatio : '16:9';
      const id = `proj_${Date.now()}`;
      const proj = {
        id,
        name: String(args.name || 'Proyecto Nuevo').slice(0, 100),
        aspectRatio: ratio,
        updatedAt: new Date().toISOString(),
        mediaPool: [],
        tracks: [
          { id: `track_${Date.now()}_1`, name: 'Pista 1', muted: false, hidden: false, clips: [] },
          { id: `track_${Date.now()}_2`, name: 'Pista 2', muted: false, hidden: false, clips: [] },
          { id: `track_${Date.now()}_3`, name: 'Pista 3', muted: false, hidden: false, clips: [] }
        ],
        totalDuration: 10,
        clipCount: 0
      };
      saveProject(proj);
      return { created: { id: proj.id, name: proj.name, aspectRatio: proj.aspectRatio } };
    }

    case 'cortex_list_library': {
      return { items: readLibrary() };
    }

    case 'cortex_add_to_library': {
      const lib = readLibrary();
      const known = new Set(lib.map((i) => i.path));
      const added = [];
      for (const raw of (args.filePaths || []).slice(0, 100)) {
        const desc = describeMediaFile(raw, 'kit');
        if (desc && !known.has(desc.path)) {
          desc.addedAt = new Date().toISOString();
          lib.unshift(desc);
          known.add(desc.path);
          added.push(desc);
        }
      }
      saveLibrary(lib);
      return { addedCount: added.length, added };
    }

    case 'cortex_import_media': {
      const proj = readProject(args.projectId);
      if (!Array.isArray(proj.mediaPool)) proj.mediaPool = [];
      const known = new Set(proj.mediaPool.map((m) => m.path));
      const added = [];
      for (const raw of (args.filePaths || []).slice(0, 100)) {
        const desc = describeMediaFile(raw, 'media');
        if (desc && !known.has(desc.path)) {
          proj.mediaPool.push(desc);
          known.add(desc.path);
          added.push(desc);
        }
      }
      saveProject(proj);
      return { addedCount: added.length, added };
    }

    case 'cortex_add_clip': {
      const proj = readProject(args.projectId);
      const type = args.type;
      const start = Math.max(0, Number(args.start) || 0);
      const trackIdx = findOrCreateCompatibleTrack(proj, type, args.trackId || null);
      let clip;

      if (type === 'video' || type === 'image' || type === 'audio') {
        const desc = describeMediaFile(args.filePath, 'media');
        if (!desc) throw new Error(`Archivo multimedia no válido o no encontrado: ${args.filePath}`);
        if (!proj.mediaPool.some((m) => m.path === desc.path)) {
          proj.mediaPool.push(desc);
        }
        clip = {
          id: `clip_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
          mediaId: desc.id,
          name: desc.name,
          type: desc.type,
          path: desc.path,
          url: desc.url,
          thumbnail: desc.thumbnail,
          start: Math.round(start * 100) / 100,
          duration: Math.max(0.1, Number(args.duration) || desc.duration),
          offset: 0,
          opacity: 1,
          scale: Number.isFinite(args.scale) ? args.scale : desc.type === 'image' ? 0.45 : 1,
          posX: Number(args.posX) || 0,
          posY: Number(args.posY) || 0,
          volume: 1,
          animIn: args.animIn || 'none',
          animOut: args.animOut || 'none',
          animLoop: args.animLoop || 'none'
        };
      } else if (type === 'text') {
        const preset = TEXT_PRESETS.find((p) => p.id === args.textPresetId) || TEXT_PRESETS[0];
        clip = {
          id: `text_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
          type: 'text',
          text: String(args.text || preset.text),
          start: Math.round(start * 100) / 100,
          duration: Math.max(0.2, Number(args.duration) || 3.0),
          fontSize: preset.fontSize,
          color: preset.color,
          bgColor: preset.bgColor,
          fontFamily: preset.fontFamily,
          strokeColor: preset.strokeColor,
          strokeWidth: preset.strokeWidth,
          positionY: preset.positionY,
          isSubtitle: false,
          animIn: args.animIn || 'none',
          animOut: args.animOut || 'none',
          animLoop: args.animLoop || 'none'
        };
      } else if (type === 'filter') {
        const preset = FILTER_PRESETS.find((f) => f.id === args.filterId) || FILTER_PRESETS[1];
        clip = {
          id: `filter_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
          type: 'filter',
          name: preset.id === 'none' ? 'Ajuste libre' : preset.name,
          filterId: preset.id,
          filterIntensity: Number.isFinite(args.filterIntensity) ? Math.max(0, Math.min(1, args.filterIntensity)) : 1,
          start: Math.round(start * 100) / 100,
          duration: Math.max(0.2, Number(args.duration) || 5.0)
        };
      } else {
        throw new Error(`Tipo de clip no soportado: ${type}`);
      }

      proj.tracks[trackIdx].clips.push(clip);
      saveProject(proj);
      return { trackId: proj.tracks[trackIdx].id, clip };
    }

    case 'cortex_update_clip': {
      const proj = readProject(args.projectId);
      const allowedFields = new Set([
        'start', 'duration', 'offset', 'scale', 'posX', 'posY', 'opacity',
        'volume', 'muted', 'speed', 'fadeIn', 'fadeOut',
        'animIn', 'animOut', 'animLoop', 'animInDuration', 'animOutDuration',
        'filterId', 'filterIntensity', 'brightness', 'contrast', 'saturate', 'hue', 'blur', 'vignette',
        'transition', 'text', 'fontSize', 'fontFamily', 'color', 'highlightColor',
        'bgColor', 'strokeColor', 'strokeWidth', 'positionX', 'positionY', 'uppercase', 'karaoke', 'name'
      ]);
      const cleanPatch = {};
      for (const [k, v] of Object.entries(args.fields || {})) {
        if (allowedFields.has(k)) cleanPatch[k] = v;
      }
      let updated = null;
      for (const t of proj.tracks || []) {
        for (let i = 0; i < (t.clips || []).length; i++) {
          if (t.clips[i].id === args.clipId) {
            const current = t.clips[i];
            const patch = { ...cleanPatch };
            if (patch.speed !== undefined) {
              const rawSpeed = Number(patch.speed);
              if (Number.isFinite(rawSpeed) && rawSpeed > 0) {
                const nextSpeed = Math.max(0.25, Math.min(8, Math.round(rawSpeed * 1000) / 1000));
                patch.speed = nextSpeed;
                if (patch.duration === undefined && (current.type === 'video' || current.type === 'audio')) {
                  const oldSpeed = Number(current.speed) > 0 ? Number(current.speed) : 1;
                  const sourceSpan = Math.max(0.1, (Number(current.duration) || 0.1) * oldSpeed);
                  patch.duration = Math.max(0.1, Math.round((sourceSpan / nextSpeed) * 100) / 100);
                }
              } else {
                delete patch.speed;
              }
            }
            t.clips[i] = { ...current, ...patch };
            updated = t.clips[i];
            break;
          }
        }
      }
      if (!updated) throw new Error(`Clip no encontrado: ${args.clipId}`);
      saveProject(proj);
      return { clip: updated };
    }

    case 'cortex_delete_clip': {
      const proj = readProject(args.projectId);
      let removed = false;
      for (const t of proj.tracks || []) {
        const idx = (t.clips || []).findIndex((c) => c.id === args.clipId);
        if (idx !== -1) {
          const target = t.clips[idx];
          t.clips.splice(idx, 1);
          if (args.magnetic) {
            const shift = target.duration || 0;
            for (const c of t.clips) {
              if (c.start >= target.start + shift - 0.05) {
                c.start = Math.max(0, Math.round((c.start - shift) * 100) / 100);
              }
            }
          }
          removed = true;
          break;
        }
      }
      if (!removed) throw new Error(`Clip no encontrado: ${args.clipId}`);
      saveProject(proj);
      return { deleted: args.clipId };
    }

    case 'cortex_split_clip': {
      const proj = readProject(args.projectId);
      const splitTime = Number(args.splitTime);
      let result = null;
      for (const t of proj.tracks || []) {
        const idx = (t.clips || []).findIndex((c) => c.id === args.clipId);
        if (idx === -1) continue;
        const c = t.clips[idx];
        if (!Number.isFinite(splitTime) || splitTime <= c.start + 0.1 || splitTime >= c.start + c.duration - 0.1) {
          throw new Error('splitTime debe estar dentro del rango del clip (con al menos 0.1s de margen).');
        }
        const d1 = Math.round((splitTime - c.start) * 100) / 100;
        const d2 = Math.round((c.duration - d1) * 100) / 100;
        const speed = Number(c.speed) > 0 ? Number(c.speed) : 1;
        const first = { ...c, duration: d1 };
        const second = {
          ...c,
          id: `${c.id}_s_${crypto.randomBytes(3).toString('hex')}`,
          start: Math.round(splitTime * 100) / 100,
          duration: d2,
          offset: Math.round(((c.offset || 0) + d1 * speed) * 100) / 100,
          transition: null
        };
        t.clips.splice(idx, 1, first, second);
        result = { first, second };
        break;
      }
      if (!result) throw new Error(`Clip no encontrado: ${args.clipId}`);
      saveProject(proj);
      return result;
    }

    case 'cortex_generate_subtitles': {
      const proj = readProject(args.projectId);
      const canonical = resolveAllowedMediaFile(args.filePath);
      if (!canonical) throw new Error('Archivo multimedia no válido o no encontrado.');
      const model = ALLOWED_WHISPER_MODELS.has(args.model) ? args.model : 'small';
      const langRaw = String(args.language || 'es').toLowerCase();
      const language = langRaw === 'auto' || /^[a-z]{2,3}$/.test(langRaw) ? langRaw : 'es';
      const pyBin = resolvePythonBin();
      const script = path.join(REPO_ROOT, 'python', 'transcribe.py');

      const run = spawnSync(pyBin, [script, `--input=${canonical}`, `--model=${model}`, `--language=${language}`], {
        encoding: 'utf8',
        timeout: 600000,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }
      });
      if (run.error) throw new Error(`Error ejecutando Python/Whisper: ${run.error.message}`);
      const parsed = JSON.parse((run.stdout || '{}').trim());
      if (parsed.status !== 'success') {
        throw new Error(parsed.message || 'Falló la transcripción con Whisper.');
      }

      const theme = SUBTITLE_THEMES.find((t) => t.id === args.themeId) || SUBTITLE_THEMES[0];
      const bg = SUBTITLE_BG_MODES.find((b) => b.id === args.bgModeId) || SUBTITLE_BG_MODES[0];
      const shift = Number(args.startOffset) || 0;

      const clips = (parsed.segments || []).map((seg, i) => ({
        id: `sub_${Date.now()}_${i}`,
        type: 'text',
        isSubtitle: true,
        karaoke: true,
        text: seg.text,
        start: Math.round((seg.start + shift) * 100) / 100,
        duration: Math.max(0.2, Math.round((seg.end - seg.start) * 100) / 100),
        words: (seg.words || []).map((w) => ({
          word: w.word,
          start: Math.round((w.start + shift) * 100) / 100,
          end: Math.round((w.end + shift) * 100) / 100
        })),
        color: bg.baseColor,
        highlightColor: theme.highlightColor,
        bgColor: bg.bgColor,
        fontFamily: theme.fontFamily,
        fontSize: theme.fontSize,
        strokeColor: bg.strokeColor,
        strokeWidth: bg.strokeWidth,
        positionY: theme.positionY,
        uppercase: theme.uppercase ?? true
      }));

      const trackIdx = findOrCreateCompatibleTrack(proj, 'text');
      proj.tracks[trackIdx].name = 'Subtítulos';
      proj.tracks[trackIdx].clips.push(...clips);
      saveProject(proj);
      return {
        device: parsed.device || 'unknown',
        subtitleCount: clips.length,
        trackId: proj.tracks[trackIdx].id
      };
    }

    case 'cortex_edit_subtitles': {
      const proj = readProject(args.projectId);
      const theme = args.themeId ? SUBTITLE_THEMES.find((t) => t.id === args.themeId) : null;
      const bg = args.bgModeId ? SUBTITLE_BG_MODES.find((b) => b.id === args.bgModeId) : null;
      const textUpdates = new Map((args.updates || []).map((u) => [u.clipId, String(u.text)]));
      let modified = 0;

      for (const t of proj.tracks || []) {
        for (const c of t.clips || []) {
          if (c.type !== 'text' || !c.isSubtitle) continue;
          let touched = false;
          if (textUpdates.has(c.id)) {
            const nextText = textUpdates.get(c.id);
            c.text = nextText;
            const toks = nextText.trim().split(/\s+/).filter(Boolean);
            if (toks.length > 0) {
              const step = (c.duration || 1) / toks.length;
              c.words = toks.map((w, idx) => ({
                word: w,
                start: Math.round((c.start + idx * step) * 100) / 100,
                end: Math.round((c.start + (idx + 1) * step) * 100) / 100
              }));
            }
            touched = true;
          }
          if (theme) {
            c.highlightColor = theme.highlightColor;
            c.fontFamily = theme.fontFamily;
            c.fontSize = theme.fontSize;
            c.positionY = theme.positionY;
            c.uppercase = theme.uppercase ?? true;
            touched = true;
          }
          if (bg) {
            c.bgColor = bg.bgColor;
            c.color = bg.baseColor;
            c.strokeColor = bg.strokeColor;
            c.strokeWidth = bg.strokeWidth;
            touched = true;
          }
          if (Number.isFinite(args.fontSize)) {
            c.fontSize = Math.max(12, Math.min(150, args.fontSize));
            touched = true;
          }
          if (Number.isFinite(args.positionY)) {
            c.positionY = Math.max(5, Math.min(95, args.positionY));
            touched = true;
          }
          if (touched) modified += 1;
        }
      }
      saveProject(proj);
      return { modifiedSubtitles: modified };
    }

    case 'cortex_auto_cut_silences': {
      const proj = readProject(args.projectId);
      const noiseDb = Number.isFinite(args.noiseDb) ? Math.max(-60, Math.min(-10, args.noiseDb)) : -32;
      const minSilence = Number.isFinite(args.minSilenceSec) ? Math.max(0.2, Math.min(5, args.minSilenceSec)) : 0.6;
      const pad = Number.isFinite(args.paddingSec) ? Math.max(0, Math.min(0.4, args.paddingSec)) : 0.08;

      let targetTrack = null;
      let targetIdx = -1;
      for (const t of proj.tracks || []) {
        const idx = (t.clips || []).findIndex((c) => c.id === args.clipId);
        if (idx !== -1) {
          targetTrack = t;
          targetIdx = idx;
          break;
        }
      }
      if (!targetTrack) throw new Error(`Clip no encontrado: ${args.clipId}`);
      const clip = targetTrack.clips[targetIdx];
      const canonical = resolveAllowedMediaFile(clip.path);
      if (!canonical) throw new Error('El clip no tiene un archivo de audio/video válido.');

      const ff = spawnSync(
        'ffmpeg',
        [
          '-v', 'info',
          '-ss', String(clip.offset || 0),
          '-t', String(clip.duration),
          '-i', canonical,
          '-vn', '-sn', '-dn',
          '-af', `silencedetect=noise=${noiseDb}dB:d=${minSilence}`,
          '-f', 'null', '-'
        ],
        { encoding: 'utf8', timeout: 120000 }
      );
      const stderr = ff.stderr || '';
      const silences = [];
      let curStart = null;
      for (const line of stderr.split('\n')) {
        const mStart = line.match(/silence_start:\s*([0-9.]+)/);
        if (mStart) curStart = Number(mStart[1]);
        const mEnd = line.match(/silence_end:\s*([0-9.]+)/);
        if (mEnd && curStart !== null) {
          silences.push([curStart, Number(mEnd[1])]);
          curStart = null;
        }
      }
      if (curStart !== null) silences.push([curStart, clip.duration]);

      // Construir segmentos hablados (complemento de silencios)
      const speech = [];
      let cursor = 0;
      for (const [s0, s1] of silences) {
        const segStart = Math.max(0, cursor);
        const segEnd = Math.min(clip.duration, s0 + pad);
        if (segEnd - segStart >= 0.15) {
          speech.push([segStart, segEnd]);
        }
        cursor = Math.max(cursor, s1 - pad);
      }
      if (clip.duration - cursor >= 0.15) {
        speech.push([cursor, clip.duration]);
      }

      if (speech.length <= 1) {
        return { segmentsCreated: 1, removedSeconds: 0, message: 'No se encontraron silencios significativos.' };
      }

      let timelineCursor = clip.start;
      const newClips = speech.map(([s0, s1], i) => {
        const dur = Math.round((s1 - s0) * 100) / 100;
        const next = {
          ...clip,
          id: i === 0 ? clip.id : `${clip.id}_sp_${i}_${crypto.randomBytes(2).toString('hex')}`,
          start: Math.round(timelineCursor * 100) / 100,
          duration: dur,
          offset: Math.round(((clip.offset || 0) + s0) * 100) / 100,
          transition: null
        };
        timelineCursor += dur;
        return next;
      });

      const oldDur = clip.duration;
      const newDur = Math.round((timelineCursor - clip.start) * 100) / 100;
      targetTrack.clips.splice(targetIdx, 1, ...newClips);
      saveProject(proj);
      return {
        segmentsCreated: newClips.length,
        oldDuration: oldDur,
        newDuration: newDur,
        removedSeconds: Math.round((oldDur - newDur) * 100) / 100
      };
    }

    case 'cortex_list_effects': {
      return {
        filters: FILTER_PRESETS.map((f) => ({ id: f.id, name: f.name })),
        transitions: TRANSITIONS.map((t) => ({ id: t.id, name: t.name })),
        textPresets: TEXT_PRESETS.map((p) => ({ id: p.id, name: p.name })),
        subtitleThemes: SUBTITLE_THEMES.map((s) => ({ id: s.id, name: s.name })),
        subtitleBgModes: SUBTITLE_BG_MODES.map((b) => ({ id: b.id, name: b.name })),
        inOutAnimations: ANIMATION_LIST.map((a) => ({ id: a.id, name: a.name })),
        continuousAnimations: CONTINUOUS_ANIMATION_LIST.map((a) => ({ id: a.id, name: a.name }))
      };
    }

    default:
      throw new Error(`Herramienta desconocida: ${name}`);
  }
}

// --- Loop MCP JSON-RPC 2.0 sobre stdio (soporta líneas JSON y Content-Length) ---

process.stdout.on('error', (err) => {
  if (err && err.code === 'EPIPE') process.exit(0);
});

function sendResponse(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return;
  }

  try {
    if (method === 'initialize') {
      sendResponse({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO
        }
      });
      return;
    }

    if (method === 'ping') {
      sendResponse({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      sendResponse({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }

    if (method === 'tools/call') {
      const data = handleToolCall(params?.name, params?.arguments || {});
      sendResponse({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
        }
      });
      return;
    }

    if (id !== undefined) {
      sendResponse({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` }
      });
    }
  } catch (err) {
    if (id !== undefined) {
      sendResponse({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: `Error: ${err.message || String(err)}` }]
        }
      });
    }
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  while (true) {
    // Soporte para framing Content-Length (LSP/MCP) o NDJSON línea por línea
    const trimmedStart = buffer.trimStart();
    if (trimmedStart.startsWith('Content-Length:')) {
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) break;
      const header = buffer.slice(0, headerEnd);
      const m = header.match(/Content-Length:\s*(\d+)/i);
      const len = m ? Number(m[1]) : 0;
      const bodyStart = headerEnd + 4;
      if (Buffer.byteLength(buffer.slice(bodyStart), 'utf8') < len) break;
      const rawBody = buffer.slice(bodyStart, bodyStart + len);
      buffer = buffer.slice(bodyStart + len);
      try {
        handleMessage(JSON.parse(rawBody));
      } catch {
        // ignore malformed frame
      }
      continue;
    }

    const nl = buffer.indexOf('\n');
    if (nl === -1) break;
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    try {
      handleMessage(JSON.parse(line));
    } catch {
      // ignore invalid JSON line
    }
  }
});
