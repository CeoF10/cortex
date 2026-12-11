/**
 * Motor de Animaciones Pro para Fotos, Videos y Textos
 * Curvas de aceleración diferenciadas para Entrada (ease-out) y Salida (ease-in + dirección natural),
 * más Movimiento Continuo (Ken Burns, Paneo, Flotación, Cámara en mano).
 */

const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
const easeInCubic = (t) => t * t * t;
const easeOutExpo = (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));
const easeInOutSine = (t) => -(Math.cos(Math.PI * t) - 1) / 2;
const easeOutBack = (t) => {
  const c1 = 1.55;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};
const easeInBack = (t) => {
  const c1 = 1.55;
  const c3 = c1 + 1;
  return c3 * t * t * t - c1 * t * t;
};
const easeOutElastic = (t) => {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return Math.pow(2, -9 * t) * Math.sin((t * 9 - 0.75) * ((2 * Math.PI) / 3)) + 1;
};
const easeOutBounce = (t) => {
  const n1 = 7.5625;
  const d1 = 2.75;
  if (t < 1 / d1) return n1 * t * t;
  if (t < 2 / d1) {
    const u = t - 1.5 / d1;
    return n1 * u * u + 0.75;
  }
  if (t < 2.5 / d1) {
    const u = t - 2.25 / d1;
    return n1 * u * u + 0.9375;
  }
  const u = t - 2.625 / d1;
  return n1 * u * u + 0.984375;
};

export const ANIMATION_LIST = [
  { id: 'none', name: 'Ninguna', category: 'basic', description: 'Sin animación' },
  { id: 'fade', name: 'Desvanecer', category: 'basic', description: 'Aparece y desaparece suavemente' },
  { id: 'rise_fade', name: 'Elevación Suave', category: 'basic', description: 'Subida corta elegante estilo Apple' },
  { id: 'zoom_in', name: 'Zoom In', category: 'zoom', description: 'Acercamiento limpio al centro' },
  { id: 'zoom_out', name: 'Zoom Out', category: 'zoom', description: 'Encaje suave desde plano amplio' },
  { id: 'zoom_blur', name: 'Zoom Impacto', category: 'zoom', description: 'Zoom rápido con destello de energía' },
  { id: 'bounce', name: 'Rebote Pop', category: 'dynamic', description: 'Pop elástico viral estilo CapCut' },
  { id: 'elastic_pop', name: 'Elástico Pro', category: 'dynamic', description: 'Rebote de resorte profesional' },
  { id: 'drop_bounce', name: 'Caída Rebote', category: 'dynamic', description: 'Cae desde arriba con rebote físico' },
  { id: 'slide_right', name: 'Deslizar Der.', category: 'slide', description: 'Entra por izquierda / sale por derecha' },
  { id: 'slide_left', name: 'Deslizar Izq.', category: 'slide', description: 'Entra por derecha / sale por izquierda' },
  { id: 'slide_up', name: 'Deslizar Arriba', category: 'slide', description: 'Sube suavemente hacia arriba' },
  { id: 'slide_down', name: 'Deslizar Abajo', category: 'slide', description: 'Desciende suavemente hacia abajo' },
  { id: 'whip_right', name: 'Látigo Der.', category: 'slide', description: 'Entrada veloz con rebote de cámara' },
  { id: 'whip_left', name: 'Látigo Izq.', category: 'slide', description: 'Látigo rápido desde la derecha' },
  { id: 'diagonal_tl', name: 'Diagonal Izq.', category: 'slide', description: 'Deslizamiento diagonal sup. izquierda' },
  { id: 'diagonal_br', name: 'Diagonal Der.', category: 'slide', description: 'Deslizamiento diagonal inf. derecha' },
  { id: 'spin', name: 'Giro Espiral', category: 'rotate', description: 'Giro cinematográfico de 180°' },
  { id: 'flip_in', name: 'Giro 360°', category: 'rotate', description: 'Vuelta completa suave con escala' },
  { id: 'swing_in', name: 'Péndulo', category: 'rotate', description: 'Balanceo amortiguado elegante' },
  { id: 'shake', name: 'Sacudida Glitch', category: 'impact', description: 'Impacto rápido de cámara' },
  { id: 'flash', name: 'Destello Flash', category: 'impact', description: 'Destello de flash profesional' }
];

