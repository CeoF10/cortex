import React, { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import { 
  Play, 
  Pause, 
  RotateCcw, 
  RotateCw, 
  Volume2, 
  VolumeX, 
  Maximize, 
  Minimize 
} from 'lucide-react';
import { formatTimecode } from '../utils/timeFormat';
import { calculateClipAnimation } from '../utils/animations';
import { isTypingTarget } from '../utils/dom';
import { normalizeMediaUrl } from '../utils/mediaUrl';
import { drawTransition, getLayerCanvas } from '../utils/transitions';
import { getClipFilterParams, buildCssFilter, vignetteDarkness, getTrackTransitions } from '../../shared/effects.mjs';

const MAX_ACTIVE_VIDEO_ELEMENTS = 6;
const MAX_ACTIVE_AUDIO_ELEMENTS = 6;
const MEDIA_POOL_BUCKET_SEC = 4;

function releaseMediaElement(el) {
  if (!el) return;
  if (typeof el.pause === 'function') {
    try { el.pause(); } catch {}
  }
  if (el.tagName === 'VIDEO' || el.tagName === 'AUDIO') {
    try {
      el.removeAttribute('src');
      el.load();
    } catch {}
  }
  if (el.parentNode) el.parentNode.removeChild(el);
}

export default function CanvasPlayer({
  currentTime,
  setCurrentTime,
  totalDuration,
  isPlaying,
  setIsPlaying,
  aspectRatio,
  tracks,
  onUpdateClipDuration
}) {
  const containerRef = useRef(null);
  const videoLayerRef = useRef(null);
  const activeCanvas = useRef(null);
  const overlayCanvasRef = useRef(null);

  const [isMuted, setIsMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isExpandedFallback, setIsExpandedFallback] = useState(false);
  const isFullView = isFullscreen || isExpandedFallback;

  // Pool de elementos multimedia (almacenados por clip.id y por url)
  const mediaElementsRef = useRef(new Map());
  const renderFrameRef = useRef(null);
  const hadMainCanvasContentRef = useRef(false);
  const hadOverlayTextRef = useRef(false);
  const lastOverlaySigRef = useRef('');

  // Ref que mantiene la posición exacta de tiempo sin provocar re-renders del bucle
  // Durante la reproducción el bucle es la fuente de verdad: sincronizar desde props solo en pausa
  // (si no, un render atrasado puede devolver el cabezal a un frame anterior).
  // Solo se copia cuando la prop cambia de verdad (un seek), no al re-renderizar con un valor viejo.
  const currentTimeRef = useRef(currentTime);
  const lastPropTimeRef = useRef(currentTime);
  if (currentTime !== lastPropTimeRef.current) {
    lastPropTimeRef.current = currentTime;
    // En reproducción, los valores publicados por el propio bucle van como mucho ~1 frame atrasados;
    // un salto mayor es un seek del usuario (clic en la regla, J/L, etc.).
    if (!isPlaying || Math.abs(currentTime - currentTimeRef.current) > 0.25) {
      currentTimeRef.current = currentTime;
    }
  }

  const isMutedRef = useRef(isMuted);
  isMutedRef.current = isMuted;

  const allClips = useMemo(() => {
    return tracks.flatMap((t) => t.clips);
  }, [tracks]);

  // Ventana deslizante cuantizada cada 4s: evita abrir decenas de pipelines GStreamer/NVDEC a la vez
  // en videos largos (15+ min con múltiples cortes), previniendo lentitud y bloqueos de WebKitWebProcess.
  const mediaBucket = Math.floor(Math.max(0, currentTime) / MEDIA_POOL_BUCKET_SEC);

  const windowedClips = useMemo(() => {
    const center = mediaBucket * MEDIA_POOL_BUCKET_SEC + MEDIA_POOL_BUCKET_SEC / 2;
    const winStart = mediaBucket * MEDIA_POOL_BUCKET_SEC - 4;
    const winEnd = mediaBucket * MEDIA_POOL_BUCKET_SEC + 14;
    const imgStart = winStart - 30;
    const imgEnd = winEnd + 30;

    const distToCenter = (c) => {
      const end = c.start + c.duration;
      if (center >= c.start && center <= end) return 0;
      return center < c.start ? c.start - center : center - end;
    };

    const videos = [];
    const audios = [];
    const images = [];

    for (let i = 0; i < allClips.length; i++) {
      const c = allClips[i];
      const end = c.start + c.duration;
      if (c.type === 'video') {
        if (end >= winStart && c.start <= winEnd) videos.push(c);
      } else if (c.type === 'audio') {
        if (end >= winStart && c.start <= winEnd) audios.push(c);
      } else if (c.type === 'image') {
        if (end >= imgStart && c.start <= imgEnd) images.push(c);
      }
    }

    if (videos.length > MAX_ACTIVE_VIDEO_ELEMENTS) {
      videos.sort((a, b) => distToCenter(a) - distToCenter(b));
      videos.length = MAX_ACTIVE_VIDEO_ELEMENTS;
    }
    if (audios.length > MAX_ACTIVE_AUDIO_ELEMENTS) {
      audios.sort((a, b) => distToCenter(a) - distToCenter(b));
      audios.length = MAX_ACTIVE_AUDIO_ELEMENTS;
    }

    return [...videos, ...audios, ...images];
  }, [allClips, mediaBucket]);

  // Índice clip -> pista silenciada, para no buscar la pista de cada clip en cada frame
  const mutedClipIds = useMemo(() => {
    const ids = new Set();
    tracks.forEach((t) => {
      if (t.muted) t.clips.forEach((c) => ids.add(c.id));
    });
    return ids;
  }, [tracks]);

  const getCanvasDimensions = useCallback(() => {
    switch (aspectRatio) {
      case '9:16':
        return { width: 1080, height: 1920 };
      case '1:1':
        return { width: 1080, height: 1080 };
      case '16:9':
      default:
        return { width: 1920, height: 1080 };
    }
  }, [aspectRatio]);

  // Liberar todos los pipelines multimedia al desmontar el reproductor (ej. al volver a Inicio)
  useEffect(() => {
    const map = mediaElementsRef.current;
    return () => {
      const unique = new Set(map.values());
      map.clear();
      unique.forEach(releaseMediaElement);
    };
  }, []);

  // Carga y precalentamiento acotado de elementos multimedia (solo los cercanos al cabezal)
  useEffect(() => {
    const map = mediaElementsRef.current;
    const activeKeys = new Set();

    windowedClips.forEach((clip) => {
      const src = normalizeMediaUrl(clip.url, clip.path);
      if (!src) return;
      activeKeys.add(clip.id);

      if (!map.has(clip.id)) {
        if (clip.type === 'video') {
          const v = document.createElement('video');
          v.crossOrigin = 'anonymous';
          v.playsInline = true;
          v.src = src;
          v.preload = 'auto';
          v.muted = isMutedRef.current;
          // Renderizado GPU zero-copy directamente en el compositor (evita ctx.drawImage 1920x1080 en CPU/Cairo)
          v.style.position = 'absolute';
          v.style.inset = '0';
          v.style.width = '100%';
          v.style.height = '100%';
          v.style.objectFit = 'contain';
          v.style.pointerEvents = 'none';
          v.style.display = 'none';
          v.style.transformOrigin = 'center center';
          v.style.willChange = 'transform, opacity';
          if (videoLayerRef.current) {
            videoLayerRef.current.appendChild(v);
          }
          v.onloadedmetadata = () => {
            if (v.duration && isFinite(v.duration) && onUpdateClipDuration) {
              onUpdateClipDuration(clip.id, v.duration);
            }
            // Posicionar en el frame exacto del cabezal (o en el offset inicial si aún no llega)
            const cur = currentTimeRef.current;
            const speed = Number(clip.speed) > 0 ? Number(clip.speed) : 1;
            const initOffset = Number(clip.offset) || 0;
            const desired =
              cur >= clip.start && cur < clip.start + clip.duration
                ? (cur - clip.start) * speed + initOffset
                : initOffset;
            if (desired > 0.05 && v.paused) {
              try {
                v.currentTime = Math.min(desired, Math.max(0, (v.duration || desired) - 0.02));
              } catch {}
            }
          };
          // En pausa el canvas/video se sincroniza cuando el frame pedido ya está decodificado
          const repaintIfPaused = () => {
            if (v.paused) renderFrameRef.current?.();
          };
          v.addEventListener('loadeddata', repaintIfPaused);
          v.addEventListener('canplay', repaintIfPaused);
          v.addEventListener('seeked', repaintIfPaused);
          map.set(clip.id, v);
        } else if (clip.type === 'audio') {
          const a = document.createElement('audio');
          a.crossOrigin = 'anonymous';
          a.src = src;
          a.preload = 'auto';
          a.muted = isMutedRef.current;
          a.onloadedmetadata = () => {
            if (a.duration && isFinite(a.duration) && onUpdateClipDuration) {
              onUpdateClipDuration(clip.id, a.duration);
            }
          };
          map.set(clip.id, a);
        } else if (clip.type === 'image') {
          const img = new Image();
          if (src.startsWith('http://') || src.startsWith('https://') || src.startsWith('media://')) {
            img.crossOrigin = 'anonymous';
          }
          // Renderizado GPU directo en capa DOM para respetar el orden exacto de pistas y filtros arriba/abajo
          img.draggable = false;
          img.style.position = 'absolute';
          img.style.inset = '0';
          img.style.width = '100%';
          img.style.height = '100%';
          img.style.objectFit = 'contain';
          img.style.pointerEvents = 'none';
          img.style.display = 'none';
          img.style.transformOrigin = 'center center';
          img.style.willChange = 'transform, opacity';
          if (videoLayerRef.current) {
            videoLayerRef.current.appendChild(img);
          }
          img.onload = () => {
            renderFrameRef.current?.();
          };
          img.onerror = () => console.warn('Error cargando imagen en canvas:', src);
          img.src = src;
          map.set(clip.id, img);
          if (img.complete) {
            renderFrameRef.current?.();
          }
        }
      } else if (clip.type === 'video' || clip.type === 'image') {
        const existingEl = map.get(clip.id);
        if (existingEl && videoLayerRef.current && existingEl.parentNode !== videoLayerRef.current) {
          videoLayerRef.current.appendChild(existingEl);
        }
      }
    });

    // Liberar pipelines GStreamer/NVDEC fuera de la ventana activa inmediatamente
    const removedEls = new Set();
    for (const [key, el] of map.entries()) {
      if (!activeKeys.has(key)) {
        map.delete(key);
        if (el) removedEls.add(el);
      }
    }
    if (removedEls.size > 0) {
      const stillReferenced = new Set(map.values());
      removedEls.forEach((el) => {
        if (!stillReferenced.has(el)) {
          releaseMediaElement(el);
        }
      });
    }
  }, [windowedClips, onUpdateClipDuration]);

  // Sincronización de mute
  useEffect(() => {
    mediaElementsRef.current.forEach((el) => {
      if (el) el.muted = isMuted;
    });
  }, [isMuted]);

  // Transiciones activas por pista y ventanas en las que un video debe quedarse congelado
  // (antes de empezar o después de terminar) porque participa en una transición
  const transitionsByTrack = useMemo(() => {
    const map = new Map();
    tracks.forEach((t) => {
      const pairs = getTrackTransitions(t);
      if (pairs.length) map.set(t.id, pairs);
    });
    return map;
  }, [tracks]);

  const holdWindows = useMemo(() => {
    const map = new Map();
    transitionsByTrack.forEach((pairs) => {
      pairs.forEach(({ from, to, cut, duration }) => {
        const half = duration / 2;
        map.set(from.id, { ...(map.get(from.id) || {}), after: cut + half });
        map.set(to.id, { ...(map.get(to.id) || {}), before: cut - half });
      });
    });
    return map;
  }, [transitionsByTrack]);

  // Tiempo de medio al que congelar/precalentar un video fuera de su rango para que las transiciones
  // nunca mezclen contra negro al decodificar el primer frame del clip entrante
  const getHeldMediaTime = useCallback((clip, t) => {
    const win = holdWindows.get(clip.id);
    if (!win) return null;
    const offset = clip.offset || 0;
    const speed = Number(clip.speed) > 0 ? Number(clip.speed) : 1;
    if (win.before !== undefined && t >= win.before - 1.5 && t < clip.start) return offset;
    const end = clip.start + clip.duration;
    if (win.after !== undefined && t >= end && t < win.after) return offset + Math.max(0, clip.duration * speed - 0.04);
    return null;
  }, [holdWindows]);

  // Dibuja un video o imagen con su animación, transformación, filtro de color y viñeta
  const drawVisualClip = useCallback((ctx, clip, time, width, height) => {
    const map = mediaElementsRef.current;
    const normalizedSrc = normalizeMediaUrl(clip.url, clip.path);
    let mediaEl =
      map.get(clip.id) ||
      (normalizedSrc ? map.get(normalizedSrc) : null) ||
      map.get(clip.url) ||
      (clip.path ? map.get(clip.path) : null);

    // Auto-crear / cargar imagen si todavía no existe o si no ha terminado de cargar
    if (clip.type === 'image') {
      if (!mediaEl) {
        const src = normalizedSrc;
        if (src) {
          mediaEl = new Image();
          if (src.startsWith('http://') || src.startsWith('https://') || src.startsWith('media://')) {
            mediaEl.crossOrigin = 'anonymous';
          }
          mediaEl.onload = () => renderFrameRef.current?.();
          mediaEl.onerror = () => console.warn('Error cargando imagen:', src);
          mediaEl.src = src;
          map.set(clip.id, mediaEl);
        }
      } else if (!mediaEl.complete) {
        mediaEl.onload = () => renderFrameRef.current?.();
      }
    }

    if (!mediaEl) return;
    let srcW;
    let srcH;
    if (clip.type === 'image') {
      if (!(mediaEl.complete || mediaEl.naturalWidth > 0)) return;
      srcW = mediaEl.naturalWidth || 1;
      srcH = mediaEl.naturalHeight || 1;
    } else {
      if (mediaEl.readyState < 2) return;
      srcW = mediaEl.videoWidth || 1;
      srcH = mediaEl.videoHeight || 1;
    }

    const srcAspect = srcW / srcH;
    const canvasAspect = width / height;
    let dw = width;
    let dh = height;
    if (srcAspect > canvasAspect) {
      dh = width / srcAspect;
    } else {
      dw = height * srcAspect;
    }

    const relTime = time - clip.start;
    const anim = calculateClipAnimation(clip, relTime, clip.duration, width, height);
    const params = getClipFilterParams(clip);
    params.brightness *= anim.brightness;

    // Con viñeta se pinta en una capa propia para oscurecer solo los píxeles del clip
    const useLayer = params.vignette > 0.001;
    const target = useLayer ? getLayerCanvas('vignette', width, height).getContext('2d') : ctx;
    if (useLayer) target.clearRect(0, 0, width, height);

    target.save();
    const cssFilter = buildCssFilter(params);
    if (cssFilter !== 'none' && typeof target.filter === 'string') {
      target.filter = cssFilter;
    }
    const userScale = clip.scale !== undefined ? clip.scale : 1;
    const userPosX = clip.posX !== undefined ? (width * clip.posX) / 100 : 0;
    const userPosY = clip.posY !== undefined ? (height * clip.posY) / 100 : 0;

    target.globalAlpha = Math.max(0, Math.min(1, (clip.opacity ?? 1) * anim.opacity));
    target.translate(width / 2 + anim.translateX + userPosX, height / 2 + anim.translateY + userPosY);
    if (anim.rotate) target.rotate(anim.rotate);
    const finalScale = anim.scale * userScale;
    if (finalScale !== 1) target.scale(finalScale, finalScale);

    target.drawImage(mediaEl, -dw / 2, -dh / 2, dw, dh);

    if (useLayer) {
      // Misma curva cos^4 que el filtro vignette de FFmpeg, medida desde el centro del clip
      target.filter = 'none';
      target.globalAlpha = 1;
      target.globalCompositeOperation = 'source-atop';
      const radius = Math.hypot(dw / 2, dh / 2);
      const gradient = target.createRadialGradient(0, 0, 0, 0, 0, radius);
      for (let i = 0; i <= 10; i++) {
        const r = i / 10;
        gradient.addColorStop(r, `rgba(0,0,0,${vignetteDarkness(params.vignette, r).toFixed(4)})`);
      }
      target.fillStyle = gradient;
      target.fillRect(-dw / 2, -dh / 2, dw, dh);
    }
    target.restore();

    if (useLayer) ctx.drawImage(target.canvas, 0, 0);
  }, []);

  // Render loop híbrido GPU: videos normales se componen directo por hardware en DOM (cero drawImage CPU),
  // mientras transiciones, imágenes, viñetas y subtítulos se pintan bajo demanda en Canvas.
  const renderFrame = useCallback((timeOverride = null) => {
    const time = timeOverride !== null ? timeOverride : currentTimeRef.current;
    const canvas = activeCanvas.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { width, height } = getCanvasDimensions();

    // 1. Clasificar pistas visuales activas (videos, imágenes, transiciones) y capas de filtro
    const items = [];
    const activeFilterClips = [];
    const activeTexts = [];
    for (let trackIndex = 0; trackIndex < tracks.length; trackIndex++) {
      const track = tracks[trackIndex];
      if (track.hidden) continue;
      let inTransition = null;
      const trackTrans = transitionsByTrack.get(track.id);
      if (trackTrans && trackTrans.length > 0) {
        for (let ti = 0; ti < trackTrans.length; ti++) {
          const tr = trackTrans[ti];
          const half = tr.duration / 2;
          if (time >= tr.cut - half && time < tr.cut + half) {
            if (!inTransition) inTransition = new Set();
            inTransition.add(tr.from.id);
            inTransition.add(tr.to.id);
            items.push({ tr, trackIndex, type: tr.to.type });
          }
        }
      }
      const clips = track.clips;
      for (let ci = 0; ci < clips.length; ci++) {
        const clip = clips[ci];
        if (time < clip.start || time >= clip.start + clip.duration) continue;
        if (clip.type === 'filter') {
          activeFilterClips.push({ clip, trackIndex });
        } else if (clip.type === 'text') {
          activeTexts.push(clip);
        } else if ((clip.type === 'video' || clip.type === 'image') && (!inTransition || !inTransition.has(clip.id))) {
          items.push({ clip, trackIndex, type: clip.type });
        }
      }
    }

    // Orden exacto de capas de arriba a abajo (estilo CapCut / Premiere):
    // Pista 1 (trackIndex = 0) está ENCIMA; pistas más abajo (trackIndex mayor) están DEBAJO.
    // Una capa de filtro en trackIndex F SOLO afecta a las pistas visuales que están DEBAJO de ella (clipTrackIndex > F).
    const totalTracks = tracks.length;
    const activeFilterEntries = activeFilterClips.map(({ clip, trackIndex }) => {
      const fp = getClipFilterParams(clip);
      return {
        trackIndex,
        css: buildCssFilter(fp),
        vignette: fp.vignette
      };
    });

    const getAboveFilterCss = (clipTrackIndex) => {
      const stack = [];
      for (let i = 0; i < activeFilterEntries.length; i++) {
        const fe = activeFilterEntries[i];
        if (fe.trackIndex < clipTrackIndex && fe.css !== 'none') {
          stack.push(fe.css);
        }
      }
      return stack;
    };

    // 1a. Componer videos e imágenes directamente en capa DOM GPU con su zIndex exacto y SOLO los filtros que estén arriba de su pista
    const map = mediaElementsRef.current;
    const videoLayer = videoLayerRef.current;
    const visibleDomEls = new Set();
    const canvasItems = [];

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.clip && (item.clip.type === 'video' || item.clip.type === 'image') && videoLayer) {
        const clip = item.clip;
        const params = getClipFilterParams(clip);
        const mediaEl =
          map.get(clip.id) ||
          map.get(normalizeMediaUrl(clip.url, clip.path)) ||
          (clip.path ? map.get(clip.path) : null);
        if (mediaEl && params.vignette <= 0.001) {
          if (mediaEl.parentNode !== videoLayer) {
            videoLayer.appendChild(mediaEl);
          }
          visibleDomEls.add(mediaEl);

          const relTime = time - clip.start;
          const anim = calculateClipAnimation(clip, relTime, clip.duration, width, height);
          params.brightness *= anim.brightness;
          const finalAlpha = Math.max(0, Math.min(1, (clip.opacity ?? 1) * anim.opacity));
          const userScale = clip.scale !== undefined ? clip.scale : 1;
          const finalScale = anim.scale * userScale;
          const txPct = (clip.posX || 0) + (anim.translateX / width) * 100;
          const tyPct = (clip.posY || 0) + (anim.translateY / height) * 100;

          const nextDisplay = 'block';
          const nextZ = String((totalTracks - item.trackIndex) * 10);
          const nextOpacity = finalAlpha.toFixed(3);
          const nextTransform =
            Math.abs(txPct) < 0.001 &&
            Math.abs(tyPct) < 0.001 &&
            Math.abs(anim.rotate) < 0.0001 &&
            Math.abs(finalScale - 1) < 0.0001
              ? 'none'
              : `translate3d(${txPct.toFixed(3)}%, ${tyPct.toFixed(3)}%, 0) rotate(${anim.rotate.toFixed(4)}rad) scale(${finalScale.toFixed(4)})`;

          const ownCss = buildCssFilter(params);
          const filterParts = [];
          if (ownCss !== 'none') filterParts.push(ownCss);
          filterParts.push(...getAboveFilterCss(item.trackIndex));
          const nextFilter = filterParts.length > 0 ? filterParts.join(' ') : 'none';

          if (mediaEl.style.display !== nextDisplay) mediaEl.style.display = nextDisplay;
          if (mediaEl.style.zIndex !== nextZ) mediaEl.style.zIndex = nextZ;
          if (mediaEl.style.opacity !== nextOpacity) mediaEl.style.opacity = nextOpacity;
          if (mediaEl.style.transform !== nextTransform) mediaEl.style.transform = nextTransform;
          if (mediaEl.style.filter !== nextFilter) mediaEl.style.filter = nextFilter;
          continue;
        }
      }
      canvasItems.push(item);
    }

    // Viñetas de capas de filtro posicionadas exactamente en el zIndex de su pista de filtro
    // (oscurecen solo las pistas de abajo, nunca las fotos/videos que estén en pistas superiores)
    if (videoLayer) {
      const existingVignettes = Array.from(videoLayer.querySelectorAll('[data-cortex-vignette="1"]'));
      let vIdx = 0;
      for (let i = 0; i < activeFilterEntries.length; i++) {
        const fe = activeFilterEntries[i];
        if (fe.vignette <= 0.001) continue;
        // Solo dibujar viñeta si realmente hay algún clip visual en pistas debajo de este filtro
        const hasVisualBelow = items.some((it) => it.trackIndex > fe.trackIndex);
        if (!hasVisualBelow) continue;

        let vEl = existingVignettes[vIdx];
        if (!vEl) {
          vEl = document.createElement('div');
          vEl.setAttribute('data-cortex-vignette', '1');
          vEl.style.position = 'absolute';
          vEl.style.inset = '0';
          vEl.style.pointerEvents = 'none';
          videoLayer.appendChild(vEl);
        }
        visibleDomEls.add(vEl);
        const zVal = String((totalTracks - fe.trackIndex) * 10 + 5);
        const bgVal = `radial-gradient(ellipse at center, rgba(0,0,0,0) 38%, rgba(0,0,0,${Math.min(0.92, fe.vignette * 0.88).toFixed(3)}) 100%)`;
        if (vEl.style.display !== 'block') vEl.style.display = 'block';
        if (vEl.style.zIndex !== zVal) vEl.style.zIndex = zVal;
        if (vEl.style.background !== bgVal) vEl.style.background = bgVal;
        vIdx++;
      }

      // Ocultar cualquier elemento DOM que no esté visible en este frame
      const children = videoLayer.children;
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (!visibleDomEls.has(child) && child.style.display !== 'none') {
          child.style.display = 'none';
        }
      }
      if (videoLayer.style.filter !== 'none') {
        videoLayer.style.filter = 'none';
      }
    }

    // 1b. Canvas auxiliar (solo para transiciones activas de 0.8s o clips con viñeta individual)
    // En WebKitGTK el canvas 2D corre en CPU/Cairo: usar resolución de vista previa (máx. 720px)
    // reduce ~7x los píxeles copiados por frame y hace las transiciones fluidas a 60 FPS
    // (el texto/subtítulos siguen a 1080p en overlayCanvas y la exportación FFmpeg a resolución nativa).
    const supportsCtxFilter = typeof ctx.filter === 'string';
    if (canvasItems.length === 0) {
      if (hadMainCanvasContentRef.current) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        hadMainCanvasContentRef.current = false;
      }
      if (canvas.style.filter !== 'none') canvas.style.filter = 'none';
    } else {
      // Ordenar de abajo (trackIndex mayor) hacia arriba (trackIndex menor)
      canvasItems.sort((a, b) => b.trackIndex - a.trackIndex);
      const previewScale = Math.min(1, 720 / Math.max(width, height));
      const fxW = Math.max(2, Math.round((width * previewScale) / 2) * 2);
      const fxH = Math.max(2, Math.round((height * previewScale) / 2) * 2);
      if (canvas.width !== fxW || canvas.height !== fxH) {
        canvas.width = fxW;
        canvas.height = fxH;
      }
      ctx.clearRect(0, 0, fxW, fxH);

      const canvasCssStack = [];
      let topCanvasTrack = totalTracks;

      for (let i = 0; i < canvasItems.length; i++) {
        const item = canvasItems[i];
        if (item.trackIndex < topCanvasTrack) topCanvasTrack = item.trackIndex;
        if (item.clip) {
          drawVisualClip(ctx, item.clip, time, fxW, fxH);
          if (!supportsCtxFilter) {
            const clipFilter = buildCssFilter(getClipFilterParams(item.clip));
            if (clipFilter !== 'none') canvasCssStack.push(clipFilter);
          }
          continue;
        }
        const { from, to, cut, duration, type } = item.tr;
        const layerA = getLayerCanvas('a', fxW, fxH);
        const layerB = getLayerCanvas('b', fxW, fxH);
        const actx = layerA.getContext('2d');
        const bctx = layerB.getContext('2d');
        actx.clearRect(0, 0, fxW, fxH);
        bctx.clearRect(0, 0, fxW, fxH);
        drawVisualClip(actx, from, Math.min(time, from.start + from.duration - 0.001), fxW, fxH);
        drawVisualClip(bctx, to, Math.max(time, to.start), fxW, fxH);
        const progress = (time - (cut - duration / 2)) / duration;
        drawTransition(ctx, type, layerA, layerB, progress, fxW, fxH);
      }

      canvasCssStack.push(...getAboveFilterCss(topCanvasTrack));
      const nextCanvasFilter = canvasCssStack.length > 0 ? canvasCssStack.join(' ') : 'none';
      const nextCanvasZ = String((totalTracks - topCanvasTrack) * 10 + 2);
      if (canvas.style.filter !== nextCanvasFilter) canvas.style.filter = nextCanvasFilter;
      if (canvas.style.zIndex !== nextCanvasZ) canvas.style.zIndex = nextCanvasZ;
      hadMainCanvasContentRef.current = true;
    }

    // 2. Renderizar Textos y Subtítulos en la capa superior (con caché de firma para evitar repintar 60 veces/s el mismo texto)
    const overlayCanvas = overlayCanvasRef.current;
    if (activeTexts.length === 0) {
      if (overlayCanvas && hadOverlayTextRef.current) {
        const octx = overlayCanvas.getContext('2d');
        if (octx) octx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
        hadOverlayTextRef.current = false;
        lastOverlaySigRef.current = '';
      }
      return;
    }

    // Calcular firma liviana del estado visible de subtítulos/textos en este frame
    const preparedTexts = activeTexts.map((t) => {
      const relTime = time - t.start;
      const hasInAnim = t.animIn && t.animIn !== 'none' && relTime < (t.animInDuration || 0.6);
      const hasOutAnim = t.animOut && t.animOut !== 'none' && (t.duration - relTime) < (t.animOutDuration || 0.6);
      const hasLoopAnim = Boolean(t.animLoop && t.animLoop !== 'none');
      const useKaraoke = t.karaoke !== undefined ? t.karaoke : !!t.isSubtitle;
      let activeWordIndex = -1;
      let words = null;

      if (useKaraoke) {
        const rawWords = (t.words && Array.isArray(t.words) && t.words.length > 0)
          ? t.words.map((w) => (typeof w === 'object' ? w.word : String(w)))
          : (t.text || '').trim().split(/\s+/);
        words = t.uppercase ? rawWords.map((w) => w.toUpperCase()) : rawWords;

        if (t.words && Array.isArray(t.words) && t.words.length > 0) {
          if (time <= t.words[0].end) {
            activeWordIndex = 0;
          } else if (time >= t.words[t.words.length - 1].start) {
            activeWordIndex = t.words.length - 1;
          } else {
            for (let i = 0; i < t.words.length; i++) {
              const w = t.words[i];
              const nextW = t.words[i + 1];
              if (time >= w.start && (!nextW || time < nextW.start)) {
                activeWordIndex = i;
                break;
              }
            }
          }
        }
        if (activeWordIndex === -1 && words.length > 0) {
          const progress = Math.max(0, Math.min(0.999, relTime / Math.max(0.1, t.duration)));
          activeWordIndex = Math.floor(progress * words.length);
        }
      }

      const animKey = (hasInAnim || hasOutAnim || hasLoopAnim) ? Math.round(relTime * 60) : 's';
      const sig = `${t.id}|${activeWordIndex}|${animKey}|${t.text || ''}|${t.fontSize || 42}|${t.fontFamily || ''}|${t.color || ''}|${t.highlightColor || ''}|${t.bgColor || ''}|${t.strokeColor || ''}|${t.strokeWidth || 0}|${t.positionX ?? 50}|${t.positionY ?? 87}|${t.uppercase ? 1 : 0}|${useKaraoke ? 1 : 0}`;
      return { t, relTime, useKaraoke, words, activeWordIndex, sig };
    });

    const overlaySig = `${width}x${height}::${preparedTexts.map((p) => p.sig).join(';')}`;
    if (overlayCanvas && hadOverlayTextRef.current && overlaySig === lastOverlaySigRef.current) {
      return;
    }

    let textCtx = ctx;
    if (overlayCanvas) {
      if (overlayCanvas.width !== width || overlayCanvas.height !== height) {
        overlayCanvas.width = width;
        overlayCanvas.height = height;
      }
      const octx = overlayCanvas.getContext('2d');
      if (octx) {
        octx.clearRect(0, 0, width, height);
        textCtx = octx;
        hadOverlayTextRef.current = true;
        lastOverlaySigRef.current = overlaySig;
      }
    }

    preparedTexts.forEach(({ t, relTime, useKaraoke, words, activeWordIndex }) => {
        const anim = calculateClipAnimation(t, relTime, t.duration, width, height);

        textCtx.save();
        textCtx.globalAlpha = Math.max(0, Math.min(1, anim.opacity));

        const fontSize = (t.fontSize || 42) * (height / 1080);
        textCtx.font = `bold ${fontSize}px ${t.fontFamily || 'Montserrat, sans-serif'}`;
        textCtx.textBaseline = 'middle';

        const posX = width * ((t.positionX !== undefined ? t.positionX : 50) / 100) + anim.translateX;
        const posY = height * ((t.positionY !== undefined ? t.positionY : 87) / 100) + anim.translateY;

        textCtx.translate(posX, posY);
        if (anim.rotate) textCtx.rotate(anim.rotate);
        if (anim.scale !== 1) textCtx.scale(anim.scale, anim.scale);

        const paddingX = 22 * (height / 1080);
        const paddingY = 12 * (height / 1080);

        if (useKaraoke) {
          const spaceWidth = textCtx.measureText(' ').width;
          const wordMetrics = words.map((w) => ({ word: w, width: textCtx.measureText(w).width }));
          const totalWidth = wordMetrics.reduce((sum, item) => sum + item.width, 0) + (words.length - 1) * spaceWidth;

          if (t.bgColor && t.bgColor !== 'transparent') {
            textCtx.fillStyle = t.bgColor;
            const radius = 8 * (height / 1080);
            const boxW = totalWidth + paddingX * 2;
            const boxH = fontSize + paddingY * 2;
            textCtx.beginPath();
            textCtx.roundRect(-boxW / 2, -boxH / 2, boxW, boxH, radius);
            textCtx.fill();
          }

          let currentX = -totalWidth / 2;
          textCtx.textAlign = 'left';

          words.forEach((w, i) => {
            const isHighlight = i === activeWordIndex;
            const wordColor = isHighlight ? (t.highlightColor || '#00E5FF') : (t.color || '#FFFFFF');
            const metrics = wordMetrics[i];

            if (isHighlight) {
              textCtx.save();
              textCtx.shadowColor = t.highlightColor || '#00E5FF';
              textCtx.shadowBlur = 12 * (height / 1080);
            }

            if (t.strokeWidth && t.strokeWidth > 0 && t.strokeColor) {
              textCtx.strokeStyle = t.strokeColor;
              textCtx.lineWidth = t.strokeWidth * (height / 1080);
              textCtx.strokeText(w, currentX, 0);
            }

            textCtx.fillStyle = wordColor;
            textCtx.fillText(w, currentX, 0);

            if (isHighlight) {
              textCtx.restore();
            }

            currentX += metrics.width + spaceWidth;
          });
        } else {
          const displayText = t.uppercase ? (t.text || '').toUpperCase() : (t.text || '');
          textCtx.textAlign = 'center';
          const metrics = textCtx.measureText(displayText);
          const textWidth = metrics.width;
          const boxHeight = fontSize + paddingY * 2;
          const boxWidth = textWidth + paddingX * 2;

          if (t.bgColor && t.bgColor !== 'transparent') {
            textCtx.fillStyle = t.bgColor;
            const radius = 8 * (height / 1080);
            textCtx.beginPath();
            textCtx.roundRect(-boxWidth / 2, -boxHeight / 2, boxWidth, boxHeight, radius);
            textCtx.fill();
          }

          if (t.strokeWidth && t.strokeWidth > 0 && t.strokeColor && t.strokeColor !== 'transparent') {
            textCtx.strokeStyle = t.strokeColor;
            textCtx.lineWidth = t.strokeWidth * (height / 1080);
            textCtx.strokeText(displayText, 0, 0);
          }

          textCtx.fillStyle = t.color || '#FFFFFF';
          textCtx.fillText(displayText, 0, 0);
        }

        textCtx.restore();
    });
  }, [tracks, transitionsByTrack, drawVisualClip, getCanvasDimensions, activeCanvas]);

  useEffect(() => {
    renderFrameRef.current = renderFrame;
  }, [renderFrame]);

  // Forzar redibujado instantáneo cuando las fuentes de Google Fonts terminen de cargar
  useEffect(() => {
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(() => {
        lastOverlaySigRef.current = '';
        renderFrame(currentTimeRef.current);
      });
    }
  }, [renderFrame]);

  // Sincronización cuando el usuario mueve el cabezal estando en PAUSA
  useEffect(() => {
    if (!isPlaying) {
      allClips.forEach((clip) => {
        if (clip.type !== 'audio' && clip.type !== 'video') return;
        const el = mediaElementsRef.current.get(clip.id) || mediaElementsRef.current.get(clip.url);
        if (!el) return;

        const speed = Number(clip.speed) > 0 ? Number(clip.speed) : 1;
        const isInside = currentTime >= clip.start && currentTime < clip.start + clip.duration;
        let targetTime = isInside ? (currentTime - clip.start) * speed + (clip.offset || 0) : getHeldMediaTime(clip, currentTime);
        if (targetTime !== null) {
          if (el.duration && isFinite(el.duration)) {
            targetTime = Math.min(targetTime, Math.max(0, el.duration - 0.02));
          }
          try {
            if (Math.abs(el.currentTime - targetTime) > 0.05) {
              el.currentTime = targetTime;
            }
          } catch {}
        }
      });
      renderFrame(currentTime);
    }
  }, [currentTime, isPlaying, allClips, renderFrame, getHeldMediaTime]);

  // Cálculo dinámico de volumen con soporte para Mute de pista, Mute de clip, Fade In y Fade Out
  const computeClipVolume = useCallback((clip, curTime) => {
    if (clip.muted || mutedClipIds.has(clip.id)) return 0;

    let vol = clip.volume !== undefined ? clip.volume : 1;
    if (vol <= 0.005) return 0;

    const relTime = curTime - clip.start;
    if (clip.fadeIn && clip.fadeIn > 0 && relTime < clip.fadeIn) {
      vol *= Math.max(0, Math.min(1, relTime / clip.fadeIn));
    }
    if (clip.fadeOut && clip.fadeOut > 0 && (clip.duration - relTime) < clip.fadeOut) {
      vol *= Math.max(0, Math.min(1, (clip.duration - relTime) / clip.fadeOut));
    }
    // HTMLMediaElement.volume lanza excepción por encima de 1
    return Math.max(0, Math.min(1, vol));
  }, [mutedClipIds]);

  // Manejo de cambio de estado isPlaying (Play / Pausa)
  useEffect(() => {
    if (!isPlaying) {
      // Publicar la posición exacta (el estado se actualiza con throttle durante la reproducción)
      if (currentTimeRef.current !== lastPropTimeRef.current) {
        setCurrentTime(currentTimeRef.current);
      }
      // Pausar todos los elementos multimedia de inmediato
      mediaElementsRef.current.forEach((el) => {
        if (el && typeof el.pause === 'function') {
          el.pause();
        }
      });
    } else {
      // Iniciar reproducción de los elementos activos en este instante
      // Si el cabezal está al final del proyecto, reiniciar limpiamente desde 0:00
      if (currentTimeRef.current >= totalDuration - 0.05 && totalDuration > 0.1) {
        currentTimeRef.current = 0;
        setCurrentTime(0);
      }
      const curTime = currentTimeRef.current;
      allClips.forEach((clip) => {
        if (clip.type !== 'audio' && clip.type !== 'video') return;
        const el = mediaElementsRef.current.get(clip.id);
        if (!el) return;

        const speed = Number(clip.speed) > 0 ? Number(clip.speed) : 1;
        const isInside = curTime >= clip.start && curTime < clip.start + clip.duration;
        if (isInside) {
          const rawTargetTime = (curTime - clip.start) * speed + (clip.offset || 0);
          const hasFiniteDur = Boolean(el.duration && isFinite(el.duration));
          // Evitar intentar reproducir si el medio físico ya llegó a su EOF real
          if (hasFiniteDur && rawTargetTime >= el.duration - 0.04) {
            return;
          }
          const targetTime = hasFiniteDur
            ? Math.min(rawTargetTime, Math.max(0, el.duration - 0.02))
            : rawTargetTime;
          try {
            if (Math.abs(el.playbackRate - speed) > 0.001) {
              el.playbackRate = speed;
            }
            if (Math.abs(el.currentTime - targetTime) > 0.1) {
              el.currentTime = targetTime;
            }
          } catch {}
          const vol = computeClipVolume(clip, curTime);
          el.volume = vol;
          el.muted = isMutedRef.current || vol === 0;
          el.play().catch(() => {});
        }
      });
    }
  }, [isPlaying, allClips, isMuted, totalDuration, computeClipVolume, setCurrentTime]);

  // Bucle maestro de reproducción limitado a 60 FPS (evita repintar 144/165 veces/s en pantallas de alta tasa)
  useEffect(() => {
    if (!isPlaying) return;

    let animId;
    let lastTime = performance.now();
    let lastPaint = 0;
    // El canvas se pinta a 60 FPS máx., y el estado de React (timeline, contadores) a ~30 FPS
    let lastStateSync = 0;
    let lastAudioClockEl = null;
    let lastAudioClockPos = -1;
    let lastAudioAdvanceAt = performance.now();
    const playableClips = allClips.filter((c) => c.type === 'audio' || c.type === 'video');
    const audioClips = playableClips.filter((c) => c.type === 'audio');

    const loop = (now) => {
      // En pantallas de 120Hz/144Hz/165Hz, limitar el repintado a ~60 FPS ahorra >60% de GPU/CPU
      if (lastPaint !== 0 && now - lastPaint < 15.5) {
        animId = requestAnimationFrame(loop);
        return;
      }
      lastPaint = now;

      const delta = Math.min(0.1, Math.max(0, (now - lastTime) / 1000));
      lastTime = now;

      let curTime = currentTimeRef.current;

      // 1. Identificar si hay un audio activo para usar como reloj maestro absoluto
      const activeAudioClip = audioClips.find(
        (c) => curTime >= c.start && curTime < c.start + c.duration
      );
      const activeAudioEl = activeAudioClip ? mediaElementsRef.current.get(activeAudioClip.id) : null;

      const activeAudioSpeed = activeAudioClip && Number(activeAudioClip.speed) > 0 ? Number(activeAudioClip.speed) : 1;
      let audioClockStalled = false;
      if (activeAudioEl) {
        if (activeAudioEl !== lastAudioClockEl || Math.abs(activeAudioEl.currentTime - lastAudioClockPos) > 0.001) {
          lastAudioClockEl = activeAudioEl;
          lastAudioClockPos = activeAudioEl.currentTime;
          lastAudioAdvanceAt = now;
        } else if (now - lastAudioAdvanceAt > 180) {
          audioClockStalled = true;
        }
      } else {
        lastAudioClockEl = null;
      }

      const audioNearEof = Boolean(
        activeAudioEl &&
          activeAudioEl.duration &&
          isFinite(activeAudioEl.duration) &&
          activeAudioEl.currentTime >= activeAudioEl.duration - 0.05
      );

      const canUseAudioClock =
        activeAudioEl &&
        !activeAudioEl.paused &&
        !activeAudioEl.ended &&
        !audioNearEof &&
        !audioClockStalled &&
        activeAudioEl.readyState >= 2 &&
        Math.abs(activeAudioEl.playbackRate - activeAudioSpeed) < 0.01;

      if (canUseAudioClock) {
        // Reloj maestro guiado por el hardware de sonido (compensado por velocidad del clip)
        curTime = activeAudioClip.start + (activeAudioEl.currentTime - (activeAudioClip.offset || 0)) / activeAudioSpeed;
      } else {
        // En ausencia de audio, durante buffer o al final de pista, avanzar mediante delta de alta precisión
        curTime = curTime + delta;
      }

      // Verificación de fin de línea de tiempo
      if (curTime >= totalDuration) {
        setIsPlaying(false);
        currentTimeRef.current = totalDuration;
        setCurrentTime(totalDuration);
        renderFrame(totalDuration);
        return;
      }

      currentTimeRef.current = curTime;
      if (now - lastStateSync >= 50) {
        lastStateSync = now;
        setCurrentTime(curTime);
      }

      // 2. Control dinámico de clips: arrancar o pausar según posición en la línea de tiempo
      playableClips.forEach((clip) => {
        const el = mediaElementsRef.current.get(clip.id);
        if (!el) return;

        const speed = Number(clip.speed) > 0 ? Number(clip.speed) : 1;
        const isInside = curTime >= clip.start && curTime < clip.start + clip.duration;
        const rawTargetMediaTime = (curTime - clip.start) * speed + (clip.offset || 0);
        const hasFiniteDur = Boolean(el.duration && isFinite(el.duration));
        const reachedSourceEof = hasFiniteDur && rawTargetMediaTime >= el.duration - 0.04;
        const targetMediaTime = hasFiniteDur
          ? Math.min(rawTargetMediaTime, Math.max(0, el.duration - 0.02))
          : rawTargetMediaTime;

        if (isInside) {
          // Si el archivo físico ya terminó (por ej. 0.05s antes que el clip), pausarlo sin bucle infinito de seek+play
          if (reachedSourceEof || el.ended) {
            if (!el.paused) el.pause();
            return;
          }

          // Ajustar velocidad de reproducción (también restablece a 1x si vuelve a velocidad normal)
          let rateApplied = true;
          if (Math.abs(el.playbackRate - speed) > 0.001) {
            try {
              el.playbackRate = speed;
            } catch {
              rateApplied = false;
            }
          }
          if (Math.abs(el.playbackRate - speed) > 0.01) {
            rateApplied = false;
          }

          const vol = computeClipVolume(clip, curTime);
          el.volume = vol;
          el.muted = isMutedRef.current || vol === 0;

          if (el.paused) {
            try {
              if (Math.abs(el.currentTime - targetMediaTime) > 0.1) {
                el.currentTime = targetMediaTime;
              }
            } catch {}
            el.play().catch(() => {});
          } else {
            // Si el clip ya está reproduciéndose y se desvía más que la tolerancia (excepto si es el audio maestro), resincronizar suavemente
            const driftTolerance = rateApplied ? Math.max(0.25, 0.2 * speed) : 0.08;
            if ((!canUseAudioClock || el !== activeAudioEl) && Math.abs(el.currentTime - targetMediaTime) > driftTolerance) {
              try { el.currentTime = targetMediaTime; } catch {}
            }
          }
        } else {
          if (!el.paused) {
            el.pause();
          }
          // Congelar el primer/último frame si el clip participa en una transición
          // (evitar seek hacia atrás cuando el clip saliente acaba de terminar, que traba GStreamer H.264)
          const held = getHeldMediaTime(clip, curTime);
          if (held !== null) {
            const isAfterEnd = curTime >= clip.start + clip.duration;
            const alreadyAtEnd = isAfterEnd && Math.abs(el.currentTime - held) < 0.25;
            if (!alreadyAtEnd && Math.abs(el.currentTime - held) > 0.12) {
              try { el.currentTime = held; } catch {}
            }
          }
        }
      });

      renderFrame(curTime);
      animId = requestAnimationFrame(loop);
    };

    animId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(animId);
  }, [isPlaying, totalDuration, allClips, renderFrame, setCurrentTime, setIsPlaying, computeClipVolume, getHeldMediaTime]);

  // Sincronizar estado de pantalla completa nativa y permitir salir con Escape en modo expandido
  useEffect(() => {
    const onFullscreenChange = () => {
      const active = document.fullscreenElement === containerRef.current;
      setIsFullscreen(active);
      if (active) setIsExpandedFallback(false);
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  const seekBy = useCallback((deltaSeconds) => {
    const next = Math.max(0, Math.min(totalDuration, Math.round((currentTimeRef.current + deltaSeconds) * 1000) / 1000));
    currentTimeRef.current = next;
    setCurrentTime(next);
  }, [totalDuration, setCurrentTime]);

  // Atajos de teclado profesionales (Espacio, J, K, L, Flechas frame por frame, Mute, Escape)
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (isTypingTarget(e.target)) return;

      if (e.key === 'Escape' && isExpandedFallback) {
        e.preventDefault();
        setIsExpandedFallback(false);
        if (window.cortexAPI?.setFullscreen) {
          window.cortexAPI.setFullscreen(false).catch(() => {});
        }
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        setIsPlaying((prev) => !prev);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        // 1 frame atrás (1/30s = ~0.033s)
        seekBy(-0.0333);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        // 1 frame adelante
        seekBy(0.0333);
      } else if (e.key === 'j' || e.key === 'J') {
        e.preventDefault();
        seekBy(-1.0);
      } else if (e.key === 'k' || e.key === 'K') {
        e.preventDefault();
        setIsPlaying(false);
      } else if (e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        seekBy(1.0);
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        setIsMuted((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isExpandedFallback, seekBy, setIsPlaying]);

  const toggleFullscreen = async () => {
    if (!containerRef.current) return;
    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch {
        setIsFullscreen(false);
      }
      if (window.cortexAPI?.setFullscreen) {
        window.cortexAPI.setFullscreen(false).catch(() => {});
      }
      setIsExpandedFallback(false);
      return;
    }
    if (isExpandedFallback) {
      setIsExpandedFallback(false);
      if (window.cortexAPI?.setFullscreen) {
        window.cortexAPI.setFullscreen(false).catch(() => {});
      }
      return;
    }
    if (window.cortexAPI?.setFullscreen) {
      try {
        await window.cortexAPI.setFullscreen(true);
        setIsExpandedFallback(true);
        return;
      } catch {
        // continuar con Web Fullscreen / modo expandido
      }
    }
    try {
      if (typeof containerRef.current.requestFullscreen === 'function') {
        await containerRef.current.requestFullscreen();
        setIsFullscreen(true);
        return;
      }
    } catch {
      // Si el entorno bloquea Fullscreen API, ampliar el reproductor a toda la ventana
    }
    setIsExpandedFallback(true);
  };

  return (
    <div
      ref={containerRef}
      className={`studio-player bg-[#0d0d10] flex flex-col items-center justify-center overflow-hidden select-none ${
        isExpandedFallback
          ? 'is-fullscreen fixed inset-0 z-[90] !w-screen !h-screen !rounded-none !bg-black'
          : isFullscreen
          ? 'is-fullscreen w-screen h-screen bg-black'
          : 'flex-1 min-w-0 relative'
      }`}
    >
      {!isFullView && (
        <div className="studio-player-heading">
          <span>Reproductor</span>
          <span>{aspectRatio} · Vista previa</span>
        </div>
      )}
      <div
        className={`studio-player-stage flex-1 min-h-0 w-full flex items-center justify-center relative ${
          isFullView ? 'p-0 bg-black' : 'px-4 py-2'
        }`}
      >
        <div
          className={`relative isolate overflow-hidden bg-black flex items-center justify-center ${
            isFullView ? '' : 'rounded shadow-2xl'
          }`}
          style={{
            width:
              aspectRatio === '9:16'
                ? 'min(100cqw, calc(100cqh * 9 / 16))'
                : aspectRatio === '1:1'
                ? 'min(100cqw, 100cqh)'
                : 'min(100cqw, calc(100cqh * 16 / 9))',
            height:
              aspectRatio === '9:16'
                ? 'min(100cqh, calc(100cqw * 16 / 9))'
                : aspectRatio === '1:1'
                ? 'min(100cqh, 100cqw)'
                : 'min(100cqh, calc(100cqw * 9 / 16))'
          }}
        >
          <div
            ref={videoLayerRef}
            style={{ zIndex: 10 }}
            className="absolute inset-0 isolate w-full h-full overflow-hidden cursor-pointer"
            onClick={() => setIsPlaying(!isPlaying)}
          />
          <canvas
            ref={activeCanvas}
            style={{ zIndex: 20 }}
            className="absolute inset-0 w-full h-full block pointer-events-none"
          />
          <canvas
            ref={overlayCanvasRef}
            style={{ zIndex: 30 }}
            className="absolute inset-0 w-full h-full block pointer-events-none"
          />

          {!isPlaying && (
            <div
              onClick={() => setIsPlaying(true)}
              style={{ zIndex: 40 }}
              className="absolute inset-0 flex items-center justify-center cursor-pointer group"
            >
              <div className="w-14 h-14 rounded-full bg-black/50 backdrop-blur-sm border border-white/15 text-slate-100 flex items-center justify-center shadow-lg group-hover:scale-110 transition-transform">
                <Play className="w-7 h-7 ml-1 fill-current" />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Barra de control y transporte del reproductor (flotante sobre el video en pantalla completa) */}
      <div
        className={`studio-player-controls w-full flex items-center justify-between px-5 z-20 flex-shrink-0 transition-opacity ${
          isFullView
            ? `absolute bottom-0 left-0 right-0 h-16 bg-gradient-to-t from-black/90 via-black/55 to-transparent ${
                isPlaying ? 'opacity-0 hover:opacity-100' : 'opacity-100'
              }`
            : 'h-14 bg-transparent'
        }`}
      >
        <div className="flex items-center space-x-2 text-xs font-mono text-gray-300">
          <span className="text-cyan-400 font-bold">{formatTimecode(currentTime)}</span>
          <span className="text-gray-600">/</span>
          <span>{formatTimecode(totalDuration)}</span>
        </div>

        <div className="flex items-center space-x-3">
          <button
            type="button"
            onClick={() => seekBy(-1)}
            title="Retroceder 1s (J)"
            className="p-1.5 rounded-lg hover:bg-[#25252f] text-gray-400 hover:text-white transition-colors"
          >
            <RotateCcw className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => setIsPlaying(!isPlaying)}
            title={isPlaying ? 'Pausar (Espacio)' : 'Reproducir (Espacio)'}
            className="w-9 h-9 rounded-full bg-cyan-500 hover:bg-cyan-400 text-black flex items-center justify-center shadow-md transition-all active:scale-95"
          >
            {isPlaying ? (
              <Pause className="w-5 h-5 fill-black" />
            ) : (
              <Play className="w-5 h-5 ml-0.5 fill-black" />
            )}
          </button>

          <button
            type="button"
            onClick={() => seekBy(1)}
            title="Adelantar 1s (L)"
            className="p-1.5 rounded-lg hover:bg-[#25252f] text-gray-400 hover:text-white transition-colors"
          >
            <RotateCw className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center space-x-2">
          <button
            type="button"
            onClick={() => setIsMuted(!isMuted)}
            title={isMuted ? 'Activar sonido (M)' : 'Silenciar (M)'}
            className="p-1.5 rounded-lg hover:bg-[#25252f] text-gray-400 hover:text-white transition-colors"
          >
            {isMuted ? <VolumeX className="w-4 h-4 text-red-400" /> : <Volume2 className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={toggleFullscreen}
            title={isFullView ? 'Salir de pantalla completa (Esc)' : 'Pantalla completa'}
            className="p-1.5 rounded-lg hover:bg-[#25252f] text-gray-400 hover:text-white transition-colors"
          >
            {isFullView ? <Minimize className="w-4 h-4 text-cyan-400" /> : <Maximize className="w-4 h-4" />}
          </button>
        </div>
      </div>
    </div>
  );
}
