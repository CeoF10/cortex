/**
 * Definición única de filtros y transiciones, compartida por la vista previa (canvas)
 * y la exportación (FFmpeg) para que lo que se ve sea exactamente lo que se exporta.
 *
 * Cada filtro se describe con parámetros que tienen equivalente exacto en ambos motores:
 *   brightness, contrast, saturate, sepia, grayscale, hue, invert  -> CSS filter / lutrgb + colorchannelmixer
 *   blur                                                          -> CSS blur / gblur
 *   vignette                                                      -> degradado radial cos^4 / filtro vignette
 */

export const IDENTITY_FILTER = Object.freeze({
  brightness: 1,
  contrast: 1,
  saturate: 1,
  sepia: 0,
  grayscale: 0,
  hue: 0,
  invert: 0,
  blur: 0,
  vignette: 0
});

export const FILTER_PRESETS = [
  { id: 'none', name: 'Original', params: {} },
  { id: 'vivid', name: 'Vívido', params: { contrast: 1.14, saturate: 1.38 } },
  { id: 'hdr', name: 'HDR Nítido', params: { brightness: 1.04, contrast: 1.24, saturate: 1.3 } },
  { id: 'gaming', name: 'Gamer RGB', params: { brightness: 1.03, contrast: 1.2, saturate: 1.52 } },
  { id: 'cinema', name: 'Cine', params: { contrast: 1.18, saturate: 1.12, sepia: 0.14, hue: -6, vignette: 0.36 } },
  { id: 'tealorange', name: 'Teal & Orange', params: { contrast: 1.22, saturate: 1.26, sepia: 0.16, hue: -10, vignette: 0.32 } },
  { id: 'golden', name: 'Hora Dorada', params: { brightness: 1.06, contrast: 1.06, saturate: 1.24, sepia: 0.28, hue: -8 } },
  { id: 'warm', name: 'Cálido', params: { brightness: 1.04, contrast: 1.04, saturate: 1.18, sepia: 0.22, hue: -8 } },
  { id: 'cool', name: 'Frío', params: { brightness: 1.02, contrast: 1.08, saturate: 0.92, hue: 14 } },
  { id: 'cyberpunk', name: 'Cyberpunk', params: { brightness: 0.96, contrast: 1.3, saturate: 1.55, hue: -26, vignette: 0.42 } },
  { id: 'tokyo', name: 'Noche Tokio', params: { brightness: 0.92, contrast: 1.28, saturate: 1.22, hue: 24, vignette: 0.48 } },
  { id: 'anime', name: 'Anime Vivo', params: { brightness: 1.08, contrast: 1.14, saturate: 1.48 } },
  { id: 'bw', name: 'B/N', params: { grayscale: 1, contrast: 1.12 } },
  { id: 'noir', name: 'Noir', params: { brightness: 0.9, contrast: 1.48, grayscale: 1, vignette: 0.58 } },
  { id: 'darkmoody', name: 'Oscuro Moody', params: { brightness: 0.86, contrast: 1.36, saturate: 0.68, vignette: 0.6 } },
  { id: 'horror', name: 'Terror', params: { brightness: 0.82, contrast: 1.48, saturate: 0.42, sepia: 0.18, hue: 18, vignette: 0.7 } },
  { id: 'sepia', name: 'Sepia', params: { contrast: 1.06, sepia: 0.82 } },
  { id: 'vintage', name: 'Vintage', params: { brightness: 1.04, contrast: 0.92, saturate: 0.82, sepia: 0.36, vignette: 0.44 } },
  { id: 'polaroid', name: 'Polaroid', params: { brightness: 1.07, contrast: 0.95, saturate: 0.92, sepia: 0.26, vignette: 0.26 } },
  { id: 'vhs', name: 'VHS 90s', params: { brightness: 1.05, contrast: 0.9, saturate: 1.12, sepia: 0.28, hue: -12, blur: 0.6, vignette: 0.42 } },
  { id: 'matte', name: 'Mate Editorial', params: { brightness: 1.08, contrast: 0.85, saturate: 0.84 } },
  { id: 'faded', name: 'Desvanecido', params: { brightness: 1.1, contrast: 0.82, saturate: 0.76 } },
  { id: 'dramatic', name: 'Dramático', params: { brightness: 0.94, contrast: 1.42, saturate: 0.86, vignette: 0.48 } },
  { id: 'sunset', name: 'Atardecer', params: { brightness: 1.04, contrast: 1.12, saturate: 1.38, sepia: 0.3, hue: -16 } },
  { id: 'ocean', name: 'Océano', params: { brightness: 0.98, contrast: 1.14, saturate: 1.18, hue: 22, vignette: 0.2 } },
  { id: 'emerald', name: 'Esmeralda', params: { brightness: 0.98, contrast: 1.16, saturate: 1.18, hue: 20, vignette: 0.24 } },
  { id: 'crimson', name: 'Carmesí', params: { brightness: 0.95, contrast: 1.26, saturate: 1.32, sepia: 0.16, hue: -22, vignette: 0.38 } },
  { id: 'neon', name: 'Neón', params: { brightness: 1.02, contrast: 1.24, saturate: 1.65, hue: -14 } },
  { id: 'pastel', name: 'Pastel', params: { brightness: 1.12, contrast: 0.88, saturate: 0.72 } },
  { id: 'retro80', name: 'Retro 80s', params: { brightness: 1.03, contrast: 1.16, saturate: 1.38, sepia: 0.18, hue: -24, vignette: 0.32 } },
  { id: 'forest', name: 'Bosque', params: { brightness: 0.97, contrast: 1.14, saturate: 1.12, sepia: 0.14, hue: 18, vignette: 0.25 } },
  { id: 'winter', name: 'Invierno', params: { brightness: 1.08, contrast: 1.05, saturate: 0.62, hue: 16 } },
  { id: 'negative', name: 'Negativo', params: { invert: 1 } },
  { id: 'dreamy', name: 'Sueño', params: { brightness: 1.1, contrast: 0.92, saturate: 1.1, blur: 1.4 } },
  { id: 'film', name: 'Película', params: { contrast: 1.12, saturate: 1.15, sepia: 0.2, hue: -5, vignette: 0.28 } }
];

