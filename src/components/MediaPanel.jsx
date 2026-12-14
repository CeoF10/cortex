import React, { useState, useMemo, memo } from 'react';
import { 
  FolderPlus, 
  Film, 
  Music, 
  Plus, 
  Trash2, 
  Type, 
  Sparkles,
  Clock,
  Check,
  Palette,
  Sliders,
  Wand2,
  Layers,
  Star,
  FolderOpen,
  X,
  Image as ImageIcon
} from 'lucide-react';
import { FiltersTab, TransitionsTab } from './EffectsTabs';
import { formatDuration } from '../utils/timeFormat';
import { TEXT_PRESETS, SUBTITLE_THEMES, SUBTITLE_BG_MODES } from '../utils/presets';

const MediaThumbnail = memo(function MediaThumbnail({ item }) {
  const [failedSrc, setFailedSrc] = useState(null);
  const src = item.type === 'image' ? (item.url || item.thumbnail) : item.thumbnail;

  if (src && failedSrc !== src) {
    return (
      <img
        src={src}
        alt={item.name}
        loading="lazy"
        decoding="async"
        draggable={false}
        onError={() => setFailedSrc(src)}
        className="w-full h-full object-cover"
      />
    );
  }
  if (item.type === 'image') {
    return <ImageIcon className="w-5 h-5 text-cyan-400/70" />;
  }
  if (item.type === 'audio') {
    return <Music className="w-5 h-5 text-gray-300 opacity-80" />;
  }
  return <Film className="w-5 h-5 text-cyan-400 opacity-80" />;
});

const SubtitleListRow = memo(function SubtitleListRow({ sub, isActive, onSelect }) {
  return (
    <div
      onClick={() => onSelect(sub)}
      style={{ contentVisibility: 'auto', containIntrinsicSize: '56px' }}
      className={`p-2.5 rounded-lg border text-xs cursor-pointer transition-colors ${
        isActive
          ? 'bg-purple-950/40 border-purple-500 text-white'
          : 'bg-[#1c1c23] hover:bg-[#23232c] border-[#292934] text-gray-300'
      }`}
    >
      <div className="flex items-center justify-between text-[10px] text-gray-400 mb-1 font-mono">
        <span className="text-purple-400 font-semibold flex items-center space-x-1">
          <Clock className="w-3 h-3" />
          <span>{formatDuration(sub.start)} - {formatDuration(sub.start + sub.duration)}</span>
        </span>
      </div>
      <p className="font-medium">{sub.text}</p>
    </div>
  );
});

