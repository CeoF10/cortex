import React, { useEffect, useRef, memo } from 'react';
import { Check, Wand2, Layers, X, Plus } from 'lucide-react';
import {
  FILTER_PRESETS,
  TRANSITIONS,
  IDENTITY_FILTER,
  buildCssFilter,
  DEFAULT_TRANSITION_DURATION,
  MAX_TRANSITION_DURATION
} from '../../shared/effects.mjs';
import { drawTransition } from '../utils/transitions';

// Paisaje de muestra para las miniaturas cuando el clip no tiene imagen propia
const SAMPLE_IMAGE =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 100">
      <defs>
        <linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3b82f6"/><stop offset="1" stop-color="#fbbf24"/></linearGradient>
      </defs>
      <rect width="160" height="100" fill="url(#s)"/>
      <circle cx="118" cy="38" r="14" fill="#fde68a"/>
      <path d="M0 78 L40 48 L70 70 L104 40 L160 82 L160 100 L0 100 Z" fill="#15803d"/>
      <path d="M0 92 L56 72 L110 90 L160 80 L160 100 L0 100 Z" fill="#166534"/>
    </svg>`
  );

function presetParams(preset) {
  return { ...IDENTITY_FILTER, ...preset.params };
}

const TabHint = ({ children }) => (
  <p className="text-[11px] text-gray-500 leading-snug">{children}</p>
);

export const FiltersTab = memo(function FiltersTab({
  selectedClip,
  mediaPool = [],
  onApplyFilter,
  onAddFilterToTimeline
}) {
  const isFilterClipSelected = selectedClip?.type === 'filter';
  const activeId = isFilterClipSelected ? selectedClip.filterId || 'none' : null;
  const thumb =
    (selectedClip && selectedClip.thumbnail) ||
    mediaPool.find((m) => m.thumbnail)?.thumbnail ||
    SAMPLE_IMAGE;

  return (
    <div className="flex-1 flex flex-col p-3 overflow-y-auto gap-3">
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-gray-300 uppercase tracking-wider">
          <Wand2 className="w-3.5 h-3.5 text-amber-400" />
          <span>Filtros ({FILTER_PRESETS.length - 1})</span>
        </div>
        {isFilterClipSelected ? (
          <TabHint>
            Capa «{selectedClip.name || 'Filtro'}» seleccionada: haz clic para cambiar su estilo, o pulsa + / arrastra para añadir otra capa.
          </TabHint>
        ) : (
          <TabHint>
            Haz clic o arrastra un filtro a la línea de tiempo para añadir una capa de filtro ajustable (como en CapCut).
          </TabHint>
        )}
      </div>

      <div className="grid grid-cols-3 gap-2 content-start">
        {FILTER_PRESETS.map((preset) => {
          const params = presetParams(preset);
          const isActive = preset.id === activeId;
          const displayName = preset.id === 'none' ? 'Ajuste libre' : preset.name;
          return (
            <div
              key={preset.id}
              role="button"
              tabIndex={0}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'copy';
                e.dataTransfer.setData('application/x-cortex-filter-preset', JSON.stringify(preset));
              }}
              onClick={() => {
                if (isFilterClipSelected && onApplyFilter) {
                  onApplyFilter(preset.id);
                } else if (onAddFilterToTimeline) {
                  onAddFilterToTimeline(preset);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  if (isFilterClipSelected && onApplyFilter) onApplyFilter(preset.id);
                  else if (onAddFilterToTimeline) onAddFilterToTimeline(preset);
                }
              }}
              title={`Clic para ${isFilterClipSelected ? 'cambiar a' : 'añadir'} «${displayName}» o arrastra a cualquier pista`}
              className="group min-w-0 flex flex-col gap-1 cursor-grab active:cursor-grabbing"
            >
              <div
                className={`relative w-full aspect-video rounded-md overflow-hidden border-2 transition-colors ${
                  isActive ? 'border-amber-400' : 'border-transparent hover:border-amber-400/70'
                }`}
              >
                <img
                  src={thumb}
                  alt=""
                  draggable={false}
                  className="w-full h-full object-cover"
                  style={{ filter: buildCssFilter(params, 0.3) }}
                />
                {params.vignette > 0 && (
                  <div
                    className="absolute inset-0 pointer-events-none"
                    style={{
                      background: `radial-gradient(ellipse at center, transparent 35%, rgba(0,0,0,${(0.85 * params.vignette).toFixed(2)}) 100%)`
                    }}
                  />
                )}
                {isActive && (
                  <div className="absolute top-1 left-1 w-4 h-4 rounded-full bg-amber-400 flex items-center justify-center shadow">
                    <Check className="w-3 h-3 text-black" />
                  </div>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onAddFilterToTimeline?.(preset);
                  }}
                  title={`Añadir capa de filtro «${displayName}» en el cabezal`}
                  className="absolute bottom-1 right-1 w-5 h-5 rounded-full bg-black/75 hover:bg-amber-400 text-amber-300 hover:text-black flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all shadow"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>
              <span className={`text-[11px] truncate text-center ${isActive ? 'text-amber-300 font-semibold' : 'text-gray-300'}`}>
                {displayName}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
});

// Imágenes A/B sintéticas para previsualizar cada transición
let sampleLayers = null;
function getSampleLayers(w, h) {
  if (sampleLayers && sampleLayers.w === w) return sampleLayers;
  const make = (c1, c2, label) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, c1);
    g.addColorStop(1, c2);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.font = `bold ${Math.round(h * 0.42)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, w / 2, h / 2);
    return c;
  };
  sampleLayers = { w, a: make('#0e7490', '#164e63', 'A'), b: make('#f59e0b', '#be185d', 'B') };
  return sampleLayers;
}

