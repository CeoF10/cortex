#!/usr/bin/env node
/**
 * Suite completa de verificación de Cortex (Tauri/Rust + React + ESLint + UI Smoke Tests).
 * Uso: npm run check
 */
import fs from 'fs';
import path from 'path';
import assert from 'assert/strict';
import { execFileSync } from 'child_process';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { createServer } from 'vite';

const root = path.resolve(import.meta.dirname, '..');

let passed = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`  [PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`  [FAIL] ${name}: ${err.message}`);
    process.exitCode = 1;
  }
}

console.log('\nVerificando seguridad, Rust/Tauri, ESLint, UI y build de Cortex...\n');

// 1. ESLint estático (previene errores TDZ, hooks mal usados, variables no definidas)
await check('ESLint (0 errores en src/ y shared/)', () => {
  const eslintBin = path.join(root, 'node_modules/.bin', process.platform === 'win32' ? 'eslint.cmd' : 'eslint');
  execFileSync(eslintBin, ['src', 'shared'], { cwd: root, stdio: 'pipe' });
});

// 2. Seguridad y configuración de Tauri v2 (Rust)
const tauriConf = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
const capabilities = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri/capabilities/default.json'), 'utf8'));
const rustSec = fs.readFileSync(path.join(root, 'src-tauri/src/security.rs'), 'utf8');
const rustExport = fs.readFileSync(path.join(root, 'src-tauri/src/ffmpeg_export.rs'), 'utf8');

await check('Tauri v2 CSP estricta y permisos mínimos (capabilities)', () => {
  const csp = tauriConf.app?.security?.csp || '';
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /base-uri 'none'/);
  assert.match(csp, /media:/);
  assert.doesNotMatch(csp, /unsafe-eval/);
  assert.ok(Array.isArray(capabilities.permissions));
  assert.ok(capabilities.permissions.includes('core:window:allow-set-fullscreen'));
});

await check('Backend Rust con validación estricta de rutas y ventanas ocultas en Windows', () => {
  assert.match(rustSec, /resolve_allowed_media_file/);
  assert.match(rustSec, /CREATE_NO_WINDOW/);
  assert.match(rustSec, /parse_http_range/);
  assert.match(rustExport, /escape_ffmpeg_filter_path/);
  assert.match(rustExport, /sanitize_ass_text/);
});

await check('Pruebas unitarias de Rust (cargo test --offline)', () => {
  execFileSync('cargo', ['test', '--offline', '--manifest-path', path.join(root, 'src-tauri/Cargo.toml')], {
    cwd: root,
    stdio: 'pipe'
  });
});

// 3. Seguridad y portabilidad de Python transcribe.py
const pySrc = fs.readFileSync(path.join(root, 'python/transcribe.py'), 'utf8');
await check('Python usa tempfile seguro (sin /tmp/ hardcodeado, compatible con Windows)', () => {
  assert.doesNotMatch(pySrc, /\/tmp\//);
  assert.match(pySrc, /tempfile\.mkstemp/);
  assert.match(pySrc, /CREATE_NO_WINDOW/);
});

await check('Sintaxis de python/transcribe.py válida', () => {
  const pyCmd = process.platform === 'win32' ? 'python' : 'python3';
  execFileSync(pyCmd, ['-m', 'py_compile', path.join(root, 'python/transcribe.py')], { stdio: 'pipe' });
});

// 4. Motor compartido de efectos y normalización de URLs
const effects = await import(path.join(root, 'shared/effects.mjs'));
const mediaUrl = await import(path.join(root, 'src/utils/mediaUrl.js'));

await check('Motor compartido de filtros y transiciones operativo', () => {
  assert.ok(effects.FILTER_PRESETS.length >= 20);
  assert.ok(effects.TRANSITIONS.length >= 20);
  const p = effects.getClipFilterParams({ filterId: 'cinema', brightness: 1.1 });
  assert.ok(effects.buildCssFilter(p).includes('brightness'));
  assert.ok(effects.buildFfmpegFilterChain(p).length > 0);
});

await check('Normalización de URLs multimedia para Linux y Windows', () => {
  const lin = mediaUrl.normalizeMediaUrl('', '/home/user/mi video #1.mp4');
  assert.equal(lin, 'media://local/?path=%2Fhome%2Fuser%2Fmi%20video%20%231.mp4');
  const win = mediaUrl.normalizeMediaUrl('', 'C:\\Users\\Ana\\Videos\\clip 1.mp4');
  assert.equal(win, 'media://local/?path=C%3A%5CUsers%5CAna%5CVideos%5Cclip%201.mp4');
  const legacyFile = mediaUrl.normalizeMediaUrl('file:///home/user/clip.mp4');
  assert.equal(legacyFile, 'media://local/?path=%2Fhome%2Fuser%2Fclip.mp4');
});

// 5. Pruebas automáticas de renderizado de todos los componentes React (detecta crashes al instante)
await check('Renderizado completo de componentes UI (Inicio, Editor, 5 pestañas, Propiedades, Timeline, Modales)', async () => {
  globalThis.localStorage = { getItem: () => null, setItem: () => {} };
  globalThis.window = { addEventListener: () => {}, removeEventListener: () => {} };
  globalThis.document = {
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: () => ({ getContext: () => null })
  };

  const server = await createServer({
    root,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error'
  });

  try {
    const noop = () => {};
    const sampleTracks = [
      { id: 't1', name: 'Pista 1', clips: [{ id: 'c1', type: 'video', name: 'demo.mp4', start: 0, duration: 5 }] },
      { id: 't2', name: 'Pista 2', clips: [{ id: 'c2', type: 'text', text: 'Hola mundo', start: 0, duration: 2, isSubtitle: true }] }
    ];

    const views = [
      ['App', '/src/App.jsx', {}],
      ['HomeScreen', '/src/components/HomeScreen.jsx', { projects: [], onNewProject: noop, onOpenProject: noop, onDeleteProject: noop, onDuplicateProject: noop }],
      ['Navbar', '/src/components/Navbar.jsx', { projectName: 'Demo', setProjectName: noop, currentTime: 0, totalDuration: 10, aspectRatio: '16:9', setAspectRatio: noop, onOpenAutoSubtitles: noop, onOpenExport: noop, onGoHome: noop }],
      ['CanvasPlayer', '/src/components/CanvasPlayer.jsx', { currentTime: 0, setCurrentTime: noop, totalDuration: 10, isPlaying: false, setIsPlaying: noop, aspectRatio: '16:9', tracks: sampleTracks }],
      ['Timeline', '/src/components/Timeline.jsx', { currentTime: 0, setCurrentTime: noop, totalDuration: 10, tracks: sampleTracks, setTracks: noop, selectedClipId: 'c1', setSelectedClipId: noop, zoom: 60, setZoom: noop, isPlaying: false }],
      ['AutoSubtitleModal', '/src/components/AutoSubtitleModal.jsx', { isOpen: true, onClose: noop, mediaPool: [], onApplySubtitles: noop }],
      ['ExportModal', '/src/components/ExportModal.jsx', { isOpen: true, onClose: noop, totalDuration: 10, aspectRatio: '16:9', tracks: sampleTracks }]
    ];

    for (const [name, modPath, props] of views) {
      const mod = await server.ssrLoadModule(modPath);
      const html = renderToString(React.createElement(mod.default, props));
      assert.ok(html.length > 50, `${name} renderizó vacío`);
    }

    const MediaPanel = (await server.ssrLoadModule('/src/components/MediaPanel.jsx')).default;
    for (const tab of ['media', 'text', 'subtitles', 'filters', 'transitions']) {
      const html = renderToString(React.createElement(MediaPanel, {
        activeTab: tab,
        setActiveTab: noop,
        mediaPool: [{ id: 'm1', name: 'demo.mp4', type: 'video', duration: 5 }],
        onImportFiles: noop,
        onAddMediaToTimeline: noop,
        onAddTextToTimeline: noop,
        onDeleteMedia: noop,
        subtitles: [{ id: 's1', text: 'Hola', start: 0, duration: 2, isSubtitle: true }],
        onOpenAutoSubtitles: noop,
        onSelectSubtitle: noop,
        onApplySubtitleTheme: noop,
        activeThemeId: 'theme_blue_electric'
      }));
      assert.ok(html.length > 50, `MediaPanel(${tab}) renderizó vacío`);
    }

    const PropertiesPanel = (await server.ssrLoadModule('/src/components/PropertiesPanel.jsx')).default;
    for (const clip of [
      { id: 'c1', type: 'video', name: 'v.mp4', start: 0, duration: 5 },
      { id: 'c2', type: 'image', name: 'i.png', start: 0, duration: 3 },
      { id: 'c3', type: 'text', text: 'Hola', start: 0, duration: 2, isSubtitle: true },
      { id: 'c4', type: 'audio', name: 'a.mp3', start: 0, duration: 4, volume: 0, muted: true },
      { id: 'c5', type: 'filter', name: 'Cine', filterId: 'cinema', filterIntensity: 1, start: 0, duration: 5 }
    ]) {
      const html = renderToString(React.createElement(PropertiesPanel, {
        selectedClipId: clip.id,
        tracks: [{ id: 't1', name: 'Pista 1', clips: [clip] }],
        setTracks: noop,
        totalDuration: 10,
        aspectRatio: '16:9'
      }));
      assert.ok(html.length > 50, `PropertiesPanel(${clip.type}) renderizó vacío`);
    }
  } finally {
    await server.close();
  }
});

// 6. Build de producción y configuración custom-protocol
await check('Build de producción dist/index.html y soporte custom-protocol en Cargo.toml', () => {
  const distHtml = path.join(root, 'dist/index.html');
  assert.ok(fs.existsSync(distHtml), 'Falta dist/index.html — ejecuta npm run build');
  const html = fs.readFileSync(distHtml, 'utf8');
  assert.match(html, /<div id="root"><\/div>/);
  const cargoToml = fs.readFileSync(path.join(root, 'src-tauri/Cargo.toml'), 'utf8');
  assert.match(cargoToml, /custom-protocol\s*=\s*\["tauri\/custom-protocol"\]/);
});

// 7. Assets y scripts presentes
await check('Assets limpios y lanzadores Linux/Windows presentes', () => {
  for (const rel of [
    'start.sh',
    'start.bat',
    'start.vbs',
    'assets/hero-sunset.jpg',
    'assets/card-horizontal.jpg',
    'assets/card-vertical.jpg',
    'src-tauri/Cargo.toml',
    'src-tauri/tauri.conf.json'
  ]) {
    assert.ok(fs.existsSync(path.join(root, rel)), `Falta ${rel}`);
  }
});

if (process.exitCode) {
  console.error(`\nAlgunas verificaciones fallaron (${passed} aprobadas).\n`);
} else {
  console.log(`\nTodas las verificaciones aprobaron (${passed}/${passed}).\n`);
}
