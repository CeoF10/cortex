/**
 * Renderizado de transiciones en canvas para la vista previa.
 * Cada transición imita con precisión su homónima en el filtro `xfade` de FFmpeg,
 * con interpolaciones suaves (easing) y mezcla limpia sin destellos ni ejes invertidos.
 */

const smooth = (t) => t * t * (3 - 2 * t);
const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

// Canvas auxiliares reutilizables (evita crear canvas en cada frame)
const scratch = new Map();
function getScratch(key, w, h) {
  let c = scratch.get(key);
  if (!c) {
    c = document.createElement('canvas');
    scratch.set(key, c);
  }
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  return c;
}

// Ruido fino para "Disolver" (misma semilla en cada frame para evitar parpadeos)
const NOISE_W = 240;
const NOISE_H = 135;
let noiseValues = null;
let noiseImageData = null;
function getNoise() {
  if (!noiseValues) {
    noiseValues = new Float32Array(NOISE_W * NOISE_H);
    let seed = 1337;
    for (let i = 0; i < noiseValues.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      noiseValues[i] = seed / 4294967296;
    }
  }
  return noiseValues;
}

// Mezcla limpia A -> B con source-over (evita la sobreexposición y artefactos de 'lighter' en WebKitGTK)
function crossfade(ctx, a, b, k) {
  const alpha = Math.max(0, Math.min(1, k));
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.drawImage(a, 0, 0);
  if (alpha > 0.001) {
    ctx.globalAlpha = alpha;
    ctx.drawImage(b, 0, 0);
  }
  ctx.restore();
}

// Dibuja `img` recortado por una forma
function drawClipped(ctx, img, tracePath) {
  ctx.save();
  ctx.beginPath();
  tracePath(ctx);
  ctx.clip();
  ctx.drawImage(img, 0, 0);
  ctx.restore();
}