function MediaPanel({
  activeTab,
  setActiveTab,
  mediaPool,
  kitItems = [],
  defaultImportDir = null,
  lastImportDir = null,
  kitFolderDir = null,
  onImportFiles,
  onPickDefaultImportDir,
  onClearDefaultImportDir,
  onToggleKitItem,
  onImportToKit,
  onSyncKitFolder,
  onRemoveKitItem,
  onAddMediaToTimeline,
  onAddTextToTimeline,
  onDeleteMedia,
  subtitles,
  onOpenAutoSubtitles,
  onSelectSubtitle,
  onApplySubtitleTheme,
  activeThemeId,
  activeBgMode = 'black',
  onChangeBgMode,
  activeSubtitleId,
  selectedClip,
  onApplyFilter,
  onAddFilterToTimeline,
  onApplyFilterToAll,
  transitionTarget,
  onRemoveTransition,
  onChangeTransitionDuration,
  onTransitionDragStart
}) {
  const [mediaFilter, setMediaFilter] = useState('all');
  const [mediaSource, setMediaSource] = useState('project'); // 'project' | 'kit'

  const kitPathSet = useMemo(() => new Set(kitItems.map((k) => k.path)), [kitItems]);

  const activeMediaList = mediaSource === 'kit' ? kitItems : mediaPool;

  const filteredMedia = useMemo(() => {
    if (mediaFilter === 'all') return activeMediaList;
    return activeMediaList.filter((item) => item.type === mediaFilter);
  }, [activeMediaList, mediaFilter]);

  const shortDirName = (dir) => {
    if (!dir) return null;
    const clean = dir.replace(/[\\/]+$/, '');
    const parts = clean.split(/[\\/]/).filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1] : clean;
  };

  return (
    <div className="studio-media w-80 h-full bg-[#16161a] border-r border-[#24242c] flex flex-col select-none">
      {/* Top tabs */}
      <div className="flex border-b border-[#24242c] bg-[#121215]">
        <button
          onClick={() => setActiveTab('media')}
          title={`Medios (${mediaPool.length})`}
          className={`flex-1 min-w-0 py-2 text-[11px] font-medium flex flex-col items-center justify-center gap-1 transition-colors border-b-2 ${
            activeTab === 'media'
              ? 'text-cyan-400 border-cyan-400 bg-[#16161a]'
              : 'text-gray-400 border-transparent hover:text-gray-200'
          }`}
        >
          <Film className="w-3.5 h-3.5 flex-shrink-0" />
          <span className="truncate max-w-full">Medios ({mediaPool.length})</span>
        </button>
        <button
          onClick={() => setActiveTab('text')}
          title="Texto"
          className={`flex-1 min-w-0 py-2 text-[11px] font-medium flex flex-col items-center justify-center gap-1 transition-colors border-b-2 ${
            activeTab === 'text'
              ? 'text-cyan-400 border-cyan-400 bg-[#16161a]'
              : 'text-gray-400 border-transparent hover:text-gray-200'
          }`}
        >
          <Type className="w-3.5 h-3.5 flex-shrink-0" />
          <span className="truncate max-w-full">Texto</span>
        </button>
        <button
          onClick={() => setActiveTab('subtitles')}
          title="Subtítulos"
          className={`flex-1 min-w-0 py-2 text-[11px] font-medium flex flex-col items-center justify-center gap-1 transition-colors border-b-2 ${
            activeTab === 'subtitles'
              ? 'text-cyan-400 border-cyan-400 bg-[#16161a]'
              : 'text-gray-400 border-transparent hover:text-gray-200'
          }`}
        >
          <Sparkles className="w-3.5 h-3.5 flex-shrink-0" />
          <span className="truncate max-w-full">Subtítulos</span>
        </button>
        <button
          onClick={() => setActiveTab('filters')}
          title="Filtros"
          className={`flex-1 min-w-0 py-2 text-[11px] font-medium flex flex-col items-center justify-center gap-1 transition-colors border-b-2 ${
            activeTab === 'filters'
              ? 'text-cyan-400 border-cyan-400 bg-[#16161a]'
              : 'text-gray-400 border-transparent hover:text-gray-200'
          }`}
        >
          <Wand2 className="w-3.5 h-3.5 flex-shrink-0" />
          <span className="truncate max-w-full">Filtros</span>
        </button>
        <button
          onClick={() => setActiveTab('transitions')}
          title="Transiciones"
          className={`flex-1 min-w-0 py-2 text-[11px] font-medium flex flex-col items-center justify-center gap-1 transition-colors border-b-2 ${
            activeTab === 'transitions'
              ? 'text-cyan-400 border-cyan-400 bg-[#16161a]'
              : 'text-gray-400 border-transparent hover:text-gray-200'
          }`}
        >
          <Layers className="w-3.5 h-3.5 flex-shrink-0" />
          <span className="truncate max-w-full">Transiciones</span>
        </button>
      </div>

      {/* Tab 1: MEDIA POOL + ★ MI KIT REUTILIZABLE */}
      {activeTab === 'media' && (
        <div className="studio-media-tab flex-1 flex flex-col p-3 overflow-hidden">
          {/* Selector Proyecto vs ★ Mi Kit permanente */}
          <div className="flex items-center space-x-1 mb-2 bg-[#1a1a22] p-1 rounded-lg border border-[#2b2b35]">
            <button
              type="button"
              onClick={() => setMediaSource('project')}
              className={`flex-1 py-1 text-[11px] font-semibold rounded transition-colors ${
                mediaSource === 'project'
                  ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                  : 'text-gray-400 hover:text-white border border-transparent'
              }`}
            >
              Proyecto ({mediaPool.length})
            </button>
            <button
              type="button"
              onClick={() => setMediaSource('kit')}
              className={`flex-1 py-1 text-[11px] font-semibold rounded flex items-center justify-center space-x-1 transition-colors ${
                mediaSource === 'kit'
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                  : 'text-gray-400 hover:text-amber-200 border border-transparent'
              }`}
            >
              <Star className="w-3 h-3 fill-current" />
              <span>Mi Kit ({kitItems.length})</span>
            </button>
          </div>

          {mediaSource === 'project' ? (
            <>
              <div className="flex items-center gap-1.5 mb-2">
                <button
                  type="button"
                  onClick={onImportFiles}
                  className="flex-1 py-2 px-3 bg-[#202028] hover:bg-[#282833] border border-dashed border-[#3c3c4a] hover:border-cyan-500 rounded-xl flex items-center justify-center space-x-2 text-xs font-medium text-gray-200 hover:text-cyan-400 transition-all shadow-sm group"
                >
                  <FolderPlus className="w-4 h-4 text-cyan-400 group-hover:scale-110 transition-transform" />
                  <span>Importar</span>
                </button>
                {onPickDefaultImportDir && (
                  <button
                    type="button"
                    onClick={onPickDefaultImportDir}
                    title={
                      defaultImportDir
                        ? `Carpeta predeterminada fija: ${defaultImportDir} (clic para cambiar)`
                        : 'Fijar una carpeta predeterminada para abrir siempre ahí al importar'
                    }
                    className={`p-2 rounded-xl border transition-colors ${
                      defaultImportDir
                        ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300 hover:bg-cyan-500/25'
                        : 'bg-[#202028] border-[#323240] text-gray-400 hover:text-white hover:border-cyan-500/40'
                    }`}
                  >
                    <FolderOpen className="w-4 h-4" />
                  </button>
                )}
              </div>

              {(defaultImportDir || lastImportDir) && (
                <div className="flex items-center justify-between text-[10px] px-2 py-1 mb-2 rounded-lg bg-[#181820] border border-[#262632] text-gray-400">
                  <span
                    className="truncate flex items-center gap-1"
                    title={defaultImportDir || lastImportDir}
                  >
                    <FolderOpen className="w-3 h-3 text-cyan-400 flex-shrink-0" />
                    <span className="truncate">
                      {defaultImportDir
                        ? `Fija: ${shortDirName(defaultImportDir)}`
                        : `Última: ${shortDirName(lastImportDir)}`}
                    </span>
                  </span>
                  {defaultImportDir && onClearDefaultImportDir && (
                    <button
                      type="button"
                      onClick={onClearDefaultImportDir}
                      title="Quitar carpeta fija (volver a recordar última carpeta usada)"
                      className="ml-1 text-gray-500 hover:text-red-400 flex-shrink-0"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="mb-2 space-y-1.5">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={onImportToKit}
                  className="flex-1 py-2 px-2.5 bg-amber-500/15 hover:bg-amber-500/25 border border-dashed border-amber-500/40 rounded-xl flex items-center justify-center space-x-1.5 text-xs font-semibold text-amber-200 transition-all"
                >
                  <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400" />
                  <span>Añadir al Kit</span>
                </button>
                {onSyncKitFolder && (
                  <button
                    type="button"
                    onClick={onSyncKitFolder}
                    title={
                      kitFolderDir
                        ? `Importar carpeta de recursos (${kitFolderDir})`
                        : 'Importar toda una carpeta de fondos, logos o audios a Mi Kit'
                    }
                    className="py-2 px-2.5 bg-[#202028] hover:bg-[#2a2a36] border border-[#323240] hover:border-amber-400/50 rounded-xl flex items-center space-x-1 text-[11px] font-medium text-gray-300 hover:text-amber-200 transition-colors"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-amber-400" />
                    <span>Carpeta</span>
                  </button>
                )}
              </div>
              <p className="text-[10px] text-gray-400 leading-snug px-0.5">
                Tus fondos, intros, logos y audios guardados aquí están disponibles en <strong className="text-amber-300">todos</strong> tus proyectos.
              </p>
            </div>
          )}

          <div className="flex items-center space-x-1 mb-2 bg-[#1b1b22] p-1 rounded-lg border border-[#2b2b35]">
            <button
              onClick={() => setMediaFilter('all')}
              className={`flex-1 py-1 text-[11px] font-medium rounded transition-colors ${
                mediaFilter === 'all' ? 'bg-[#2b2b35] text-white' : 'text-gray-400 hover:text-white'
              }`}
            >
              Todos
            </button>
            <button
              onClick={() => setMediaFilter('video')}
              className={`flex-1 py-1 text-[11px] font-medium rounded transition-colors ${
                mediaFilter === 'video' ? 'bg-[#2b2b35] text-white' : 'text-gray-400 hover:text-white'
              }`}
            >
              Videos
            </button>
            <button
              onClick={() => setMediaFilter('image')}
              className={`flex-1 py-1 text-[11px] font-medium rounded transition-colors ${
                mediaFilter === 'image' ? 'bg-[#2b2b35] text-white' : 'text-gray-400 hover:text-white'
              }`}
            >
              Fotos
            </button>
            <button
              onClick={() => setMediaFilter('audio')}
              className={`flex-1 py-1 text-[11px] font-medium rounded transition-colors ${
                mediaFilter === 'audio' ? 'bg-[#2b2b35] text-white' : 'text-gray-400 hover:text-white'
              }`}
            >
              Audios
            </button>
          </div>

          <div className="flex-1 overflow-y-auto pr-1 space-y-2">
            {filteredMedia.length === 0 ? (
              <div className="col-span-full h-44 flex flex-col items-center justify-center text-center p-4 text-gray-500">
                {mediaSource === 'kit' ? (
                  <>
                    <Star className="w-9 h-9 mb-2 opacity-40 text-amber-400" />
                    <p className="text-xs text-gray-400">Tu Kit permanente está vacío</p>
                    <p className="text-[10px] text-gray-500 mt-1">
                      Añade fondos, fotos, intros o audios fijos aquí o marca la estrella ★ en cualquier archivo del proyecto.
                    </p>
                  </>
                ) : (
                  <>
                    <FolderPlus className="w-10 h-10 mb-2 opacity-40 text-cyan-400" />
                    <p className="text-xs">No hay archivos en la biblioteca</p>
                    <p className="text-[10px] text-gray-600 mt-1">Haz clic en Importar para añadir contenido multimedia</p>
                  </>
                )}
              </div>
            ) : (
              filteredMedia.map((item) => {
                const isInKit = kitPathSet.has(item.path);
                return (
                <div
                  key={item.id}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = 'copy';
                    e.dataTransfer.setData('application/x-cortex-media', JSON.stringify(item));
                    e.dataTransfer.setData(
                      item.type === 'audio' ? 'application/x-cortex-cat-audio' : 'application/x-cortex-cat-visual',
                      '1'
                    );
                  }}
                  title={`Arrastra «${item.name}» a la pista que quieras`}
                  className="group relative bg-[#1c1c23] hover:bg-[#23232c] border border-[#272733] hover:border-cyan-500/50 rounded-lg p-2 flex items-center space-x-2.5 transition-all cursor-grab active:cursor-grabbing"
                >
                  <div className="w-14 h-11 rounded bg-black/50 overflow-hidden flex-shrink-0 relative flex items-center justify-center border border-white/5">
                    <MediaThumbnail item={item} />

                    {item.duration && (
                      <span className="absolute bottom-0.5 right-0.5 bg-black/80 text-[9px] font-mono px-1 rounded text-white font-medium">
                        {formatDuration(item.duration)}
                      </span>
                    )}
                  </div>

                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium text-gray-200 truncate" title={item.name}>
                      {item.name}
                    </p>
                    <p className="text-[10px] text-gray-400 capitalize flex items-center space-x-1 mt-0.5">
                      <span>{item.type}</span>
                    </p>
                  </div>

                  <div className="flex items-center space-x-0.5 opacity-85 group-hover:opacity-100">
                    {mediaSource === 'project' && onToggleKitItem && (
                      <button
                        type="button"
                        onClick={() => onToggleKitItem(item)}
                        title={isInKit ? 'Quitar de Mi Kit permanente' : 'Guardar en Mi Kit permanente (★)'}
                        className={`p-1.5 rounded-md transition-colors ${
                          isInKit
                            ? 'text-amber-400 bg-amber-500/15 hover:bg-amber-500/25'
                            : 'text-gray-500 hover:text-amber-300 hover:bg-amber-500/10'
                        }`}
                      >
                        <Star className={`w-3.5 h-3.5 ${isInKit ? 'fill-current' : ''}`} />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onAddMediaToTimeline(item)}
                      title="Añadir a la línea de tiempo (+)"
                      className="p-1.5 rounded-md bg-cyan-500/10 hover:bg-cyan-500 text-cyan-400 hover:text-black transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => (mediaSource === 'kit' ? onRemoveKitItem?.(item.id) : onDeleteMedia(item.id))}
                      title={mediaSource === 'kit' ? 'Quitar de Mi Kit' : 'Eliminar de la biblioteca'}
                      className="p-1.5 rounded-md hover:bg-red-500/20 text-gray-500 hover:text-red-400 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Tab 2: TEXT & PRESETS */}
      {activeTab === 'text' && (
        <div className="flex-1 flex flex-col p-3 overflow-y-auto">
          <div className="mb-3">
            <button
              onClick={() => onAddTextToTimeline()}
              className="w-full py-2.5 px-3 bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/40 rounded-xl flex items-center justify-center space-x-2 text-xs font-semibold text-cyan-400 transition-all shadow-sm"
            >
              <Plus className="w-4 h-4" />
              <span>Añadir Texto Básico</span>
            </button>
          </div>

          <div className="text-[11px] font-semibold text-gray-400 uppercase tracking-wider mb-2">
            Plantillas Virales
          </div>

          <div className="grid grid-cols-1 gap-2.5">
            {TEXT_PRESETS.map((preset) => (
              <div
                key={preset.id}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = 'copy';
                  e.dataTransfer.setData('application/x-cortex-text-preset', JSON.stringify(preset));
                }}
                title="Haz clic o arrastra a la pista que quieras"
                className="bg-[#1c1c23] hover:bg-[#23232c] border border-[#2a2a35] hover:border-cyan-500/50 rounded-lg p-3 cursor-grab active:cursor-grabbing group transition-all"
                onClick={() => onAddTextToTimeline(preset)}
              >
                <div className="h-12 bg-black/40 rounded flex items-center justify-center mb-2 overflow-hidden border border-white/5">
                  <span
                    style={{
                      color: preset.color,
                      fontSize: '16px',
                      fontFamily: preset.fontFamily,
                      backgroundColor: preset.bgColor,
                      padding: preset.bgColor !== 'transparent' ? '2px 8px' : '0',
                      borderRadius: '4px',
                      textShadow: preset.strokeWidth > 0 ? `0 0 4px ${preset.strokeColor}` : 'none'
                    }}
                    className="font-bold tracking-wide"
                  >
                    {preset.text}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-gray-300">{preset.name}</span>
                  <button
                    className="p-1 rounded bg-cyan-500/10 text-cyan-400 opacity-0 group-hover:opacity-100 transition-opacity"
                    title="Añadir al video"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tab 3: SUBTITLES & WHISPER + VIRAL HIGHLIGHT THEMES */}
      {activeTab === 'subtitles' && (
        <div className="flex-1 flex flex-col p-3 overflow-hidden">
          <button
            onClick={onOpenAutoSubtitles}
            className="w-full py-2.5 px-3 bg-gradient-to-r from-purple-600 to-pink-600 hover:from-purple-500 hover:to-pink-500 rounded-xl flex items-center justify-center space-x-2 text-xs font-bold text-white transition-all shadow-md shadow-purple-500/20 mb-3"
          >
            <Sparkles className="w-4 h-4 text-yellow-300" />
            <span>Generar Subtítulos con IA</span>
          </button>

          {/* Selector de Modo de Fondo para los Temas */}
          <div className="mb-3 bg-[#191922] p-2 rounded-xl border border-[#2a2a38]">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[10px] font-bold text-gray-200 uppercase tracking-wider flex items-center space-x-1.5">
                <Sliders className="w-3 h-3 text-cyan-400" />
                <span>Fondo de Subtítulos</span>
              </span>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              {SUBTITLE_BG_MODES.map((bg) => {
                const isSelected = activeBgMode === bg.id;
                return (
                  <button
                    key={bg.id}
                    type="button"
                    onClick={() => onChangeBgMode && onChangeBgMode(bg.id)}
                    className={`px-2 py-1.5 rounded-lg border text-[10px] font-semibold transition-all flex items-center space-x-1.5 ${
                      isSelected
                        ? 'bg-cyan-500/20 border-cyan-400 text-white ring-1 ring-cyan-400/50 shadow-sm'
                        : 'bg-[#14141a] hover:bg-[#1e1e28] border-[#292938] text-gray-400 hover:text-gray-200'
                    }`}
                  >
                    <span
                      className="w-2.5 h-2.5 rounded-full border border-white/20 flex-shrink-0"
                      style={{
                        backgroundColor: bg.iconColor === 'transparent' ? '#111' : bg.iconColor,
                        borderStyle: bg.iconColor === 'transparent' ? 'dashed' : 'solid'
                      }}
                    />
                    <span className="truncate">{bg.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Galería de Temas Virales Originales (Palabra Resaltada) */}
          <div className="mb-3">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-semibold text-gray-300 uppercase tracking-wider flex items-center space-x-1.5">
                <Palette className="w-3 h-3 text-cyan-400" />
                <span>Estilos de Subtítulo</span>
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 max-h-52 overflow-y-auto pr-1">
              {SUBTITLE_THEMES.map((theme) => {
                const isSelected = activeThemeId === theme.id;
                const currentBg = SUBTITLE_BG_MODES.find((b) => b.id === activeBgMode) || SUBTITLE_BG_MODES[0];
                return (
                  <div
                    key={theme.id}
                    onClick={() => onApplySubtitleTheme(theme, activeBgMode)}
                    className={`p-2 rounded-lg border cursor-pointer transition-all flex flex-col justify-between ${
                      isSelected
                        ? 'bg-[#222230] border-cyan-400 ring-1 ring-cyan-400/50 shadow-md'
                        : 'bg-[#1b1b22] hover:bg-[#202029] border-[#292936]'
                    }`}
                  >
                    {/* Visual Preview con tipografía del tema y el fondo seleccionado */}
                    <div
                      className="h-9 rounded flex items-center justify-center px-1.5 border border-white/10 mb-1.5 overflow-hidden shadow-inner"
                      style={{
                        backgroundColor: currentBg.bgColor !== 'transparent' ? currentBg.bgColor : 'rgba(255, 255, 255, 0.05)',
                        borderStyle: currentBg.bgColor === 'transparent' ? 'dashed' : 'solid'
                      }}
                    >
                      <span
                        className="text-[11px] font-bold tracking-tight flex items-center space-x-1 uppercase"
                        style={{
                          fontFamily: theme.fontFamily,
                          textShadow: currentBg.bgColor === 'transparent' ? '0 1px 3px rgba(0,0,0,0.9), 0 0 2px #000' : 'none'
                        }}
                      >
                        <span style={{ color: theme.highlightColor }}>
                          {theme.previewText?.split(' ')[0] || 'PALABRA'}
                        </span>
                        <span style={{ color: currentBg.baseColor }}>
                          {theme.previewText?.split(' ').slice(1).join(' ') || 'VIRAL'}
                        </span>
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-[10px] font-medium text-gray-300">
                      <span className="truncate">{theme.name}</span>
                      {isSelected && <Check className="w-3 h-3 text-cyan-400 flex-shrink-0" />}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-between mb-2 pt-2 border-t border-[#23232d]">
            <span className="text-[11px] font-semibold text-gray-400 uppercase tracking-wider">
              Líneas generadas ({subtitles.length})
            </span>
          </div>

          <div className="flex-1 overflow-y-auto pr-1 space-y-2">
            {subtitles.length === 0 ? (
              <div className="h-32 flex flex-col items-center justify-center text-center p-4 text-gray-500">
                <Sparkles className="w-8 h-8 mb-1 opacity-40 text-gray-300" />
                <p className="text-xs">Sin subtítulos en este proyecto</p>
                <p className="text-[10px] text-gray-600 mt-0.5">
                  Genera subtítulos con IA o añade texto al video.
                </p>
              </div>
            ) : (
              subtitles.map((sub) => (
                <SubtitleListRow
                  key={sub.id}
                  sub={sub}
                  isActive={sub.id === activeSubtitleId}
                  onSelect={onSelectSubtitle}
                />
              ))
            )}
          </div>
        </div>
      )}

      {activeTab === 'filters' && (
        <FiltersTab
          selectedClip={selectedClip}
          mediaPool={mediaPool}
          onApplyFilter={onApplyFilter}
          onAddFilterToTimeline={onAddFilterToTimeline}
          onApplyFilterToAll={onApplyFilterToAll}
        />
      )}

      {activeTab === 'transitions' && (
        <TransitionsTab
          transitionTarget={transitionTarget}
          onRemoveTransition={onRemoveTransition}
          onChangeTransitionDuration={onChangeTransitionDuration}
          onTransitionDragStart={onTransitionDragStart}
        />
      )}
    </div>
  );
}

export default memo(MediaPanel);
