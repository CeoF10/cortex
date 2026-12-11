/**
 * Reglas estrictas de tipo por pista:
 * - 'visual': videos e imágenes (se pueden combinar en pistas visuales)
 * - 'audio' : solo pistas de audio
 * - 'text'  : solo textos y subtítulos
 * - 'filter': solo capas de filtro / ajuste
 * Una pista vacía (clips.length === 0) es compatible con cualquier tipo y adopta el tipo del primer clip que recibe.
 */

export function getClipTrackCategory(clipOrType) {
  const t = typeof clipOrType === 'string' ? clipOrType : clipOrType?.type;
  if (t === 'video' || t === 'image') return 'visual';
  if (t === 'audio') return 'audio';
  if (t === 'text') return 'text';
  if (t === 'filter') return 'filter';
  return 'visual';
}

export function getTrackCategory(track) {
  if (!track || !Array.isArray(track.clips) || track.clips.length === 0) {
    return null;
  }
  return getClipTrackCategory(track.clips[0]);
}

export function isTrackCompatibleWithType(track, clipOrType) {
  const trackCat = getTrackCategory(track);
  if (trackCat === null) return true;
  return trackCat === getClipTrackCategory(clipOrType);
}

export function getTrackCategoryMeta(category) {
  switch (category) {
    case 'visual':
      return { label: 'Video / Foto', short: 'Visual', colorClass: 'text-cyan-300 bg-cyan-500/15 border-cyan-500/30' };
    case 'audio':
      return { label: 'Solo Audio', short: 'Audio', colorClass: 'text-emerald-300 bg-emerald-500/15 border-emerald-500/30' };
    case 'text':
      return { label: 'Solo Texto', short: 'Texto', colorClass: 'text-purple-300 bg-purple-500/15 border-purple-500/30' };
    case 'filter':
      return { label: 'Solo Filtros', short: 'Filtro', colorClass: 'text-amber-300 bg-amber-500/15 border-amber-500/30' };
    default:
      return { label: 'Pista libre', short: 'Libre', colorClass: 'text-gray-400 bg-white/5 border-white/10' };
  }
}

export function getDragCategoryFromDataTransfer(dataTransfer) {
  const types = dataTransfer?.types;
  if (!types) return null;
  if (types.includes('application/x-cortex-cat-audio')) return 'audio';
  if (types.includes('application/x-cortex-cat-visual')) return 'visual';
  if (types.includes('application/x-cortex-text-preset')) return 'text';
  if (types.includes('application/x-cortex-filter-preset')) return 'filter';
  return null;
}