const THUMB_W = 160;
const THUMB_H = 90;

function TransitionThumb({ type }) {
  const canvasRef = useRef(null);
  const animRef = useRef(null);

  const paint = (p) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const { a, b } = getSampleLayers(THUMB_W, THUMB_H);
    ctx.clearRect(0, 0, THUMB_W, THUMB_H);
    drawTransition(ctx, type, a, b, p, THUMB_W, THUMB_H);
  };

  useEffect(() => {
    paint(0.45);
    return () => cancelAnimationFrame(animRef.current);
  }, [type]);

  // Animación en bucle al pasar el ratón (se omite si el usuario está arrastrando)
  const start = (e) => {
    if (e && e.buttons !== 0) return;
    const t0 = performance.now();
    const loop = (now) => {
      const cycle = ((now - t0) / 1400) % 1.3;
      paint(Math.min(1, cycle));
      animRef.current = requestAnimationFrame(loop);
    };
    cancelAnimationFrame(animRef.current);
    animRef.current = requestAnimationFrame(loop);
  };
  const stop = () => {
    cancelAnimationFrame(animRef.current);
    paint(0.45);
  };

  return (
    <canvas
      ref={canvasRef}
      width={THUMB_W}
      height={THUMB_H}
      onMouseEnter={start}
      onMouseDown={stop}
      onMouseLeave={stop}
      className="w-full h-full block"
    />
  );
}

export const TransitionsTab = memo(function TransitionsTab({
  transitionTarget,
  onRemoveTransition,
  onChangeTransitionDuration,
  onTransitionDragStart
}) {
  const current = transitionTarget?.clip.transition || null;
  const duration = current?.duration ?? DEFAULT_TRANSITION_DURATION;
  const maxDuration = transitionTarget
    ? Math.max(0.1, Math.min(MAX_TRANSITION_DURATION, transitionTarget.clip.duration, transitionTarget.prev.duration))
    : MAX_TRANSITION_DURATION;

  // Arrastre por puntero propio (sin HTML5 DnD nativo de WebKitGTK/Wayland, 60 FPS instantáneo y sin clics accidentales)
  const handleTileMouseDown = (e, tr) => {
    if (e.button !== 0 || !onTransitionDragStart) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;

    function cleanup() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    }

    function onMove(moveEvent) {
      if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) >= 4) {
        cleanup();
        onTransitionDragStart({
          id: tr.id,
          name: tr.name,
          x: moveEvent.clientX,
          y: moveEvent.clientY
        });
      }
    }

    function onUp() {
      cleanup();
    }

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div className="flex-1 flex flex-col p-3 overflow-y-auto gap-3">
      <div className="space-y-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-gray-300 uppercase tracking-wider">
          <Layers className="w-3.5 h-3.5 text-cyan-400" />
          <span>Transiciones ({TRANSITIONS.length})</span>
        </div>
        {current && transitionTarget ? (
          <TabHint>
            Transición activa entre «{transitionTarget.prev.name || 'clip'}» y «{transitionTarget.clip.name || 'clip'}».
            Arrastra otra transición sobre cualquier corte para aplicarla o reemplazarla.
          </TabHint>
        ) : (
          <TabHint>
            Arrastra una transición y suéltala sobre el corte entre dos videos o fotos en la línea de tiempo. Pasa el
            ratón para previsualizarla.
          </TabHint>
        )}

        {current && (
          <div className="bg-[#1a1f24] border border-[#2a3540] rounded-lg p-2.5 space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-gray-400">
                Duración: <span className="font-mono text-cyan-300">{duration.toFixed(1)}s</span>
              </span>
              <button
                type="button"
                onClick={onRemoveTransition}
                className="flex items-center gap-1 px-2 py-0.5 rounded bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-red-300 hover:text-red-200 font-semibold transition-colors cursor-pointer"
              >
                <X className="w-3 h-3" />
                <span>Quitar transición</span>
              </button>
            </div>
            <input
              type="range"
              min="0.1"
              max={maxDuration}
              step="0.1"
              value={Math.min(duration, maxDuration)}
              onChange={(e) => onChangeTransitionDuration(Number(e.target.value))}
              className="w-full h-1.5 bg-[#282835] rounded appearance-none cursor-pointer accent-cyan-400"
            />
          </div>
        )}
      </div>

      <div className="grid grid-cols-3 gap-2 content-start">
        {TRANSITIONS.map((tr) => {
          const isActive = current?.type === tr.id;
          return (
            <div
              key={tr.id}
              onMouseDown={(e) => handleTileMouseDown(e, tr)}
              title={`Arrastra «${tr.name}» al corte entre dos videos o imágenes`}
              className="min-w-0 flex flex-col gap-1 cursor-grab active:cursor-grabbing select-none"
            >
              <div
                className={`relative w-full aspect-video rounded-md overflow-hidden border-2 bg-black transition-colors ${
                  isActive ? 'border-cyan-400' : 'border-transparent hover:border-cyan-400/70'
                }`}
              >
                <TransitionThumb type={tr.id} />
                {isActive && (
                  <div className="absolute top-1 right-1 w-4 h-4 rounded-full bg-cyan-400 flex items-center justify-center">
                    <Check className="w-3 h-3 text-black" />
                  </div>
                )}
              </div>
              <span className={`text-[11px] truncate text-center ${isActive ? 'text-cyan-300 font-semibold' : 'text-gray-300'}`}>
                {tr.name}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
});