const PRESET_BY_ID = new Map(FILTER_PRESETS.map((p) => [p.id, p]));

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const num = (v, fallback) => (typeof v === 'number' && isFinite(v) ? v : fallback);

/**
 * Parámetros finales de un clip: preset (escalado por su intensidad) combinado con los ajustes manuales.
 */
export function getClipFilterParams(clip) {
  const preset = PRESET_BY_ID.get(clip?.filterId) || PRESET_BY_ID.get('none');
  const k = clamp(num(clip?.filterIntensity, 1), 0, 1);
  const p = { ...IDENTITY_FILTER };
  for (const key of Object.keys(preset.params)) {
    p[key] = IDENTITY_FILTER[key] + (preset.params[key] - IDENTITY_FILTER[key]) * k;
  }

  p.brightness *= num(clip?.brightness, 1);
  p.contrast *= num(clip?.contrast, 1);
  p.saturate *= num(clip?.saturate, 1);
  p.hue += num(clip?.hue, 0);
  p.blur += num(clip?.blur, 0);
  p.vignette = clamp(p.vignette + num(clip?.vignette, 0), 0, 1);
  p.invert = p.invert >= 0.5 ? 1 : 0;
  return p;
}

/**
 * Cadena CSS para ctx.filter. El orden coincide con la cadena FFmpeg de buildFfmpegFilterChain.
 * `blurScale` permite reducir el desenfoque en miniaturas pequeñas.
 */
export function buildCssFilter(p, blurScale = 1) {
  const parts = [];
  if (Math.abs(p.brightness - 1) > 0.001) parts.push(`brightness(${p.brightness.toFixed(3)})`);
  if (Math.abs(p.contrast - 1) > 0.001) parts.push(`contrast(${p.contrast.toFixed(3)})`);
  if (Math.abs(p.saturate - 1) > 0.001) parts.push(`saturate(${p.saturate.toFixed(3)})`);
  if (p.sepia > 0.001) parts.push(`sepia(${p.sepia.toFixed(3)})`);
  if (p.grayscale > 0.001) parts.push(`grayscale(${p.grayscale.toFixed(3)})`);
  if (Math.abs(p.hue % 360) > 0.01) parts.push(`hue-rotate(${p.hue.toFixed(2)}deg)`);
  if (p.invert) parts.push('invert(1)');
  if (p.blur > 0.01) parts.push(`blur(${(p.blur * blurScale).toFixed(2)}px)`);
  return parts.length ? parts.join(' ') : 'none';
}

// --- Matrices de color idénticas a la especificación CSS Filter Effects ---

function saturateMatrix(s) {
  return [
    0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s
  ];
}

function sepiaMatrix(a) {
  const k = 1 - clamp(a, 0, 1);
  return [
    0.393 + 0.607 * k, 0.769 - 0.769 * k, 0.189 - 0.189 * k,
    0.349 - 0.349 * k, 0.686 + 0.314 * k, 0.168 - 0.168 * k,
    0.272 - 0.272 * k, 0.534 - 0.534 * k, 0.131 + 0.869 * k
  ];
}

