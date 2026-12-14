import React, { useRef, useEffect, useState, useMemo, memo } from 'react';

// Cache global en memoria para no recalcular ondas de sonido del mismo archivo
const globalWaveformCache = new Map();

// Ancho máximo por canvas para evitar exceder el límite de textura GPU (16384px)
const CHUNK_WIDTH = 1200;

const WaveformCanvasChunk = memo(function WaveformCanvasChunk({
  chunkWidth,
  chunkHeight,
  chunkStartX,
  totalWidth,
  duration,
  offset,
  speed = 1,
  peaks,
  clipId,
  color,
  muted
}) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    // 1x DPR para formas de onda: 4x menos memoria GPU y 4x más rápido al dibujar sin pérdida visual en barras de 2px
    const w = Math.max(1, Math.floor(chunkWidth));
    const h = Math.max(1, Math.floor(chunkHeight));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, w, h);

    const barWidth = 2;
    const gap = 1.5;
    const step = barWidth + gap;
    const numBars = Math.floor(w / step);
    if (numBars <= 0) return;

    const centerY = h / 2;

    // Línea central de audio (guía sutil)
    ctx.fillStyle = muted ? 'rgba(156, 163, 175, 0.15)' : 'rgba(0, 240, 255, 0.12)';
    ctx.fillRect(0, centerY - 0.5, w, 1);

    const hasRealPeaks = peaks && peaks.length > 0;

    // Gradiente vertical para aspecto moderno
    const gradient = ctx.createLinearGradient(0, 2, 0, h - 2);
    if (muted) {
      gradient.addColorStop(0, '#64748b');
      gradient.addColorStop(0.5, '#475569');
      gradient.addColorStop(1, '#64748b');
    } else {
      gradient.addColorStop(0, color);
      gradient.addColorStop(0.5, '#38bdf8');
      gradient.addColorStop(1, color);
    }
    ctx.fillStyle = gradient;

    const invTotalWidth = 1 / Math.max(1, totalWidth);
    const maxH = Math.max(4, h - 6);
    const fallbackSeed = clipId.charCodeAt(clipId.length - 1) || 1;

    // Un solo beginPath() + rect() + un único fill() por bloque (10x-20x más rápido que un fill() por barra)
    ctx.beginPath();
    for (let i = 0; i < numBars; i++) {
      const localX = i * step;
      const globalX = chunkStartX + localX;
      let amp;

      if (hasRealPeaks) {
        const timeInAudio = offset + globalX * invTotalWidth * duration * speed;
        const sampleIdx = (timeInAudio * 20) | 0;
        amp = sampleIdx >= 0 && sampleIdx < peaks.length ? peaks[sampleIdx] : 0.05;
      } else {
        const globalBarIndex = (globalX / step) | 0;
        const t = globalBarIndex * 0.15 + fallbackSeed;
        amp = 0.15 + 0.35 * Math.abs(Math.sin(t)) + 0.25 * Math.abs(Math.cos(t * 2.3));
      }

      const barH = Math.max(2.5, Math.min(maxH, amp * maxH));
      const y = centerY - barH * 0.5;
      ctx.rect(localX, y, barWidth, barH);
    }
    ctx.fill();
  }, [chunkWidth, chunkHeight, chunkStartX, totalWidth, duration, offset, speed, peaks, clipId, color, muted]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        position: 'absolute',
        left: `${chunkStartX}px`,
        top: 0,
        width: `${chunkWidth}px`,
        height: `${chunkHeight}px`
      }}
      className="pointer-events-none select-none"
    />
  );
});

function AudioWaveformComponent({
  clip,
  zoom,
  height = 44,
  color = '#00F0FF',
  muted = false
}) {
  const [realPeaks, setRealPeaks] = useState(() => {
    return clip?.path && globalWaveformCache.has(clip.path)
      ? globalWaveformCache.get(clip.path)
      : null;
  });

  const totalWidth = Math.max(10, Math.floor(clip.duration * zoom));

  // Cargar ondas de sonido reales mediante FFmpeg
  useEffect(() => {
    if (!clip?.path) return;
    if (globalWaveformCache.has(clip.path)) {
      setRealPeaks(globalWaveformCache.get(clip.path));
      return;
    }

    let isMounted = true;
    if (window.cortexAPI?.getWaveform) {
      window.cortexAPI.getWaveform(clip.path).then((peaks) => {
        if (!isMounted) return;
        if (peaks && peaks.length > 0) {
          globalWaveformCache.set(clip.path, peaks);
          setRealPeaks(peaks);
        }
      }).catch(() => {});
    }

    return () => {
      isMounted = false;
    };
  }, [clip?.path]);

  // Dividir en chunks para evitar límites de textura GPU en HTML5 Canvas
  const numChunks = Math.max(1, Math.ceil(totalWidth / CHUNK_WIDTH));
  const chunks = useMemo(() => {
    const list = [];
    for (let i = 0; i < numChunks; i++) {
      const chunkStartX = i * CHUNK_WIDTH;
      const chunkWidth = Math.min(CHUNK_WIDTH, totalWidth - chunkStartX);
      if (chunkWidth > 0) {
        list.push({
          index: i,
          startX: chunkStartX,
          width: chunkWidth
        });
      }
    }
    return list;
  }, [totalWidth, numChunks]);

  return (
    <div
      style={{ width: `${totalWidth}px`, height: `${height}px` }}
      className="absolute inset-0 pointer-events-none select-none overflow-hidden"
    >
      {chunks.map((ch) => (
        <WaveformCanvasChunk
          key={`${clip.id}_chunk_${ch.index}`}
          chunkWidth={ch.width}
          chunkHeight={height}
          chunkStartX={ch.startX}
          totalWidth={totalWidth}
          duration={clip.duration}
          offset={clip.offset || 0}
          speed={Number(clip.speed) > 0 ? Number(clip.speed) : 1}
          peaks={realPeaks}
          clipId={clip.id}
          color={color}
          muted={muted}
        />
      ))}
    </div>
  );
}

// Comparador estricto: mover el clip en el eje X (clip.start) NO redibuja ninguna onda de sonido
const AudioWaveform = memo(AudioWaveformComponent, (prev, next) => (
  prev.zoom === next.zoom &&
  prev.height === next.height &&
  prev.color === next.color &&
  prev.muted === next.muted &&
  prev.clip?.id === next.clip?.id &&
  prev.clip?.path === next.clip?.path &&
  prev.clip?.duration === next.clip?.duration &&
  (prev.clip?.offset || 0) === (next.clip?.offset || 0) &&
  (prev.clip?.speed || 1) === (next.clip?.speed || 1)
));

export default AudioWaveform;