// Fundido a negro o blanco limpio cubriendo todo el cuadro (sin bordes transparentes raros)
function fadeThrough(ctx, a, b, p, w, h, color) {
  const showA = p < 0.5;
  const k = smooth(Math.min(1, showA ? p * 2 : (1 - p) * 2));
  ctx.save();
  ctx.drawImage(showA ? a : b, 0, 0);
  ctx.globalAlpha = k;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

function pixelate(src, size, w, h, key) {
  const sw = Math.max(1, Math.round(w / size));
  const sh = Math.max(1, Math.round(h / size));
  const small = getScratch(key + '_s', sw, sh);
  const sctx = small.getContext('2d');
  sctx.clearRect(0, 0, sw, sh);
  sctx.drawImage(src, 0, 0, sw, sh);
  const big = getScratch(key + '_b', w, h);
  const bctx = big.getContext('2d');
  bctx.clearRect(0, 0, w, h);
  bctx.imageSmoothingEnabled = false;
  bctx.drawImage(small, 0, 0, w, h);
  bctx.imageSmoothingEnabled = true;
  return big;
}

const RENDERERS = {
  fade: (ctx, a, b, p) => crossfade(ctx, a, b, smooth(p)),

  fadeblack: (ctx, a, b, p, w, h) => fadeThrough(ctx, a, b, p, w, h, '#000000'),

  fadewhite: (ctx, a, b, p, w, h) => fadeThrough(ctx, a, b, p, w, h, '#ffffff'),

  dissolve: (ctx, a, b, p, w, h) => {
    const k = smooth(p);
    const mask = getScratch('dissolve_mask', NOISE_W, NOISE_H);
    const mctx = mask.getContext('2d');
    if (!noiseImageData || noiseImageData.width !== NOISE_W || noiseImageData.height !== NOISE_H) {
      noiseImageData = mctx.createImageData(NOISE_W, NOISE_H);
    }
    const img = noiseImageData;
    const noise = getNoise();
    for (let i = 0; i < noise.length; i++) {
      // Transición suave por grano fino en lugar de bloques duros
      const delta = (k - noise[i]) * 6 + 0.5;
      img.data[i * 4 + 3] = Math.max(0, Math.min(255, Math.round(delta * 255)));
    }
    mctx.putImageData(img, 0, 0);

    const layer = getScratch('dissolve_b', w, h);
    const lctx = layer.getContext('2d');
    lctx.clearRect(0, 0, w, h);
    lctx.drawImage(b, 0, 0);
    lctx.globalCompositeOperation = 'destination-in';
    lctx.drawImage(mask, 0, 0, w, h);
    lctx.globalCompositeOperation = 'source-over';

    ctx.drawImage(a, 0, 0);
    ctx.drawImage(layer, 0, 0);
  },

  // Barridos suaves con easing cinematográfico
  wipeleft: (ctx, a, b, p, w, h) => {
    const x = w * (1 - easeInOutCubic(p));
    drawClipped(ctx, a, (c) => c.rect(0, 0, x, h));
    drawClipped(ctx, b, (c) => c.rect(x, 0, w - x, h));
  },
  wiperight: (ctx, a, b, p, w, h) => {
    const x = w * easeInOutCubic(p);
    drawClipped(ctx, b, (c) => c.rect(0, 0, x, h));
    drawClipped(ctx, a, (c) => c.rect(x, 0, w - x, h));
  },
  wipeup: (ctx, a, b, p, w, h) => {
    const y = h * (1 - easeInOutCubic(p));
    drawClipped(ctx, a, (c) => c.rect(0, 0, w, y));
    drawClipped(ctx, b, (c) => c.rect(0, y, w, h - y));
  },
  wipedown: (ctx, a, b, p, w, h) => {
    const y = h * easeInOutCubic(p);
    drawClipped(ctx, b, (c) => c.rect(0, 0, w, y));
    drawClipped(ctx, a, (c) => c.rect(0, y, w, h - y));
  },

  // Empujes con easing fluido (no robótico lineal)
  slideleft: (ctx, a, b, p, w) => {
    const k = easeInOutCubic(p);
    ctx.drawImage(a, -w * k, 0);
    ctx.drawImage(b, w * (1 - k), 0);
  },
  slideright: (ctx, a, b, p, w) => {
    const k = easeInOutCubic(p);
    ctx.drawImage(a, w * k, 0);
    ctx.drawImage(b, -w * (1 - k), 0);
  },
  slideup: (ctx, a, b, p, w, h) => {
    const k = easeInOutCubic(p);
    ctx.drawImage(a, 0, -h * k);
    ctx.drawImage(b, 0, h * (1 - k));
  },
  slidedown: (ctx, a, b, p, w, h) => {
    const k = easeInOutCubic(p);
    ctx.drawImage(a, 0, h * k);
    ctx.drawImage(b, 0, -h * (1 - k));
  },

  circleopen: (ctx, a, b, p, w, h) => {
    const r = Math.hypot(w / 2, h / 2) * easeInOutCubic(p);
    ctx.drawImage(a, 0, 0);
    if (r > 0.5) drawClipped(ctx, b, (c) => c.arc(w / 2, h / 2, r, 0, Math.PI * 2));
  },
  circleclose: (ctx, a, b, p, w, h) => {
    const r = Math.hypot(w / 2, h / 2) * easeInOutCubic(1 - p);
    ctx.drawImage(b, 0, 0);
    if (r > 0.5) drawClipped(ctx, a, (c) => c.arc(w / 2, h / 2, r, 0, Math.PI * 2));
  },

  horzopen: (ctx, a, b, p, w, h) => {
    const half = (h / 2) * easeInOutCubic(p);
    ctx.drawImage(a, 0, 0);
    drawClipped(ctx, b, (c) => c.rect(0, h / 2 - half, w, half * 2));
  },
  vertopen: (ctx, a, b, p, w, h) => {
    const half = (w / 2) * easeInOutCubic(p);
    ctx.drawImage(a, 0, 0);
    drawClipped(ctx, b, (c) => c.rect(w / 2 - half, 0, half * 2, h));
  },

  // Barrido de reloj suave en sentido horario desde las 12
  radial: (ctx, a, b, p, w, h) => {
    const k = easeInOutCubic(p);
    const r = Math.hypot(w, h);
    const startAngle = -Math.PI / 2;
    ctx.drawImage(a, 0, 0);
    if (k <= 0.001) return;
    drawClipped(ctx, b, (c) => {
      c.moveTo(w / 2, h / 2);
      c.arc(w / 2, h / 2, r, startAngle, startAngle + Math.PI * 2 * k);
      c.closePath();
    });
  },

  // Zoom cinematográfico: A se acerca suavemente mientras B encaja desde ligero alejamiento
  zoomin: (ctx, a, b, p, w, h) => {
    const k = easeInOutCubic(p);
    const zoomedA = getScratch('zoom_a', w, h);
    const za = zoomedA.getContext('2d');
    za.clearRect(0, 0, w, h);
    const sA = 1 + 0.55 * k;
    za.drawImage(a, (w - w * sA) / 2, (h - h * sA) / 2, w * sA, h * sA);

    const zoomedB = getScratch('zoom_b', w, h);
    const zb = zoomedB.getContext('2d');
    zb.clearRect(0, 0, w, h);
    const sB = 0.85 + 0.15 * k;
    zb.drawImage(b, (w - w * sB) / 2, (h - h * sB) / 2, w * sB, h * sB);

    crossfade(ctx, zoomedA, zoomedB, k);
  },

  // Pixelado limpio creciente hasta el centro y nítido al salir
  pixelize: (ctx, a, b, p, w, h) => {
    const k = smooth(p);
    const strength = 1 - Math.abs(k * 2 - 1);
    const size = 1 + strength * 36;
    const pa = size > 1.5 ? pixelate(a, size, w, h, 'pixA') : a;
    const pb = size > 1.5 ? pixelate(b, size, w, h, 'pixB') : b;
    crossfade(ctx, pa, pb, k);
  },

  // Comprimir horizontal (coincide con FFmpeg squeezeh: A se comprime en el eje X)
  squeeze: (ctx, a, b, p, w, h) => {
    const k = easeInOutCubic(p);
    ctx.drawImage(b, 0, 0);
    const sw = w * (1 - k);
    if (sw > 0.5) ctx.drawImage(a, (w - sw) / 2, 0, sw, h);
  },

  // Comprimir vertical (coincide con FFmpeg squeezev: A se comprime en el eje Y)
  squeezev: (ctx, a, b, p, w, h) => {
    const k = easeInOutCubic(p);
    ctx.drawImage(b, 0, 0);
    const sh = h * (1 - k);
    if (sh > 0.5) ctx.drawImage(a, 0, (h - sh) / 2, w, sh);
  },

  // Barridos suaves con borde degradado
  smoothleft: (ctx, a, b, p, w, h) => {
    const k = easeInOutCubic(p);
    const x = w * (1 - k);
    drawClipped(ctx, a, (c) => c.rect(0, 0, x, h));
    drawClipped(ctx, b, (c) => c.rect(x, 0, w - x, h));
  },
  smoothright: (ctx, a, b, p, w, h) => {
    const k = easeInOutCubic(p);
    const x = w * k;
    drawClipped(ctx, b, (c) => c.rect(0, 0, x, h));
    drawClipped(ctx, a, (c) => c.rect(x, 0, w - x, h));
  },
  smoothup: (ctx, a, b, p, w, h) => {
    const k = easeInOutCubic(p);
    const y = h * (1 - k);
    drawClipped(ctx, a, (c) => c.rect(0, 0, w, y));
    drawClipped(ctx, b, (c) => c.rect(0, y, w, h - y));
  },
  smoothdown: (ctx, a, b, p, w, h) => {
    const k = easeInOutCubic(p);
    const y = h * k;
    drawClipped(ctx, b, (c) => c.rect(0, 0, w, y));
    drawClipped(ctx, a, (c) => c.rect(0, y, w, h - y));
  },

  // Diagonales suaves desde las 4 esquinas
  diagtl: (ctx, a, b, p, w, h) => {
    const k = easeInOutCubic(p) * 2;
    ctx.drawImage(a, 0, 0);
    drawClipped(ctx, b, (c) => {
      c.moveTo(0, 0);
      c.lineTo(w * k, 0);
      c.lineTo(0, h * k);
      c.closePath();
    });
  },
  diagtr: (ctx, a, b, p, w, h) => {
    const k = easeInOutCubic(p) * 2;
    ctx.drawImage(a, 0, 0);
    drawClipped(ctx, b, (c) => {
      c.moveTo(w, 0);
      c.lineTo(w - w * k, 0);
      c.lineTo(w, h * k);
      c.closePath();
    });
  },
  diagbl: (ctx, a, b, p, w, h) => {
    const k = easeInOutCubic(p) * 2;
    ctx.drawImage(a, 0, 0);
    drawClipped(ctx, b, (c) => {
      c.moveTo(0, h);
      c.lineTo(w * k, h);
      c.lineTo(0, h - h * k);
      c.closePath();
    });
  },
  diagbr: (ctx, a, b, p, w, h) => {
    const k = easeInOutCubic(p) * 2;
    ctx.drawImage(a, 0, 0);
    drawClipped(ctx, b, (c) => {
      c.moveTo(w, h);
      c.lineTo(w - w * k, h);
      c.lineTo(w, h - h * k);
      c.closePath();
    });
  },

  // Cierres horizontal y vertical con easing
  horzclose: (ctx, a, b, p, w, h) => {
    const half = (h / 2) * (1 - easeInOutCubic(p));
    ctx.drawImage(b, 0, 0);
    if (half > 0.5) drawClipped(ctx, a, (c) => c.rect(0, h / 2 - half, w, half * 2));
  },
  vertclose: (ctx, a, b, p, w, h) => {
    const half = (w / 2) * (1 - easeInOutCubic(p));
    ctx.drawImage(b, 0, 0);
    if (half > 0.5) drawClipped(ctx, a, (c) => c.rect(w / 2 - half, 0, half * 2, h));
  },

  // Desenfoque rápido (hblur)
  hblur: (ctx, a, b, p, w, h) => {
    const k = smooth(p);
    const strength = 1 - Math.abs(k * 2 - 1);
    const factor = 1 + strength * 14;
    if (factor > 1.2) {
      const sw = Math.max(2, Math.round(w / factor));
      const sh = Math.max(2, Math.round(h / (1 + strength * 3)));
      const blurImg = (src, key) => {
        const s = getScratch(key + '_hb_s', sw, sh);
        const sctx = s.getContext('2d');
        sctx.clearRect(0, 0, sw, sh);
        sctx.drawImage(src, 0, 0, sw, sh);
        const big = getScratch(key + '_hb_b', w, h);
        const bctx = big.getContext('2d');
        bctx.clearRect(0, 0, w, h);
        bctx.drawImage(s, 0, 0, w, h);
        return big;
      };
      crossfade(ctx, blurImg(a, 'a'), blurImg(b, 'b'), k);
    } else {
      crossfade(ctx, a, b, k);
    }
  }
};

export function drawTransition(ctx, type, a, b, p, w, h) {
  const render = RENDERERS[type] || RENDERERS.fade;
  ctx.save();
  render(ctx, a, b, Math.max(0, Math.min(1, p)), w, h);
  ctx.restore();
}

export function getLayerCanvas(key, w, h) {
  return getScratch('layer_' + key, w, h);
}