function grayscaleMatrix(a) {
  const k = 1 - clamp(a, 0, 1);
  return [
    0.2126 + 0.7874 * k, 0.7152 - 0.7152 * k, 0.0722 - 0.0722 * k,
    0.2126 - 0.2126 * k, 0.7152 + 0.2848 * k, 0.0722 - 0.0722 * k,
    0.2126 - 0.2126 * k, 0.7152 - 0.7152 * k, 0.0722 + 0.9278 * k
  ];
}

function hueMatrix(deg) {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [
    0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
    0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283,
    0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072
  ];
}

/**
 * Filtros FFmpeg equivalentes (el stream debe estar en formato rgba).
 * `scaleFactor` ajusta el desenfoque cuando la exportación no está a la resolución de la vista previa.
 */
export function buildFfmpegFilterChain(p, scaleFactor = 1) {
  const chain = [];
  const hasBright = Math.abs(p.brightness - 1) > 0.001;
  const hasContrast = Math.abs(p.contrast - 1) > 0.001;

  if (hasBright || hasContrast) {
    // CSS: brillo (multiplicar) y luego contraste ((x-0.5)*c+0.5), con recorte tras cada paso
    const b = p.brightness.toFixed(4);
    const c = p.contrast.toFixed(4);
    const expr = `clip((clip(val*${b}\\,0\\,255)-128)*${c}+128\\,0\\,255)`;
    chain.push(`lutrgb=r='${expr}':g='${expr}':b='${expr}'`);
  }

  // Un colorchannelmixer por paso: igual que CSS, cada función recorta a 0..255 antes de la siguiente
  // (multiplicar las matrices sin recortar se desvía mucho con saturación alta + tono).
  const f = (v) => v.toFixed(5);
  const pushMatrix = (m) => {
    chain.push(
      `colorchannelmixer=rr=${f(m[0])}:rg=${f(m[1])}:rb=${f(m[2])}:gr=${f(m[3])}:gg=${f(m[4])}:gb=${f(m[5])}:br=${f(m[6])}:bg=${f(m[7])}:bb=${f(m[8])}`
    );
  };
  if (Math.abs(p.saturate - 1) > 0.001) pushMatrix(saturateMatrix(p.saturate));
  if (p.sepia > 0.001) pushMatrix(sepiaMatrix(p.sepia));
  if (p.grayscale > 0.001) pushMatrix(grayscaleMatrix(p.grayscale));
  if (Math.abs(p.hue % 360) > 0.01) pushMatrix(hueMatrix(p.hue));

  if (p.invert) chain.push('negate');
  if (p.blur > 0.01) chain.push(`gblur=sigma=${(p.blur * scaleFactor).toFixed(2)}`);
  if (p.vignette > 0.001) chain.push(`vignette=angle=${vignetteAngle(p.vignette).toFixed(4)}`);
  return chain;
}

// Intensidad de viñeta 0..1 -> ángulo del filtro vignette de FFmpeg (0..PI/3)
export function vignetteAngle(amount) {
  return clamp(amount, 0, 1) * (Math.PI / 3);
}

/**
 * Oscurecimiento de la viñeta a una distancia normalizada r (0 centro, 1 esquina).
 * Es la misma curva que usa FFmpeg: factor = cos(ángulo · r)^4.
 */
export function vignetteDarkness(amount, r) {
  const f = Math.pow(Math.cos(vignetteAngle(amount) * clamp(r, 0, 1)), 4);
  return 1 - f;
}

// --- Transiciones ---
// `xfade` es el nombre de la transición en el filtro xfade de FFmpeg.

