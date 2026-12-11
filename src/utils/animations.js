/**
 * Motor de Animaciones Pro para Fotos, Videos y Textos
 * Soporta animaciones de Entrada (In), Salida (Out) y Movimiento Continuo (Combo / Ken Burns)
 * con curvas de aceleración cinematográficas.
 */

// Funciones de Easing
const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
const easeOutQuint = (t) => 1 - Math.pow(1 - t, 5);
const easeInOutSine = (t) => -(Math.cos(Math.PI * t) - 1) / 2;
const easeOutBack = (t) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};
const easeOutElastic = (t) => {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1;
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
  { id: 'fade', name: 'Desvanecer', category: 'basic', description: 'Aparece suavemente' },
  { id: 'rise_fade', name: 'Elevación Suave', category: 'basic', description: 'Subida elegante corta' },
  { id: 'zoom_in', name: 'Zoom In', category: 'zoom', description: 'Crece desde el centro' },
  { id: 'zoom_out', name: 'Zoom Out', category: 'zoom', description: 'Se aleja a su tamaño normal' },
  { id: 'zoom_blur', name: 'Zoom Impacto', category: 'zoom', description: 'Acercamiento rápido con destello' },
  { id: 'bounce', name: 'Rebote Pop', category: 'dynamic', description: 'Efecto pop elástico viral' },
  { id: 'elastic_pop', name: 'Elástico Pro', category: 'dynamic', description: 'Rebote de resorte marcado' },
  { id: 'drop_bounce', name: 'Caída Rebote', category: 'dynamic', description: 'Cae desde arriba y rebota' },
  { id: 'slide_right', name: 'Deslizar Der.', category: 'slide', description: 'Entra desde la izquierda' },
  { id: 'slide_left', name: 'Deslizar Izq.', category: 'slide', description: 'Entra desde la derecha' },
  { id: 'slide_up', name: 'Deslizar Arriba', category: 'slide', description: 'Sube desde abajo' },
  { id: 'slide_down', name: 'Deslizar Abajo', category: 'slide', description: 'Baja desde arriba' },
  { id: 'whip_right', name: 'Látigo Der.', category: 'slide', description: 'Entrada ultrarrápida con rebote' },
  { id: 'whip_left', name: 'Látigo Izq.', category: 'slide', description: 'Látigo veloz desde la derecha' },
  { id: 'diagonal_tl', name: 'Diagonal Izq.', category: 'slide', description: 'Entra desde la esquina sup. izq.' },
  { id: 'diagonal_br', name: 'Diagonal Der.', category: 'slide', description: 'Entra desde la esquina inf. der.' },
  { id: 'spin', name: 'Giro Espiral', category: 'rotate', description: 'Gira 180° al entrar' },
  { id: 'flip_in', name: 'Giro 360°', category: 'rotate', description: 'Vuelta completa dinámica' },
  { id: 'swing_in', name: 'Péndulo', category: 'rotate', description: 'Balanceo amortiguado' },
  { id: 'shake', name: 'Sacudida Glitch', category: 'impact', description: 'Vibración enérgica rápida' },
  { id: 'flash', name: 'Destello Flash', category: 'impact', description: 'Brillo blanco inicial de cámara' }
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

  // 1. Animación de Entrada (In)
  if (animIn !== 'none' && clampedRel < inDuration && inDuration > 0) {
    const rawP = Math.max(0, Math.min(1, clampedRel / inDuration));
    applyAnimationParams(transform, animIn, rawP, 'in', canvasWidth, canvasHeight);
  }

  // 2. Animación de Salida (Out)
  if (animOut !== 'none' && timeUntilEnd < outDuration && outDuration > 0) {
    const rawP = Math.max(0, Math.min(1, timeUntilEnd / outDuration));
    applyAnimationParams(transform, animOut, rawP, 'out', canvasWidth, canvasHeight);
  }

  return transform;
}

function applyContinuousAnimation(transform, loopId, progress, relTime, width, height) {
  switch (loopId) {
    case 'ken_burns_in': {
      const k = easeInOutSine(progress);
      transform.scale *= 1.0 + 0.18 * k;
      break;
    }
    case 'ken_burns_out': {
      const k = easeInOutSine(progress);
      transform.scale *= 1.18 - 0.18 * k;
      break;
    }
    case 'pan_left': {
      const k = easeInOutSine(progress);
      transform.scale *= 1.14;
      transform.translateX += width * (0.06 - 0.12 * k);
      break;
    }
    case 'pan_right': {
      const k = easeInOutSine(progress);
      transform.scale *= 1.14;
      transform.translateX += width * (-0.06 + 0.12 * k);
      break;
    }
    case 'float_gentle': {
      transform.translateY += Math.sin(relTime * 2.4) * (height * 0.018);
      transform.translateX += Math.cos(relTime * 1.4) * (width * 0.008);
      transform.rotate += Math.sin(relTime * 1.7) * 0.025;
      break;
    }
    case 'pulse_beat': {
      const beat = Math.pow(Math.abs(Math.sin(relTime * Math.PI * 1.6)), 3);
      transform.scale *= 1.0 + 0.065 * beat;
      break;
    }
    case 'rock_swing': {
      transform.scale *= 1.05;
      transform.rotate += Math.sin(relTime * 2.1) * 0.055;
      break;
    }
    case 'handheld': {
      transform.scale *= 1.06;
      transform.translateX +=
        (Math.sin(relTime * 1.9) * 0.6 + Math.sin(relTime * 4.3) * 0.4) * (width * 0.012);
      transform.translateY +=
        (Math.cos(relTime * 1.5) * 0.6 + Math.sin(relTime * 3.7) * 0.4) * (height * 0.012);
      transform.rotate += Math.sin(relTime * 1.3) * 0.014;
      break;
    }
    default:
      break;
  }
}

