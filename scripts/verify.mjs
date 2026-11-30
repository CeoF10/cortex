#!/usr/bin/env node
/**
 * Suite de verificación de seguridad, portabilidad (Windows/Linux) e integridad de Cortex.
 * Uso: npm run check
 */
import fs from 'fs';
import path from 'path';
import assert from 'assert/strict';
import { execFileSync } from 'child_process';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`  [PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`  [FAIL] ${name}: ${err.message}`);
    process.exitCode = 1;
  }
}

console.log('\nVerificando seguridad, portabilidad y build de Cortex...\n');

// 1. Seguridad de Electron main.cjs
const mainSrc = fs.readFileSync(path.join(root, 'electron/main.cjs'), 'utf8');
check('Electron webSecurity habilitado (true)', () => {
  assert.match(mainSrc, /webSecurity:\s*true/);
  assert.doesNotMatch(mainSrc, /webSecurity:\s*false/);
});
check('Electron contextIsolation, sandbox y nodeIntegration seguros', () => {
  assert.match(mainSrc, /contextIsolation:\s*true/);
  assert.match(mainSrc, /sandbox:\s*true/);
  assert.match(mainSrc, /nodeIntegration:\s*false/);
  assert.match(mainSrc, /webviewTag:\s*false/);
  assert.match(mainSrc, /allowRunningInsecureContent:\s*false/);
});
check('Permisos web bloqueados y protección web-contents-created', () => {
  assert.match(mainSrc, /setPermissionRequestHandler/);
  assert.match(mainSrc, /will-attach-webview/);
  assert.match(mainSrc, /will-navigate/);
});
check('Protocolo media:// seguro con CORS y soporte Windows/Linux', () => {
  assert.match(mainSrc, /corsEnabled:\s*true/);
  assert.doesNotMatch(mainSrc, /bypassCSP:\s*true/);
  assert.match(mainSrc, /resolveAllowedMediaFile/);
  assert.match(mainSrc, /Scripts', 'python\.exe'/);
});

// 2. Seguridad y portabilidad de ffmpeg_export.cjs
const ffSrc = fs.readFileSync(path.join(root, 'electron/ffmpeg_export.cjs'), 'utf8');
const ffMod = require(path.join(root, 'electron/ffmpeg_export.cjs'));

check('Sin execSync ni 2>/dev/null (compatible con Windows)', () => {
  assert.doesNotMatch(ffSrc, /\bexecSync\b/);
  assert.doesNotMatch(ffSrc, /2>\/dev\/null/);
  assert.match(ffSrc, /windowsHide:\s*true/);
});

check('Sanitización ASS contra inyecciones (fuentes, colores, texto y rutas Windows)', () => {
  assert.equal(ffMod.cleanFontName("Montserrat\nStyle: Evil,0"), 'Montserrat');
  assert.equal(ffMod.cleanFontName("'Bebas Neue', Impact, sans-serif"), 'Bebas Neue');
  assert.equal(ffMod.colorToAss('#ZZZZZZ'), '&H00FFFFFF&');
  assert.equal(ffMod.colorToAss('#00E5FF'), '&H00FFE500&');
  assert.equal(ffMod.sanitizeAssText('Hola {\\b1}mundo\nnext', false), 'Hola (/b1)mundo next');
  assert.equal(ffMod.sanitizeAssText('Linea 1\nLinea 2', true), 'Linea 1\\NLinea 2');
  const winEsc = ffMod.escapeFfmpegFilterPath("C:\\Users\\O'Brien\\AppData\\temp.ass");
  assert.ok(!winEsc.includes('\\U'), 'No debe quedar barra invertida sin escapar');
  assert.ok(winEsc.includes('C\\:/Users/'), 'Debe escapar dos puntos de unidad Windows');
  assert.ok(winEsc.includes("\\\\'"), 'Debe escapar comillas simples en ruta');
});

// 3. Seguridad y portabilidad de Python transcribe.py
const pySrc = fs.readFileSync(path.join(root, 'python/transcribe.py'), 'utf8');
check('Python usa tempfile seguro (sin /tmp/ hardcodeado, compatible con Windows)', () => {
  assert.doesNotMatch(pySrc, /\/tmp\//);
  assert.match(pySrc, /tempfile\.mkstemp/);
  assert.match(pySrc, /CREATE_NO_WINDOW/);
});

check('Sintaxis de python/transcribe.py válida', () => {
  const pyCmd = process.platform === 'win32' ? 'python' : 'python3';
  execFileSync(pyCmd, ['-m', 'py_compile', path.join(root, 'python/transcribe.py')], { stdio: 'pipe' });
});

// 4. Módulo compartido de efectos y utilidades URL
const effects = await import(path.join(root, 'shared/effects.mjs'));
const mediaUrl = await import(path.join(root, 'src/utils/mediaUrl.js'));

check('Motor compartido de filtros y transiciones operativo', () => {
  assert.ok(effects.FILTER_PRESETS.length >= 20);
  assert.ok(effects.TRANSITIONS.length >= 20);
  const p = effects.getClipFilterParams({ filterId: 'cinema', brightness: 1.1 });
  assert.ok(effects.buildCssFilter(p).includes('brightness'));
  assert.ok(effects.buildFfmpegFilterChain(p).length > 0);
});

check('Normalización de URLs multimedia para Linux y Windows', () => {
  const lin = mediaUrl.normalizeMediaUrl('', '/home/user/mi video #1.mp4');
  assert.equal(lin, 'media://local/?path=%2Fhome%2Fuser%2Fmi%20video%20%231.mp4');
  const win = mediaUrl.normalizeMediaUrl('', 'C:\\Users\\Ana\\Videos\\clip 1.mp4');
  assert.equal(win, 'media://local/?path=C%3A%5CUsers%5CAna%5CVideos%5Cclip%201.mp4');
  const legacyFile = mediaUrl.normalizeMediaUrl('file:///home/user/clip.mp4');
  assert.equal(legacyFile, 'media://local/?path=%2Fhome%2Fuser%2Fclip.mp4');
});

// 5. Build de producción y CSP
check('Build de producción dist/index.html con CSP estricta', () => {
  const distHtml = path.join(root, 'dist/index.html');
  assert.ok(fs.existsSync(distHtml), 'Falta dist/index.html — ejecuta npm run build');
  const html = fs.readFileSync(distHtml, 'utf8');
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /object-src 'none'/);
  assert.doesNotMatch(html, /media-src[^;]*https:/);
});

// 6. Instaladores presentes
check('Scripts de instalación y lanzamiento para Linux y Windows presentes', () => {
  for (const rel of ['start.sh', 'start.bat', 'start.vbs', 'scripts/install-linux.sh', 'scripts/install-windows.ps1']) {
    assert.ok(fs.existsSync(path.join(root, rel)), `Falta ${rel}`);
  }
});

if (process.exitCode) {
  console.error(`\nAlgunas verificaciones fallaron (${passed} aprobadas).\n`);
} else {
  console.log(`\nTodas las verificaciones aprobaron (${passed}/${passed}).\n`);
}