// Animaciones continuas durante TODA la duración del clip (ideales para fotos, videos, stickers y logos)
export const CONTINUOUS_ANIMATION_LIST = [
  { id: 'none', name: 'Ninguna', description: 'Estático' },
  { id: 'ken_burns_in', name: 'Ken Burns Acercar', description: 'Zoom cinematográfico lento hacia dentro' },
  { id: 'ken_burns_out', name: 'Ken Burns Alejar', description: 'Alejamiento cinematográfico suave' },
  { id: 'pan_left', name: 'Paneo Izquierda', description: 'Desplazamiento horizontal cinematográfico' },
  { id: 'pan_right', name: 'Paneo Derecha', description: 'Desplazamiento suave hacia la derecha' },
  { id: 'float_gentle', name: 'Flotación Suave', description: 'Flota orgánicamente (ideal fotos/stickers)' },
  { id: 'pulse_beat', name: 'Latido / Pulso', description: 'Pulso rítmico continuo al ritmo' },
  { id: 'rock_swing', name: 'Balanceo Suave', description: 'Inclinación sutil de péndulo continuo' },
  { id: 'handheld', name: 'Cámara en Mano', description: 'Micro-movimiento natural de cámara' }
];

/**
 * Calcula los multiplicadores de transformación para un clip en el tiempo actual.
 */
export function calculateClipAnimation(clip, relTime, clipDuration, canvasWidth, canvasHeight) {
  const transform = {
    opacity: 1,
    scale: 1,
    translateX: 0,
    translateY: 0,
    rotate: 0,
    brightness: 1
  };

  const safeDur = Math.max(0.05, clipDuration || 0.05);
  const clampedRel = Math.max(0, Math.min(safeDur, relTime));

  // 0. Animación Continua (Combo / Ken Burns / Movimiento durante todo el clip)
  const animLoop = clip.animLoop || 'none';
  if (animLoop !== 'none') {
    const loopP = clampedRel / safeDur;
    applyContinuousAnimation(transform, animLoop, loopP, clampedRel, canvasWidth, canvasHeight);
  }

  const animIn = clip.animIn || 'none';
  const inDuration = Math.min(safeDur / 2, clip.animInDuration || 0.6);

  const animOut = clip.animOut || 'none';
  const outDuration = Math.min(safeDur / 2, clip.animOutDuration || 0.6);
  const timeUntilEnd = safeDur - clampedRel;

  // 1. Animación de Entrada (In): progress va de 0 (entra) a 1 (reposo)
  if (animIn !== 'none' && clampedRel < inDuration && inDuration > 0) {
    const rawP = Math.max(0, Math.min(1, clampedRel / inDuration));
    applyInAnimation(transform, animIn, rawP, clampedRel, canvasWidth, canvasHeight);
  }

  // 2. Animación de Salida (Out): exitP va de 0 (reposo) a 1 (sale por completo)
  if (animOut !== 'none' && timeUntilEnd < outDuration && outDuration > 0) {
    const exitP = Math.max(0, Math.min(1, 1 - timeUntilEnd / outDuration));
    applyOutAnimation(transform, animOut, exitP, outDuration - timeUntilEnd, canvasWidth, canvasHeight);
  }

  return transform;
}

function applyContinuousAnimation(transform, loopId, progress, relTime, width, height) {
  switch (loopId) {
    case 'ken_burns_in': {
      const k = easeInOutSine(progress);
      transform.scale *= 1.0 + 0.16 * k;
      break;
    }
    case 'ken_burns_out': {
      const k = easeInOutSine(progress);
      transform.scale *= 1.16 - 0.16 * k;
      break;
    }
    case 'pan_left': {
      const k = easeInOutSine(progress);
      transform.scale *= 1.12;
      transform.translateX += width * (0.055 - 0.11 * k);
      break;
    }
    case 'pan_right': {
      const k = easeInOutSine(progress);
      transform.scale *= 1.12;
      transform.translateX += width * (-0.055 + 0.11 * k);
      break;
    }
    case 'float_gentle': {
      transform.translateY += Math.sin(relTime * 2.2) * (height * 0.016);
      transform.translateX += Math.cos(relTime * 1.3) * (width * 0.007);
      transform.rotate += Math.sin(relTime * 1.6) * 0.02;
      break;
    }
    case 'pulse_beat': {
      const beat = Math.pow(Math.abs(Math.sin(relTime * Math.PI * 1.6)), 3);
      transform.scale *= 1.0 + 0.055 * beat;
      break;
    }
    case 'rock_swing': {
      transform.scale *= 1.04;
      transform.rotate += Math.sin(relTime * 2.0) * 0.045;
      break;
    }
    case 'handheld': {
      transform.scale *= 1.05;
      transform.translateX +=
        (Math.sin(relTime * 1.9) * 0.6 + Math.sin(relTime * 4.3) * 0.4) * (width * 0.01);
      transform.translateY +=
        (Math.cos(relTime * 1.5) * 0.6 + Math.sin(relTime * 3.7) * 0.4) * (height * 0.01);
      transform.rotate += Math.sin(relTime * 1.3) * 0.012;
      break;
    }
    default:
      break;
  }
}