function applyAnimationParams(transform, animId, progress, mode, width, height) {
  // progress va de 0 (borde/inicio) a 1 (estado normal)
  const p = progress;
  const dir = mode === 'in' ? 1 : -1;

  switch (animId) {
    case 'fade':
      transform.opacity *= easeOutCubic(p);
      break;

    case 'rise_fade':
      transform.translateY += (1 - easeOutCubic(p)) * (height * 0.12) * dir;
      transform.opacity *= easeOutCubic(p);
      break;

    case 'zoom_in':
      transform.scale *= 0.25 + 0.75 * easeOutCubic(p);
      transform.opacity *= easeOutCubic(p);
      break;

    case 'zoom_out':
      transform.scale *= 1.75 - 0.75 * easeOutCubic(p);
      transform.opacity *= easeOutCubic(p);
      break;

    case 'zoom_blur': {
      const k = easeOutQuint(p);
      transform.scale *= 1.95 - 0.95 * k;
      transform.brightness += (1 - k) * 1.4;
      transform.opacity *= Math.min(1, p * 2.2);
      break;
    }

    case 'bounce':
      transform.scale *= Math.max(0.01, easeOutBack(p));
      transform.opacity *= Math.min(1, p * 2.2);
      break;

    case 'elastic_pop':
      transform.scale *= Math.max(0.01, easeOutElastic(p));
      transform.opacity *= Math.min(1, p * 3);
      break;

    case 'drop_bounce': {
      const k = easeOutBounce(p);
      transform.translateY += (1 - k) * (-height * 0.85);
      transform.opacity *= Math.min(1, p * 3);
      break;
    }

    case 'slide_right':
      transform.translateX += (1 - easeOutCubic(p)) * -width;
      transform.opacity *= Math.min(1, p * 1.6);
      break;

    case 'slide_left':
      transform.translateX += (1 - easeOutCubic(p)) * width;
      transform.opacity *= Math.min(1, p * 1.6);
      break;

    case 'slide_up':
      transform.translateY += (1 - easeOutCubic(p)) * height;
      transform.opacity *= Math.min(1, p * 1.6);
      break;

    case 'slide_down':
      transform.translateY += (1 - easeOutCubic(p)) * -height;
      transform.opacity *= Math.min(1, p * 1.6);
      break;

    case 'whip_right': {
      const k = easeOutBack(p);
      transform.translateX += (1 - k) * (-width * 0.95);
      transform.scale *= 0.92 + 0.08 * Math.min(1, p * 1.5);
      transform.opacity *= Math.min(1, p * 2.5);
      break;
    }

    case 'whip_left': {
      const k = easeOutBack(p);
      transform.translateX += (1 - k) * (width * 0.95);
      transform.scale *= 0.92 + 0.08 * Math.min(1, p * 1.5);
      transform.opacity *= Math.min(1, p * 2.5);
      break;
    }

    case 'diagonal_tl': {
      const k = easeOutCubic(p);
      transform.translateX += (1 - k) * (-width * 0.65);
      transform.translateY += (1 - k) * (-height * 0.65);
      transform.scale *= 0.65 + 0.35 * k;
      transform.opacity *= Math.min(1, p * 1.8);
      break;
    }

    case 'diagonal_br': {
      const k = easeOutCubic(p);
      transform.translateX += (1 - k) * (width * 0.65);
      transform.translateY += (1 - k) * (height * 0.65);
      transform.scale *= 0.65 + 0.35 * k;
      transform.opacity *= Math.min(1, p * 1.8);
      break;
    }

    case 'spin':
      transform.rotate += (1 - easeOutCubic(p)) * (Math.PI * (mode === 'in' ? -1 : 1));
      transform.scale *= 0.3 + 0.7 * easeOutCubic(p);
      transform.opacity *= easeOutCubic(p);
      break;

    case 'flip_in': {
      const k = easeOutQuint(p);
      transform.rotate += (1 - k) * (Math.PI * 2 * (mode === 'in' ? -1 : 1));
      transform.scale *= 0.25 + 0.75 * k;
      transform.opacity *= Math.min(1, p * 2);
      break;
    }

    case 'swing_in': {
      const damping = Math.pow(1 - p, 2);
      transform.rotate += Math.sin(p * Math.PI * 3.5) * 0.42 * damping * dir;
      transform.scale *= 0.85 + 0.15 * easeOutCubic(p);
      transform.opacity *= Math.min(1, p * 2.4);
      break;
    }

    case 'shake':
      if (p < 0.92) {
        const shakeFreq = 44;
        const amplitude = (1 - p) * 28;
        transform.translateX += Math.sin(p * shakeFreq) * amplitude;
        transform.translateY += Math.cos(p * shakeFreq * 1.3) * amplitude * 0.55;
      }
      break;

    case 'flash':
      if (p < 0.82) {
        transform.brightness += (1 - p) * 2.6;
      }
      transform.opacity *= Math.min(1, p * 2.5);
      break;

    default:
      break;
  }
}