export const TRANSITIONS = [
  { id: 'fade', name: 'Fundido', xfade: 'fade' },
  { id: 'fadeblack', name: 'Fundido a negro', xfade: 'fadeblack' },
  { id: 'fadewhite', name: 'Fundido a blanco', xfade: 'fadewhite' },
  { id: 'dissolve', name: 'Disolver', xfade: 'dissolve' },
  { id: 'hblur', name: 'Desenfoque', xfade: 'hblur' },
  { id: 'zoomin', name: 'Zoom', xfade: 'zoomin' },
  { id: 'smoothleft', name: 'Suave izquierda', xfade: 'smoothleft' },
  { id: 'smoothright', name: 'Suave derecha', xfade: 'smoothright' },
  { id: 'smoothup', name: 'Suave arriba', xfade: 'smoothup' },
  { id: 'smoothdown', name: 'Suave abajo', xfade: 'smoothdown' },
  { id: 'wipeleft', name: 'Barrido izquierda', xfade: 'wipeleft' },
  { id: 'wiperight', name: 'Barrido derecha', xfade: 'wiperight' },
  { id: 'wipeup', name: 'Barrido arriba', xfade: 'wipeup' },
  { id: 'wipedown', name: 'Barrido abajo', xfade: 'wipedown' },
  { id: 'slideleft', name: 'Empujar izquierda', xfade: 'slideleft' },
  { id: 'slideright', name: 'Empujar derecha', xfade: 'slideright' },
  { id: 'slideup', name: 'Empujar arriba', xfade: 'slideup' },
  { id: 'slidedown', name: 'Empujar abajo', xfade: 'slidedown' },
  { id: 'diagtl', name: 'Diagonal sup. izq.', xfade: 'diagtl' },
  { id: 'diagtr', name: 'Diagonal sup. der.', xfade: 'diagtr' },
  { id: 'diagbl', name: 'Diagonal inf. izq.', xfade: 'diagbl' },
  { id: 'diagbr', name: 'Diagonal inf. der.', xfade: 'diagbr' },
  { id: 'circleopen', name: 'Círculo abrir', xfade: 'circleopen' },
  { id: 'circleclose', name: 'Círculo cerrar', xfade: 'circleclose' },
  { id: 'horzopen', name: 'Apertura horizontal', xfade: 'horzopen' },
  { id: 'horzclose', name: 'Cierre horizontal', xfade: 'horzclose' },
  { id: 'vertopen', name: 'Apertura vertical', xfade: 'vertopen' },
  { id: 'vertclose', name: 'Cierre vertical', xfade: 'vertclose' },
  { id: 'radial', name: 'Reloj', xfade: 'radial' },
  { id: 'pixelize', name: 'Pixelar', xfade: 'pixelize' },
  { id: 'squeeze', name: 'Comprimir horiz.', xfade: 'squeezeh' },
  { id: 'squeezev', name: 'Comprimir vert.', xfade: 'squeezev' }
];

export const TRANSITION_BY_ID = new Map(TRANSITIONS.map((t) => [t.id, t]));

export const DEFAULT_TRANSITION_DURATION = 0.8;
export const MAX_TRANSITION_DURATION = 3;
const ADJACENT_EPSILON = 0.05;

export function isTransitionableClip(clip) {
  return clip && (clip.type === 'video' || clip.type === 'image');
}

/**
 * Pares de clips consecutivos de una pista que tienen transición.
 * La transición se guarda en el clip entrante (clip.transition = { type, duration }) y solo es válida
 * si el clip anterior de la misma pista termina justo donde empieza éste.
 * La duración se reparte a ambos lados del corte, así que la línea de tiempo no cambia.
 */
export function getTrackTransitions(track) {
  const clips = (track?.clips || []).filter(isTransitionableClip).slice().sort((a, b) => a.start - b.start);
  const pairs = [];
  for (let i = 1; i < clips.length; i++) {
    const to = clips[i];
    const from = clips[i - 1];
    if (!to.transition || !TRANSITION_BY_ID.has(to.transition.type)) continue;
    const cut = to.start;
    if (Math.abs(from.start + from.duration - cut) > ADJACENT_EPSILON) continue;
    const duration = clamp(
      num(to.transition.duration, DEFAULT_TRANSITION_DURATION),
      0.1,
      Math.min(MAX_TRANSITION_DURATION, from.duration, to.duration)
    );
    pairs.push({ from, to, cut, duration, type: to.transition.type });
  }
  return pairs;
}

/**
 * Todos los cortes válidos entre dos clips visuales consecutivos de una pista
 * donde se puede soltar una transición (permite cerrar pequeños huecos <= maxGap al soltar).
 */
export function getTrackCutPoints(track, maxGap = 0.5) {
  const clips = (track?.clips || []).filter(isTransitionableClip).slice().sort((a, b) => a.start - b.start);
  const cuts = [];
  for (let i = 1; i < clips.length; i++) {
    const prev = clips[i - 1];
    const to = clips[i];
    const prevEnd = Math.round((prev.start + prev.duration) * 100) / 100;
    const gap = to.start - prevEnd;
    if (gap < -ADJACENT_EPSILON || gap > maxGap) continue;
    cuts.push({
      from: prev,
      to,
      cut: to.start,
      snapStart: prevEnd,
      needsSnap: Math.abs(gap) > ADJACENT_EPSILON,
      hasTransition: Boolean(to.transition && TRANSITION_BY_ID.has(to.transition.type))
    });
  }
  return cuts;
}

/**
 * Clip anterior adyacente (misma pista) al que se puede encadenar una transición.
 */
export function findPreviousAdjacentClip(track, clip) {
  if (!isTransitionableClip(clip)) return null;
  let best = null;
  for (const c of track?.clips || []) {
    if (c.id === clip.id || !isTransitionableClip(c)) continue;
    if (Math.abs(c.start + c.duration - clip.start) <= ADJACENT_EPSILON) best = c;
  }
  return best;
}