function applyInAnimation(transform, animId, p, relTime, width, height) {
  switch (animId) {
    case 'fade':
      transform.opacity *= easeOutCubic(p);
      break;

    case 'rise_fade': {
      const k = easeOutExpo(p);
      transform.translateY += (1 - k) * (height * 0.1);
      transform.opacity *= easeOutCubic(p);
      break;
    }

    case 'zoom_in': {
      const k = easeOutExpo(p);
      transform.scale *= 0.6 + 0.4 * k;
      transform.opacity *= easeOutCubic(p);
      break;
    }

    case 'zoom_out': {
      const k = easeOutExpo(p);
      transform.scale *= 1.45 - 0.45 * k;
      transform.opacity *= easeOutCubic(p);
      break;
    }

    case 'zoom_blur': {
      const k = easeOutExpo(p);
      transform.scale *= 1.65 - 0.65 * k;
      transform.brightness += (1 - k) * 0.9;
      transform.opacity *= easeOutCubic(Math.min(1, p * 1.6));
      break;
    }

    case 'bounce':
      transform.scale *= Math.max(0.01, easeOutBack(p));
      transform.opacity *= easeOutCubic(Math.min(1, p * 2.4));
      break;

    case 'elastic_pop':
      transform.scale *= Math.max(0.01, easeOutElastic(p));
      transform.opacity *= easeOutCubic(Math.min(1, p * 3));
      break;

    case 'drop_bounce': {
      const k = easeOutBounce(p);
      transform.translateY += (1 - k) * (-height * 0.65);
      transform.opacity *= easeOutCubic(Math.min(1, p * 3));
      break;
    }

    case 'slide_right': {
      const k = easeOutExpo(p);
      transform.translateX += (1 - k) * (-width * 0.85);
      transform.opacity *= easeOutCubic(Math.min(1, p * 1.8));
      break;
    }

    case 'slide_left': {
      const k = easeOutExpo(p);
      transform.translateX += (1 - k) * (width * 0.85);
      transform.opacity *= easeOutCubic(Math.min(1, p * 1.8));
      break;
    }

    case 'slide_up': {
      const k = easeOutExpo(p);
      transform.translateY += (1 - k) * (height * 0.85);
      transform.opacity *= easeOutCubic(Math.min(1, p * 1.8));
      break;
    }

    case 'slide_down': {
      const k = easeOutExpo(p);
      transform.translateY += (1 - k) * (-height * 0.85);
      transform.opacity *= easeOutCubic(Math.min(1, p * 1.8));
      break;
    }

    case 'whip_right': {
      const k = easeOutBack(p);
      transform.translateX += (1 - k) * (-width * 0.9);
      transform.opacity *= easeOutCubic(Math.min(1, p * 2.6));
      break;
    }

    case 'whip_left': {
      const k = easeOutBack(p);
      transform.translateX += (1 - k) * (width * 0.9);
      transform.opacity *= easeOutCubic(Math.min(1, p * 2.6));
      break;
    }

    case 'diagonal_tl': {
      const k = easeOutExpo(p);
      transform.translateX += (1 - k) * (-width * 0.5);
      transform.translateY += (1 - k) * (-height * 0.5);
      transform.scale *= 0.78 + 0.22 * k;
      transform.opacity *= easeOutCubic(Math.min(1, p * 1.8));
      break;
    }

    case 'diagonal_br': {
      const k = easeOutExpo(p);
      transform.translateX += (1 - k) * (width * 0.5);
      transform.translateY += (1 - k) * (height * 0.5);
      transform.scale *= 0.78 + 0.22 * k;
      transform.opacity *= easeOutCubic(Math.min(1, p * 1.8));
      break;
    }

    case 'spin': {
      const k = easeOutExpo(p);
      transform.rotate += (1 - k) * (-Math.PI);
      transform.scale *= 0.5 + 0.5 * k;
      transform.opacity *= easeOutCubic(p);
      break;
    }

    case 'flip_in': {
      const k = easeOutExpo(p);
      transform.rotate += (1 - k) * (-Math.PI * 2);
      transform.scale *= 0.45 + 0.55 * k;
      transform.opacity *= easeOutCubic(Math.min(1, p * 1.8));
      break;
    }

    case 'swing_in': {
      const damping = Math.pow(1 - p, 2);
      transform.rotate += Math.sin(p * Math.PI * 3) * 0.34 * damping;
      transform.scale *= 0.88 + 0.12 * easeOutCubic(p);
      transform.opacity *= easeOutCubic(Math.min(1, p * 2.4));
      break;
    }

    case 'shake': {
      const damp = Math.pow(1 - p, 1.5);
      transform.translateX += Math.sin(relTime * 58) * (width * 0.016) * damp;
      transform.translateY += Math.cos(relTime * 71) * (height * 0.012) * damp;
      transform.scale *= 1 + 0.035 * damp;
      break;
    }

    case 'flash': {
      const flashDecay = Math.pow(1 - p, 2.2);
      transform.brightness += flashDecay * 1.65;
      transform.opacity *= easeOutCubic(Math.min(1, p * 3));
      break;
    }

    default:
      break;
  }
}

// Salida natural (ease-in + dirección coherente de salida)
function applyOutAnimation(transform, animId, exitP, exitRelTime, width, height) {
  const k = easeInCubic(exitP);
  const fadeAlpha = 1 - k;

  switch (animId) {
    case 'fade':
      transform.opacity *= fadeAlpha;
      break;

    case 'rise_fade':
      transform.translateY -= k * (height * 0.1);
      transform.opacity *= fadeAlpha;
      break;

    case 'zoom_in':
      transform.scale *= 1 + 0.42 * k;
      transform.opacity *= fadeAlpha;
      break;

    case 'zoom_out':
      transform.scale *= Math.max(0.01, 1 - 0.42 * k);
      transform.opacity *= fadeAlpha;
      break;

    case 'zoom_blur':
      transform.scale *= 1 + 0.65 * k;
      transform.brightness += k * 0.85;
      transform.opacity *= fadeAlpha;
      break;

    case 'bounce':
    case 'elastic_pop':
      transform.scale *= Math.max(0.01, 1 - easeInBack(exitP));
      transform.opacity *= Math.max(0, 1 - Math.pow(exitP, 2));
      break;

    case 'drop_bounce':
    case 'slide_down':
      transform.translateY += k * (height * 0.85);
      transform.opacity *= fadeAlpha;
      break;

    case 'slide_right':
    case 'whip_right':
      transform.translateX += k * (width * 0.85);
      transform.opacity *= fadeAlpha;
      break;

    case 'slide_left':
    case 'whip_left':
      transform.translateX -= k * (width * 0.85);
      transform.opacity *= fadeAlpha;
      break;

    case 'slide_up':
      transform.translateY -= k * (height * 0.85);
      transform.opacity *= fadeAlpha;
      break;

    case 'diagonal_tl':
      transform.translateX -= k * (width * 0.5);
      transform.translateY -= k * (height * 0.5);
      transform.scale *= Math.max(0.01, 1 - 0.22 * k);
      transform.opacity *= fadeAlpha;
      break;

    case 'diagonal_br':
      transform.translateX += k * (width * 0.5);
      transform.translateY += k * (height * 0.5);
      transform.scale *= Math.max(0.01, 1 - 0.22 * k);
      transform.opacity *= fadeAlpha;
      break;

    case 'spin':
      transform.rotate += k * Math.PI;
      transform.scale *= Math.max(0.01, 1 - 0.5 * k);
      transform.opacity *= fadeAlpha;
      break;

    case 'flip_in':
      transform.rotate += k * (Math.PI * 2);
      transform.scale *= Math.max(0.01, 1 - 0.55 * k);
      transform.opacity *= fadeAlpha;
      break;

    case 'swing_in':
      transform.rotate += Math.sin(exitP * Math.PI * 2.5) * 0.28 * exitP;
      transform.scale *= Math.max(0.01, 1 - 0.18 * k);
      transform.opacity *= fadeAlpha;
      break;

    case 'shake':
      transform.translateX += Math.sin(exitRelTime * 58) * (width * 0.016) * exitP;
      transform.translateY += Math.cos(exitRelTime * 71) * (height * 0.012) * exitP;
      transform.opacity *= fadeAlpha;
      break;

    case 'flash':
      transform.brightness += Math.pow(exitP, 1.8) * 1.5;
      transform.opacity *= fadeAlpha;
      break;

    default:
      break;
  }
}
