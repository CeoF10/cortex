import React, { useState, useRef, useMemo, useEffect, useCallback } from 'react';
import HomeScreen from './components/HomeScreen';
import Navbar from './components/Navbar';
import MediaPanel from './components/MediaPanel';
import CanvasPlayer from './components/CanvasPlayer';
import Timeline from './components/Timeline';
import PropertiesPanel from './components/PropertiesPanel';
import AutoSubtitleModal from './components/AutoSubtitleModal';
import ExportModal from './components/ExportModal';
import { SUBTITLE_THEMES, SUBTITLE_BG_MODES } from './utils/presets';
import { isTypingTarget } from './utils/dom';
import { normalizeMediaUrl, normalizeThumbnailUrl } from './utils/mediaUrl';
import { getClipTrackCategory, getTrackCategory, isTrackCompatibleWithType } from './utils/tracks';
import { FILTER_PRESETS, findPreviousAdjacentClip, isTransitionableClip, DEFAULT_TRANSITION_DURATION } from '../shared/effects.mjs';

const STORAGE_KEY = 'cortex_projects_v2';
const LEGACY_STORAGE_KEY = 'capcut_projects_v2';
const KIT_STORAGE_KEY = 'cortex_kit_v1';
const HISTORY_LIMIT = 50;
const HISTORY_COALESCE_MS = 400;
const SAVE_DEBOUNCE_MS = 600;

const DEFAULT_PROJECTS = [
  {
    id: 'proj_demo_1',
    name: 'Mi Primer Video',
    aspectRatio: '16:9',
    updatedAt: new Date().toISOString(),
    mediaPool: [],
    tracks: [
      { id: 'track_1', name: 'Pista 1', clips: [] },
      { id: 'track_2', name: 'Pista 2', clips: [] },
      { id: 'track_3', name: 'Pista 3', clips: [] }
    ],
    totalDuration: 10,
    clipCount: 0
  }
];

export { normalizeMediaUrl };

export function sanitizeProject(p) {
  if (!p) return p;

  const rawTracks = (p.tracks || []).map((t) => ({
    ...t,
    clips: (t.clips || []).map((c) => ({
      ...c,
      url: normalizeMediaUrl(c.url, c.path),
      thumbnail: normalizeThumbnailUrl(c.thumbnail, c.path, c.type),
      positionY: (c.type === 'text' && c.isSubtitle && (!c.positionY || c.positionY === 82)) ? 87 : c.positionY
    }))
  }));

  // Regla estricta de tipo por pista: cada pista solo puede contener clips de una misma categoría
  // ('visual' = video/imagen, 'audio' = solo audio, 'text' = solo texto/subtítulos, 'filter' = solo filtros).
  const newTracks = [];
  const extractedByCat = { visual: [], audio: [], text: [], filter: [] };

  rawTracks.forEach((t) => {
    if (!t.clips || t.clips.length === 0) {
      newTracks.push(t);
      return;
    }
    const primaryCat = getClipTrackCategory(t.clips[0]);
    const sameCat = [];
    t.clips.forEach((c) => {
      const cat = getClipTrackCategory(c);
      if (cat === primaryCat) {
        sameCat.push(c);
      } else {
        extractedByCat[cat].push(c);
      }
    });
    newTracks.push(sameCat.length === t.clips.length ? t : { ...t, clips: sameCat });
  });

  const placeExtracted = (cat, defaultName, suffix) => {
    const clips = extractedByCat[cat];
    if (!clips || clips.length === 0) return;
    const compatIdx = newTracks.findIndex(
      (t) => getTrackCategory(t) === cat || (t.clips.length === 0 && newTracks.indexOf(t) > 0)
    );
    if (compatIdx !== -1) {
      newTracks[compatIdx] = {
        ...newTracks[compatIdx],
        name: newTracks[compatIdx].clips.length === 0 ? defaultName : newTracks[compatIdx].name,
        clips: [...newTracks[compatIdx].clips, ...clips]
      };
    } else {
      newTracks.push({
        id: `track_${Date.now()}_${suffix}`,
        name: defaultName,
        muted: false,
        hidden: false,
        clips
      });
    }
  };

  placeExtracted('visual', 'Video / Fotos', 'visual');
  placeExtracted('filter', 'Filtros', 'filter');
  placeExtracted('text', 'Subtítulos', 'subs');
  placeExtracted('audio', 'Audio', 'audio');

  // Asegurar al menos 2 pistas para comodidad visual
  if (newTracks.length === 1) {
    newTracks.push({
      id: 'track_' + Date.now() + '_2',
      name: 'Pista 2 (Superposición)',
      muted: false,
      hidden: false,
      clips: []
    });
  }

  return {
    ...p,
    thumbnail: normalizeThumbnailUrl(p.thumbnail, null, null),
    mediaPool: (p.mediaPool || []).map((m) => ({
      ...m,
      url: normalizeMediaUrl(m.url, m.path),
      thumbnail: normalizeThumbnailUrl(m.thumbnail, m.path, m.type)
    })),
    tracks: newTracks
  };
}

export default function App() {
  // Modo de vista: 'home' (Hub de proyectos) o 'editor' (Área de trabajo)
  const [viewMode, setViewMode] = useState('home');

  // Lista de proyectos almacenados en localStorage con sanitización automática de URLs locales
  const [projects, setProjects] = useState(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed.map(sanitizeProject);
      }
    } catch {}
    return DEFAULT_PROJECTS;
  });

  // Proyecto activo en edición
  const [currentProjectId, setCurrentProjectId] = useState(null);
  const [projectName, setProjectName] = useState('Proyecto sin título');
  const [aspectRatio, setAspectRatio] = useState('16:9');
  const [mediaPool, setMediaPool] = useState([]);
  const [tracks, setTracks] = useState([
    { id: 'track_1', name: 'Pista 1', clips: [] },
    { id: 'track_2', name: 'Pista 2', clips: [] },
    { id: 'track_3', name: 'Pista 3', clips: [] }
  ]);

  // Ajustes persistentes (carpeta predeterminada de importación/exportación) y Kit permanente reutilizable
  const [settings, setSettings] = useState({
    defaultImportDir: null,
    lastImportDir: null,
    lastExportDir: null,
    kitFolderDir: null
  });
  const [kitItems, setKitItems] = useState(() => {
    try {
      const raw = localStorage.getItem(KIT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.map((m) => ({
            ...m,
            url: normalizeMediaUrl(m.url, m.path),
            thumbnail: normalizeThumbnailUrl(m.thumbnail, m.path, m.type)
          }));
        }
      }
    } catch {}
    return [];
  });

  // Navegación interna del editor
  const [activeTab, setActiveTab] = useState('media');
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [zoom, setZoom] = useState(60);
  const [selectedClipId, setSelectedClipId] = useState(null);
  const [draggingTransition, setDraggingTransition] = useState(null);
  const transitionGhostRef = useRef(null);
  const [activeThemeId, setActiveThemeId] = useState('theme_blue_electric');
  const [activeBgMode, setActiveBgMode] = useState('black');

  // Historial de cambios para Deshacer / Rehacer (Undo / Redo).
  // Se guarda en refs para no re-renderizar en cada push; solo se expone canUndo/canRedo.
  // Los cambios consecutivos en menos de HISTORY_COALESCE_MS (arrastrar, recortar, sliders)
  // se agrupan en un único paso de deshacer.
  const tracksRef = useRef(tracks);
  const historyRef = useRef({ past: [], future: [], lastPush: 0 });
  const [historyFlags, setHistoryFlags] = useState({ canUndo: false, canRedo: false });

  const syncHistoryFlags = useCallback(() => {
    const { past, future } = historyRef.current;
    setHistoryFlags((prev) =>
      prev.canUndo === past.length > 0 && prev.canRedo === future.length > 0
        ? prev
        : { canUndo: past.length > 0, canRedo: future.length > 0 }
    );
  }, []);

  const resetTracks = useCallback((nextTracks) => {
    tracksRef.current = nextTracks;
    historyRef.current = { past: [], future: [], lastPush: 0 };
    setTracks(nextTracks);
    syncHistoryFlags();
  }, [syncHistoryFlags]);

  const updateTracks = useCallback((action, addToHistory = true) => {
    const prevTracks = tracksRef.current;
    const nextTracks = typeof action === 'function' ? action(prevTracks) : action;
    if (nextTracks === prevTracks) return;

    if (addToHistory) {
      const hist = historyRef.current;
      const now = performance.now();
      if (now - hist.lastPush > HISTORY_COALESCE_MS || hist.past.length === 0) {
        hist.past = [...hist.past.slice(-(HISTORY_LIMIT - 1)), prevTracks];
      }
      hist.lastPush = now;
      hist.future = [];
      syncHistoryFlags();
    }

    tracksRef.current = nextTracks;
    setTracks(nextTracks);
  }, [syncHistoryFlags]);

  const handleUndo = useCallback(() => {
    const hist = historyRef.current;
    if (hist.past.length === 0) return;
    const previous = hist.past[hist.past.length - 1];
    hist.past = hist.past.slice(0, -1);
    hist.future = [tracksRef.current, ...hist.future];
    hist.lastPush = 0;
    tracksRef.current = previous;
    setTracks(previous);
    syncHistoryFlags();
  }, [syncHistoryFlags]);

  const handleRedo = useCallback(() => {
    const hist = historyRef.current;
    if (hist.future.length === 0) return;
    const nextState = hist.future[0];
    hist.future = hist.future.slice(1);
    hist.past = [...hist.past, tracksRef.current];
    hist.lastPush = 0;
    tracksRef.current = nextState;
    setTracks(nextState);
    syncHistoryFlags();
  }, [syncHistoryFlags]);

  // Ref del cabezal para que los callbacks no cambien de identidad en cada frame
  const currentTimeRef = useRef(currentTime);
  currentTimeRef.current = currentTime;

  // Atajos globales Ctrl+Z y Ctrl+Y
  useEffect(() => {
    const handleUndoRedoKeys = (e) => {
      if (isTypingTarget(e.target)) return;
      if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || e.key === 'Y')) {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', handleUndoRedoKeys);
    return () => window.removeEventListener('keydown', handleUndoRedoKeys);
  }, [handleUndo, handleRedo]);

  // Modales
  const [isSubtitleModalOpen, setIsSubtitleModalOpen] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);

  // Guardar proyectos en localStorage con debounce: serializar todo el proyecto
  // en cada mousemove de un arrastre bloqueaba el hilo principal.
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  const [saveState, setSaveState] = useState('saved'); // 'saved' | 'pending' | 'error'

  const currentProjectIdRef = useRef(currentProjectId);
  currentProjectIdRef.current = currentProjectId;

  const persistProjects = useCallback(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(projectsRef.current));
      setSaveState('saved');
    } catch (e) {
      console.error('No se pudo guardar el proyecto:', e);
      setSaveState('error');
    }
    const api = window.cortexAPI;
    if (api?.saveDiskProject) {
      const activeId = currentProjectIdRef.current;
      const active = activeId ? projectsRef.current.find((p) => p.id === activeId) : null;
      if (active) {
        api.saveDiskProject(active).catch(() => {});
      }
    }
  }, []);

  // Cargar ajustes, Mi Kit y proyectos de disco al iniciar + escuchar recarga en vivo desde MCP (Claude/AGY/Codex)
  useEffect(() => {
    const api = window.cortexAPI;
    if (!api) return;
    let cancelled = false;

    const loadAllFromDisk = async () => {
      try {
        if (api.getSettings) {
          const s = await api.getSettings();
          if (!cancelled && s) setSettings((prev) => ({ ...prev, ...s }));
        }
        if (api.getLibrary) {
          const lib = await api.getLibrary();
          if (!cancelled && Array.isArray(lib) && lib.length > 0) {
            const normalized = lib.map((m) => ({
              ...m,
              url: normalizeMediaUrl(m.url, m.path),
              thumbnail: normalizeThumbnailUrl(m.thumbnail, m.path, m.type)
            }));
            setKitItems(normalized);
            try { localStorage.setItem(KIT_STORAGE_KEY, JSON.stringify(normalized)); } catch {}
          }
        }
        if (api.listDiskProjects) {
          const diskList = await api.listDiskProjects();
          if (cancelled) return;
          const byId = new Map();
          for (const p of projectsRef.current) {
            byId.set(p.id, p);
          }
          for (const raw of diskList) {
            const sanitized = sanitizeProject(raw);
            const existing = byId.get(sanitized.id);
            if (!existing || String(sanitized.updatedAt || '') >= String(existing.updatedAt || '')) {
              byId.set(sanitized.id, sanitized);
            }
          }
          const merged = Array.from(byId.values()).sort((a, b) =>
            String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
          );
          setProjects(merged);
          // Sincronizar a disco los proyectos locales existentes para que Claude/AGY/Codex (MCP) puedan verlos
          if (api.saveDiskProject) {
            const diskIds = new Set(diskList.map((d) => d.id));
            for (const p of merged) {
              if (!diskIds.has(p.id)) {
                api.saveDiskProject(p).catch(() => {});
              }
            }
          }
        }
      } catch (err) {
        console.warn('Error cargando datos locales de Cortex:', err);
      }
    };

    loadAllFromDisk();

    let unsubscribe = null;
    if (api.onExternalUpdate) {
      unsubscribe = api.onExternalUpdate(async (payload) => {
        const kind = payload?.kind || 'projects';
        if ((kind === 'library' || kind === 'all') && api.getLibrary) {
          const lib = await api.getLibrary().catch(() => null);
          if (!cancelled && Array.isArray(lib)) {
            const normalized = lib.map((m) => ({
              ...m,
              url: normalizeMediaUrl(m.url, m.path),
              thumbnail: normalizeThumbnailUrl(m.thumbnail, m.path, m.type)
            }));
            setKitItems(normalized);
            try { localStorage.setItem(KIT_STORAGE_KEY, JSON.stringify(normalized)); } catch {}
          }
        }
        if ((kind === 'projects' || kind === 'project' || kind === 'all') && api.listDiskProjects) {
          const diskList = await api.listDiskProjects().catch(() => null);
          if (!cancelled && Array.isArray(diskList)) {
            const sanitizedList = diskList.map(sanitizeProject);
            setProjects((prev) => {
              const map = new Map(prev.map((p) => [p.id, p]));
              sanitizedList.forEach((p) => map.set(p.id, p));
              return Array.from(map.values()).sort((a, b) =>
                String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
              );
            });
            const activeId = currentProjectIdRef.current;
            const targetId = payload?.projectId || activeId;
            if (activeId && targetId === activeId) {
              const updated = sanitizedList.find((p) => p.id === activeId);
              if (updated) {
                setProjectName(updated.name || 'Proyecto');
                setAspectRatio(updated.aspectRatio || '16:9');
                setMediaPool(updated.mediaPool || []);
                if (Array.isArray(updated.tracks) && updated.tracks.length > 0) {
                  tracksRef.current = updated.tracks;
                  setTracks(updated.tracks);
                }
              }
            }
          }
        }
      });
    }

    return () => {
      cancelled = true;
      if (unsubscribe) unsubscribe();
    };
  }, []);

  const isFirstSaveRef = useRef(true);
  useEffect(() => {
    if (isFirstSaveRef.current) {
      isFirstSaveRef.current = false;
      return;
    }
    setSaveState('pending');
    const timer = setTimeout(persistProjects, SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [projects, persistProjects]);

  // Asegurar el guardado al cerrar la ventana
  useEffect(() => {
    window.addEventListener('beforeunload', persistProjects);
    return () => window.removeEventListener('beforeunload', persistProjects);
  }, [persistProjects]);

  // Calcular duración total dinámicamente
  const totalDuration = useMemo(() => {
    let maxTime = 10;
    tracks.forEach((track) => {
      track.clips.forEach((c) => {
        maxTime = Math.max(maxTime, c.start + c.duration);
      });
    });
    return Math.round(maxTime * 100) / 100;
  }, [tracks]);

  // Total de clips en el proyecto
  const totalClipCount = useMemo(() => {
    return tracks.reduce((acc, t) => acc + t.clips.length, 0);
  }, [tracks]);

  // Sincronizar cambios del proyecto activo con debounce (evita doble re-render a 60 FPS durante arrastres/recortes)
  useEffect(() => {
    if (viewMode !== 'editor' || !currentProjectId) return;
    const timer = setTimeout(() => {
      const projectThumbnail =
        tracks.flatMap((t) => t.clips).find((c) => c.thumbnail)?.thumbnail ||
        mediaPool.find((m) => m.thumbnail)?.thumbnail ||
        null;
      setProjects((prev) =>
        prev.map((p) => {
          if (p.id !== currentProjectId) return p;
          return {
            ...p,
            name: projectName,
            aspectRatio,
            mediaPool,
            tracks,
            totalDuration,
            clipCount: totalClipCount,
            thumbnail: projectThumbnail,
            updatedAt: new Date().toISOString()
          };
        })
      );
    }, 250);
    return () => clearTimeout(timer);
  }, [projectName, aspectRatio, mediaPool, tracks, totalDuration, totalClipCount, viewMode, currentProjectId]);

  // Crear nuevo proyecto
  const handleNewProject = (ratio = '16:9', openSubtitles = false) => {
    const newId = 'proj_' + Date.now();
    const newProj = {
      id: newId,
      name: `Proyecto ${ratio === '9:16' ? 'TikTok' : 'Video'} ${projects.length + 1}`,
      aspectRatio: ratio,
      updatedAt: new Date().toISOString(),
      mediaPool: [],
      tracks: [
        { id: `track_${Date.now()}_1`, name: 'Pista 1', clips: [] },
        { id: `track_${Date.now()}_2`, name: 'Pista 2', clips: [] },
        { id: `track_${Date.now()}_3`, name: 'Pista 3', clips: [] }
      ],
      totalDuration: 10,
      clipCount: 0
    };

    setProjects([newProj, ...projects]);
    setCurrentProjectId(newId);
    setProjectName(newProj.name);
    setAspectRatio(newProj.aspectRatio);
    setMediaPool([]);
    resetTracks(newProj.tracks);
    setCurrentTime(0);
    setIsPlaying(false);
    setSelectedClipId(null);
    setViewMode('editor');

    if (openSubtitles) {
      setTimeout(() => setIsSubtitleModalOpen(true), 250);
    }
  };

  // Abrir proyecto existente
  const handleOpenProject = (id) => {
    const rawProj = projects.find((p) => p.id === id);
    if (!rawProj) return;
    const proj = sanitizeProject(rawProj);

    setCurrentProjectId(proj.id);
    setProjectName(proj.name);
    setAspectRatio(proj.aspectRatio || '16:9');
    setMediaPool(proj.mediaPool || []);
    resetTracks(
      proj.tracks && proj.tracks.length > 0
        ? proj.tracks
        : [
            { id: `track_${Date.now()}_1`, name: 'Pista 1', clips: [] },
            { id: `track_${Date.now()}_2`, name: 'Pista 2', clips: [] }
          ]
    );
    setCurrentTime(0);
    setIsPlaying(false);
    setSelectedClipId(null);
    setViewMode('editor');
  };

  // Duplicar proyecto
  const handleDuplicateProject = (id) => {
    const proj = projects.find((p) => p.id === id);
    if (!proj) return;

    const dup = {
      ...proj,
      id: 'proj_' + Date.now(),
      name: `${proj.name} (Copia)`,
      updatedAt: new Date().toISOString()
    };
    setProjects([dup, ...projects]);
  };

  // Eliminar proyecto
  const handleDeleteProject = (id) => {
    setProjects(projects.filter((p) => p.id !== id));
    if (window.cortexAPI?.deleteDiskProject) {
      window.cortexAPI.deleteDiskProject(id).catch(() => {});
    }
  };

  // Volver a la pantalla de proyectos (asegura sincronizar los últimos cambios antes de guardar)
  const handleGoHome = useCallback(() => {
    setIsPlaying(false);
    const activeId = currentProjectIdRef.current;
    if (activeId) {
      const latestTracks = tracksRef.current;
      const projectThumbnail =
        latestTracks.flatMap((t) => t.clips).find((c) => c.thumbnail)?.thumbnail ||
        mediaPool.find((m) => m.thumbnail)?.thumbnail ||
        null;
      const synced = projectsRef.current.map((p) =>
        p.id === activeId
          ? {
              ...p,
              name: projectName,
              aspectRatio,
              mediaPool,
              tracks: latestTracks,
              totalDuration,
              clipCount: totalClipCount,
              thumbnail: projectThumbnail,
              updatedAt: new Date().toISOString()
            }
          : p
      );
      projectsRef.current = synced;
      setProjects(synced);
    }
    persistProjects();
    setViewMode('home');
  }, [aspectRatio, mediaPool, persistProjects, projectName, totalClipCount, totalDuration]);

  // Completar metadatos de los archivos importados. El proceso principal ya calcula la
  // duración con ffprobe, así que aquí solo se generan miniaturas (en paralelo).
  const addFilesToMediaPool = useCallback(async (files) => {
    if (!files || files.length === 0) return [];
    const processedFiles = await Promise.all(
      files.map(async (file) => {
        const url = normalizeMediaUrl(file.url, file.path);
        let thumbnail = null;
        if (file.type === 'video') {
          thumbnail = await window.cortexAPI.extractThumbnail(file.path).catch(() => null);
        } else if (file.type === 'image') {
          thumbnail = url;
        }
        return {
          ...file,
          url,
          duration: file.duration || (file.type === 'image' ? 3 : 30),
          thumbnail
        };
      })
    );
    setMediaPool((prev) => {
      // Evitar duplicados del mismo archivo en la biblioteca
      const known = new Set(prev.map((m) => m.path));
      return [...prev, ...processedFiles.filter((f) => !known.has(f.path))];
    });
    return processedFiles;
  }, []);

  // Importar archivos multimedia (usa la carpeta predeterminada fija o la última carpeta usada)
  const handleImportFiles = useCallback(async () => {
    if (window.cortexAPI?.openFiles) {
      try {
        const files = await window.cortexAPI.openFiles();
        await addFilesToMediaPool(files);
        if (window.cortexAPI?.getSettings) {
          const updated = await window.cortexAPI.getSettings().catch(() => null);
          if (updated) setSettings((prev) => ({ ...prev, ...updated }));
        }
      } catch (err) {
        console.error('Error importando archivos:', err);
      }
    } else {
      const mockItem = {
        id: 'mock_' + Date.now(),
        name: 'Video_Demo.mp4',
        type: 'video',
        url: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4',
        path: '/sample/BigBuckBunny.mp4',
        duration: 15.0,
        thumbnail: null
      };
      setMediaPool((prev) => [...prev, mockItem]);
    }
  }, [addFilesToMediaPool]);

  // Fijar o limpiar la carpeta predeterminada de importación
  const handlePickDefaultImportDir = useCallback(async () => {
    if (!window.cortexAPI?.pickFolder) return;
    const chosen = await window.cortexAPI.pickFolder(
      settings.defaultImportDir || settings.lastImportDir,
      'Elegir carpeta predeterminada para importar medios'
    );
    if (!chosen) return;
    const next = { ...settings, defaultImportDir: chosen };
    setSettings(next);
    if (window.cortexAPI?.saveSettings) {
      const saved = await window.cortexAPI.saveSettings(next).catch(() => next);
      if (saved) setSettings(saved);
    }
  }, [settings]);

  const handleClearDefaultImportDir = useCallback(async () => {
    const next = { ...settings, defaultImportDir: null };
    setSettings(next);
    if (window.cortexAPI?.saveSettings) {
      const saved = await window.cortexAPI.saveSettings(next).catch(() => next);
      if (saved) setSettings(saved);
    }
  }, [settings]);

  // Helper para persistir Mi Kit permanente en disco y localStorage
  const saveKitList = useCallback((updater) => {
    setKitItems((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      try {
        localStorage.setItem(KIT_STORAGE_KEY, JSON.stringify(next));
      } catch {}
      if (window.cortexAPI?.saveLibrary) {
        window.cortexAPI.saveLibrary(next).catch(() => {});
      }
      return next;
    });
  }, []);

  // Guardar o quitar un recurso del proyecto en ★ Mi Kit permanente
  const handleToggleKitItem = useCallback((item) => {
    if (!item?.path) return;
    saveKitList((prev) => {
      const exists = prev.some((k) => k.path === item.path);
      if (exists) {
        return prev.filter((k) => k.path !== item.path);
      }
      const kitEntry = {
        id: 'kit_' + Date.now() + '_' + Math.random().toString(36).substring(7),
        name: item.name,
        type: item.type,
        path: item.path,
        url: normalizeMediaUrl(item.url, item.path),
        duration: item.duration || (item.type === 'image' ? 3 : 30),
        size: item.size || 0,
        thumbnail: normalizeThumbnailUrl(item.thumbnail, item.path, item.type),
        addedAt: new Date().toISOString()
      };
      return [kitEntry, ...prev];
    });
  }, [saveKitList]);

  // Importar archivos directamente a ★ Mi Kit permanente
  const handleImportToKit = useCallback(async () => {
    if (!window.cortexAPI?.openFiles) return;
    try {
      const files = await window.cortexAPI.openFiles(settings.kitFolderDir || settings.defaultImportDir || null);
      if (!files || files.length === 0) return;
      const processed = await Promise.all(
        files.map(async (file) => {
          const url = normalizeMediaUrl(file.url, file.path);
          let thumbnail = null;
          if (file.type === 'video' && window.cortexAPI?.extractThumbnail) {
            thumbnail = await window.cortexAPI.extractThumbnail(file.path).catch(() => null);
          } else if (file.type === 'image') {
            thumbnail = url;
          }
          return {
            id: 'kit_' + Date.now() + '_' + Math.random().toString(36).substring(7),
            name: file.name,
            type: file.type,
            path: file.path,
            url,
            duration: file.duration || (file.type === 'image' ? 3 : 30),
            size: file.size || 0,
            thumbnail,
            addedAt: new Date().toISOString()
          };
        })
      );
      saveKitList((prev) => {
        const known = new Set(prev.map((m) => m.path));
        return [...processed.filter((f) => !known.has(f.path)), ...prev];
      });
    } catch (err) {
      console.error('Error añadiendo archivos a Mi Kit:', err);
    }
  }, [settings.kitFolderDir, settings.defaultImportDir, saveKitList]);

  // Vincular / escanear una carpeta entera dentro de ★ Mi Kit
  const handleSyncKitFolder = useCallback(async () => {
    if (!window.cortexAPI?.pickFolder || !window.cortexAPI?.scanMediaFolder) return;
    const chosen = await window.cortexAPI.pickFolder(
      settings.kitFolderDir || settings.defaultImportDir,
      'Elegir carpeta de recursos para Mi Kit'
    );
    if (!chosen) return;
    const nextSettings = { ...settings, kitFolderDir: chosen };
    setSettings(nextSettings);
    if (window.cortexAPI?.saveSettings) {
      window.cortexAPI.saveSettings(nextSettings).catch(() => {});
    }
    const scanned = await window.cortexAPI.scanMediaFolder(chosen).catch(() => []);
    if (!scanned || scanned.length === 0) return;
    const processed = await Promise.all(
      scanned.map(async (file) => {
        const url = normalizeMediaUrl(file.url, file.path);
        let thumbnail = null;
        if (file.type === 'video' && window.cortexAPI?.extractThumbnail) {
          thumbnail = await window.cortexAPI.extractThumbnail(file.path).catch(() => null);
        } else if (file.type === 'image') {
          thumbnail = url;
        }
        return {
          id: 'kit_' + Date.now() + '_' + Math.random().toString(36).substring(7),
          name: file.name,
          type: file.type,
          path: file.path,
          url,
          duration: file.duration || (file.type === 'image' ? 3 : 30),
          size: file.size || 0,
          thumbnail,
          addedAt: new Date().toISOString()
        };
      })
    );
    saveKitList((prev) => {
      const known = new Set(prev.map((m) => m.path));
      return [...processed.filter((f) => !known.has(f.path)), ...prev];
    });
  }, [settings, saveKitList]);

  const handleRemoveKitItem = useCallback((itemId) => {
    saveKitList((prev) => prev.filter((k) => k.id !== itemId));
  }, [saveKitList]);

  // Importar arrastrando archivos desde el explorador del sistema
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const dragDepthRef = useRef(0);

  const handleDragEnter = useCallback((e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  }, []);

  const handleDragLeave = useCallback((e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDraggingFiles(false);
  }, []);

  const handleDragOver = useCallback((e) => {
    if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
  }, []);

  const handleDrop = useCallback(async (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    const api = window.cortexAPI;
    if (!api?.getPathForFile || !api?.describeFiles) return;
    try {
      const paths = Array.from(e.dataTransfer.files).map((f) => api.getPathForFile(f)).filter(Boolean);
      const files = await api.describeFiles(paths);
      await addFilesToMediaPool(files);
      setActiveTab('media');
    } catch (err) {
      console.error('Error importando archivos arrastrados:', err);
    }
  }, [addFilesToMediaPool]);

  // Cuando el navegador carga los metadatos reales, recortar el clip solo si excede el
  // final del archivo. Antes se sobrescribía la duración y se perdían cortes y recortes.
  const handleUpdateClipDuration = useCallback((clipId, mediaDuration) => {
    if (!mediaDuration || isNaN(mediaDuration) || mediaDuration <= 0) return;
    updateTracks((prevTracks) => {
      let changed = false;
      const next = prevTracks.map((t) => {
        if (!t.clips.some((c) => c.id === clipId)) return t;
        return {
          ...t,
          clips: t.clips.map((c) => {
            if (c.id !== clipId) return c;
            const available = (mediaDuration - (c.offset || 0)) / (c.speed || 1);
            const maxDur = Math.round(available * 100) / 100;
            if (maxDur <= 0.1 || c.duration <= maxDur + 0.05) return c;
            changed = true;
            return { ...c, duration: maxDur };
          })
        };
      });
      return changed ? next : prevTracks;
    }, false);
  }, [updateTracks]);

  // Añadir medio a cualquiera de las pistas universales (con pegado automático o en pista/tiempo elegidos al arrastrar)
  const handleAddMediaToTimeline = useCallback((mediaItem, options = {}) => {
    const { targetTrackId = null, startTime = null } = options || {};
    const hasExplicitStart = typeof startTime === 'number' && Number.isFinite(startTime);
    const clipDuration = (mediaItem.duration && mediaItem.duration > 0)
      ? mediaItem.duration
      : (mediaItem.type === 'image' ? 5.0 : 30);

    let finalStart = hasExplicitStart
      ? Math.max(0, Math.round(startTime * 100) / 100)
      : Math.round(currentTimeRef.current * 100) / 100;

    updateTracks((prevTracks) => {
      let workingTracks = [...prevTracks];

      if (workingTracks.length === 0) {
        workingTracks = [{ id: 'track_1', name: 'Pista 1', clips: [] }];
      }

      // Si el usuario soltó sobre una pista concreta, respetarla SOLO si es compatible con el tipo del medio
      // (pistas de audio solo admiten audio; pistas de video/imagen solo admiten video/imagen).
      const explicitTrackIdx = targetTrackId
        ? workingTracks.findIndex((t) => t.id === targetTrackId)
        : -1;

      let targetTrackIndex =
        explicitTrackIdx !== -1 && isTrackCompatibleWithType(workingTracks[explicitTrackIdx], mediaItem.type)
          ? explicitTrackIdx
          : -1;

      if (targetTrackIndex === -1) {
        if (mediaItem.type === 'audio') {
          // Buscar una pista de audio existente o una pista vacía (preferiblemente abajo)
          targetTrackIndex = workingTracks.findIndex((t) => getTrackCategory(t) === 'audio');
          if (targetTrackIndex === -1) {
            for (let i = workingTracks.length - 1; i >= 0; i--) {
              if (workingTracks[i].clips.length === 0) {
                targetTrackIndex = i;
                break;
              }
            }
          }
          if (targetTrackIndex === -1) {
            workingTracks.push({
              id: 'track_' + Date.now() + '_audio',
              name: `Audio ${workingTracks.filter((t) => getTrackCategory(t) === 'audio').length + 1}`,
              muted: false,
              hidden: false,
              clips: []
            });
            targetTrackIndex = workingTracks.length - 1;
          }
        } else if (mediaItem.type === 'image') {
          // Imagen: si hay video en alguna pista, colocar en otra pista visual/vacía arriba (para quedar encima del video),
          // o en cualquier pista visual compatible
          const hasVideo = workingTracks.some((t) => t.clips.some((c) => c.type === 'video'));
          if (hasVideo) {
            targetTrackIndex = workingTracks.findIndex(
              (t) =>
                isTrackCompatibleWithType(t, 'image') &&
                !t.clips.some((c) => c.type === 'video')
            );
            if (targetTrackIndex === -1) {
              workingTracks.unshift({
                id: 'track_' + Date.now() + '_overlay',
                name: 'Fotos / Superposición',
                muted: false,
                hidden: false,
                clips: []
              });
              targetTrackIndex = 0;
            }
          } else {
            targetTrackIndex = workingTracks.findIndex((t) => isTrackCompatibleWithType(t, 'image'));
          }
        } else {
          // Video: primera pista visual existente o vacía
          targetTrackIndex = workingTracks.findIndex((t) => getTrackCategory(t) === 'visual');
          if (targetTrackIndex === -1) {
            targetTrackIndex = workingTracks.findIndex((t) => t.clips.length === 0);
          }
        }

        if (targetTrackIndex === -1) {
          workingTracks.push({
            id: 'track_' + Date.now() + '_visual',
            name: `Video ${workingTracks.filter((t) => getTrackCategory(t) === 'visual').length + 1}`,
            muted: false,
            hidden: false,
            clips: []
          });
          targetTrackIndex = workingTracks.length - 1;
        }
      }

      const targetTrack = workingTracks[targetTrackIndex] || workingTracks[0];

      if (!hasExplicitStart && targetTrack && targetTrack.clips.length > 0 && mediaItem.type !== 'image') {
        const lastClipEnd = targetTrack.clips.reduce((max, c) => Math.max(max, c.start + c.duration), 0);
        // Pegado automático: si está cerca del final o al final del proyecto, pegar al final del último clip
        if (Math.abs(finalStart - lastClipEnd) < 0.6 || finalStart >= lastClipEnd) {
          finalStart = Math.round(lastClipEnd * 100) / 100;
        } else {
          // Si está cerca del final de algún clip intermedio, pegar a ese clip
          for (const c of targetTrack.clips) {
            const cEnd = c.start + c.duration;
            if (Math.abs(finalStart - cEnd) < 0.4) {
              finalStart = Math.round(cEnd * 100) / 100;
              break;
            }
          }
        }
      }

      // Si es una imagen colocada en modo superposición sobre video, escala por defecto elegante (0.45 = 45%) para no tapar la pantalla
      const isOverlayImage = mediaItem.type === 'image';
      const defaultScale = isOverlayImage ? 0.45 : 1;

      const newClip = {
        id: 'clip_' + Date.now() + '_' + Math.random().toString(36).substring(7),
        mediaId: mediaItem.id,
        name: mediaItem.name,
        type: mediaItem.type,
        path: mediaItem.path,
        url: normalizeMediaUrl(mediaItem.url, mediaItem.path),
        thumbnail: mediaItem.thumbnail || (mediaItem.type === 'image' ? normalizeMediaUrl(mediaItem.url, mediaItem.path) : null),
        start: finalStart,
        duration: clipDuration,
        offset: 0,
        opacity: 1,
        scale: defaultScale,
        posX: 0,
        posY: 0,
        volume: 1
      };

      setSelectedClipId(newClip.id);
      if (!hasExplicitStart) {
        setCurrentTime(Math.round((finalStart + clipDuration) * 100) / 100);
      }

      return workingTracks.map((t, idx) => {
        if (idx === targetTrackIndex) {
          return { ...t, clips: [...t.clips, newClip] };
        }
        return t;
      });
    });
  }, [updateTracks]);

  // Añadir texto a las pistas universales (con pegado automático o pista/tiempo elegidos al arrastrar)
  const handleAddTextToTimeline = useCallback((preset = null, options = {}) => {
    const { targetTrackId = null, startTime = null } = options || {};
    const hasExplicitStart = typeof startTime === 'number' && Number.isFinite(startTime);
    let finalStart = hasExplicitStart
      ? Math.max(0, Math.round(startTime * 100) / 100)
      : Math.round(currentTimeRef.current * 100) / 100;
    const duration = 3.0;

    updateTracks((prevTracks) => {
      const workingTracks = [...prevTracks];
      const explicitIdx = targetTrackId ? workingTracks.findIndex((t) => t.id === targetTrackId) : -1;
      let targetIdx =
        explicitIdx !== -1 && isTrackCompatibleWithType(workingTracks[explicitIdx], 'text')
          ? explicitIdx
          : -1;

      if (targetIdx === -1) {
        // Reutilizar una pista de texto existente (que no sea de subtítulos)
        targetIdx = workingTracks.findIndex(
          (t) =>
            t.clips.length > 0 &&
            t.clips.every((c) => c.type === 'text' && !c.isSubtitle)
        );
      }
      if (targetIdx === -1 && workingTracks.length > 0 && workingTracks[0].clips.length === 0) {
        targetIdx = 0;
      }
      if (targetIdx === -1) {
        // El texto siempre va encima del video: crear la pista arriba para que sea visible al instante
        workingTracks.unshift({
          id: 'track_' + Date.now() + '_text',
          name: 'Texto',
          muted: false,
          hidden: false,
          clips: []
        });
        targetIdx = 0;
      }

      const targetTrack = workingTracks[targetIdx];
      if (!hasExplicitStart && targetTrack && targetTrack.clips.length > 0) {
        for (const c of targetTrack.clips) {
          const cEnd = c.start + c.duration;
          if (Math.abs(finalStart - cEnd) < 0.4) {
            finalStart = Math.round(cEnd * 100) / 100;
            break;
          }
        }
      }

      const newText = {
        id: 'text_' + Date.now() + '_' + Math.random().toString(36).substring(7),
        type: 'text',
        text: preset ? preset.text : 'Tu Texto Aquí',
        start: finalStart,
        duration: duration,
        fontSize: preset ? preset.fontSize : 42,
        color: preset ? preset.color : '#FFFFFF',
        bgColor: preset ? preset.bgColor : 'transparent',
        fontFamily: preset ? preset.fontFamily : 'system-ui, sans-serif',
        strokeColor: preset ? preset.strokeColor : '#000000',
        strokeWidth: preset ? preset.strokeWidth : 2,
        positionY: preset ? preset.positionY : 50,
        isSubtitle: false
      };

      setSelectedClipId(newText.id);

      return workingTracks.map((t, idx) => {
        if (idx === targetIdx) {
          return { ...t, clips: [...t.clips, newText] };
        }
        return t;
      });
    });
  }, [updateTracks]);

  // Soltar archivos desde el explorador del sistema directamente sobre una pista de la línea de tiempo
  const handleDropFilesToTrack = useCallback(async (fileList, targetTrackId, startTime) => {
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    const api = window.cortexAPI;
    if (!api?.describeFiles || !fileList?.length) return;
    try {
      const paths = Array.from(fileList)
        .map((f) => (typeof f === 'string' ? f : api.getPathForFile?.(f)))
        .filter(Boolean);
      if (paths.length === 0) return;
      const files = await api.describeFiles(paths);
      const processed = await addFilesToMediaPool(files);
      let cursor = typeof startTime === 'number' && Number.isFinite(startTime) ? Math.max(0, startTime) : currentTimeRef.current;
      processed.forEach((item) => {
        handleAddMediaToTimeline(item, { targetTrackId, startTime: cursor });
        cursor += item.duration || (item.type === 'image' ? 5.0 : 30);
      });
    } catch (err) {
      console.error('Error importando archivos a pista:', err);
    }
  }, [addFilesToMediaPool, handleAddMediaToTimeline]);

  // Arrastrar y soltar archivos nativos en Tauri (entrega rutas absolutas y posición real del cursor)
  useEffect(() => {
    if (viewMode !== 'editor' || !window.cortexAPI?.onNativeFileDrop) return;
    return window.cortexAPI.onNativeFileDrop(async (payload) => {
      if (!payload) return;
      if (payload.type === 'enter' || payload.type === 'over') {
        setIsDraggingFiles(true);
      } else if (payload.type === 'leave') {
        setIsDraggingFiles(false);
      } else if (payload.type === 'drop') {
        setIsDraggingFiles(false);
        const paths = Array.isArray(payload.paths) ? payload.paths : [];
        if (paths.length === 0) return;

        // Comprobar si soltó sobre una pista concreta de la línea de tiempo
        let targetTrackId = null;
        if (payload.position && typeof document !== 'undefined') {
          const dpr = window.devicePixelRatio || 1;
          const x = payload.position.x / dpr;
          const y = payload.position.y / dpr;
          const el = document.elementFromPoint(x, y);
          targetTrackId = el?.closest?.('[data-track-id]')?.getAttribute('data-track-id') || null;
        }

        if (targetTrackId) {
          await handleDropFilesToTrack(paths, targetTrackId, currentTimeRef.current);
        } else if (window.cortexAPI?.describeFiles) {
          try {
            const files = await window.cortexAPI.describeFiles(paths);
            await addFilesToMediaPool(files);
            setActiveTab('media');
          } catch (err) {
            console.error('Error importando archivos arrastrados:', err);
          }
        }
      }
    });
  }, [viewMode, addFilesToMediaPool, handleDropFilesToTrack]);

  // Eliminar de biblioteca
  const handleDeleteMedia = useCallback((mediaId) => {
    setMediaPool((prev) => prev.filter((m) => m.id !== mediaId));
  }, []);

  // Aplicar tema de subtítulo viral (TikTok Azul, Amarillo, etc.) con el modo de fondo activo o especificado
  const handleApplySubtitleTheme = useCallback((theme, bgMode = activeBgMode) => {
    setActiveThemeId(theme.id);
    const bgConfig = SUBTITLE_BG_MODES.find((b) => b.id === bgMode) || SUBTITLE_BG_MODES[0];
    updateTracks((prevTracks) =>
      prevTracks.map((t) => ({
        ...t,
        clips: t.clips.map((c) => {
          if (c.type !== 'text' || !c.isSubtitle) return c;
          return {
            ...c,
            color: bgConfig.baseColor,
            highlightColor: theme.highlightColor,
            bgColor: bgConfig.bgColor,
            fontFamily: theme.fontFamily,
            fontSize: theme.fontSize,
            strokeColor: bgConfig.strokeColor,
            strokeWidth: bgConfig.strokeWidth,
            positionY: theme.positionY,
            uppercase: theme.uppercase ?? c.uppercase ?? true,
            karaoke: true
          };
        })
      }))
    );
  }, [activeBgMode, updateTracks]);

  // Cambiar modo de fondo para todos los subtítulos (Negro, Blanco fácil lectura, Transparente, Azul noche)
  const handleChangeBgMode = useCallback((newBgMode) => {
    setActiveBgMode(newBgMode);
    const activeTheme = SUBTITLE_THEMES.find((th) => th.id === activeThemeId) || SUBTITLE_THEMES[0];
    handleApplySubtitleTheme(activeTheme, newBgMode);
  }, [activeThemeId, handleApplySubtitleTheme]);

  // Aplicar subtítulos automáticos con el tema viral activo y el modo de fondo seleccionado
  const handleApplySubtitles = useCallback((generatedSubtitles) => {
    const activeTheme = SUBTITLE_THEMES.find((th) => th.id === activeThemeId) || SUBTITLE_THEMES[0];
    const bgConfig = SUBTITLE_BG_MODES.find((b) => b.id === activeBgMode) || SUBTITLE_BG_MODES[0];

    const universalSubClips = generatedSubtitles.map((sub) => ({
      ...sub,
      type: 'text',
      isSubtitle: true,
      karaoke: true,
      words: sub.words || [],
      color: bgConfig.baseColor,
      highlightColor: activeTheme.highlightColor,
      bgColor: bgConfig.bgColor,
      fontFamily: activeTheme.fontFamily,
      fontSize: activeTheme.fontSize,
      strokeColor: bgConfig.strokeColor,
      strokeWidth: bgConfig.strokeWidth,
      positionY: activeTheme.positionY,
      uppercase: activeTheme.uppercase !== undefined ? activeTheme.uppercase : true
    }));

    // Colocar siempre los subtítulos en su propia pista independiente (nunca mezclados sobre el video/audio)
    updateTracks((prevTracks) => {
      const workingTracks = [...prevTracks];

      // 1. Reutilizar una pista dedicada exclusivamente a subtítulos si ya existe
      let subTrackIdx = workingTracks.findIndex(
        (t) =>
          (t.clips.length > 0 && t.clips.every((c) => c.type === 'text' && c.isSubtitle)) ||
          (t.clips.length === 0 && (t.name || '').toLowerCase().includes('subt'))
      );

      // 2. Si no existe, usar la primera pista vacía que no sea la Pista 1 principal
      if (subTrackIdx === -1) {
        subTrackIdx = workingTracks.findIndex((t, idx) => idx > 0 && t.clips.length === 0);
      }

      // 3. Si todas las pistas tienen contenido, crear una nueva pista dedicada para Subtítulos
      if (subTrackIdx === -1) {
        return [
          ...workingTracks,
          {
            id: `track_${Date.now()}_subs`,
            name: 'Subtítulos',
            muted: false,
            hidden: false,
            clips: universalSubClips
          }
        ];
      }

      return workingTracks.map((t, idx) => {
        if (idx === subTrackIdx) {
          return {
            ...t,
            name: t.name && t.name.toLowerCase().includes('subt') ? t.name : 'Subtítulos',
            clips: [...t.clips, ...universalSubClips]
          };
        }
        return t;
      });
    });

    setActiveTab('subtitles');
  }, [activeThemeId, activeBgMode, updateTracks]);

  // Subtítulos activos ordenados por tiempo de inicio para búsqueda binaria O(log N) en cada frame
  const allSubtitles = useMemo(() => {
    const subs = tracks.flatMap((t) => t.clips.filter((c) => c.type === 'text' && c.isSubtitle));
    subs.sort((a, b) => a.start - b.start);
    return subs;
  }, [tracks]);

  // Solo el id del subtítulo activo llega al panel lateral, así no se re-renderiza en cada frame
  const activeSubtitleId = useMemo(() => {
    let lo = 0;
    let hi = allSubtitles.length - 1;
    let candidate = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (allSubtitles[mid].start <= currentTime) {
        candidate = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (candidate !== -1) {
      const sub = allSubtitles[candidate];
      if (currentTime >= sub.start && currentTime <= sub.start + sub.duration) {
        return sub.id;
      }
    }
    return null;
  }, [allSubtitles, currentTime]);

  const handleSelectSubtitle = useCallback((sub) => {
    setSelectedClipId(sub.id);
    setCurrentTime(sub.start);
  }, []);

  // --- Filtros ---
  const selectedClip = useMemo(() => {
    if (!selectedClipId) return null;
    for (const t of tracks) {
      const found = t.clips.find((c) => c.id === selectedClipId);
      if (found) return found;
    }
    return null;
  }, [tracks, selectedClipId]);

  const updateClipById = useCallback((clipId, fields) => {
    updateTracks((prev) =>
      prev.map((t) =>
        t.clips.some((c) => c.id === clipId)
          ? { ...t, clips: t.clips.map((c) => (c.id === clipId ? { ...c, ...fields } : c)) }
          : t
      )
    );
  }, [updateTracks]);

  // Añadir un bloque/capa de filtro estilo CapCut en su propia pista (o en la pista donde se suelte)
  const handleAddFilterToTimeline = useCallback((presetOrId, options = {}) => {
    const preset =
      typeof presetOrId === 'string'
        ? FILTER_PRESETS.find((f) => f.id === presetOrId) || FILTER_PRESETS[1]
        : presetOrId || FILTER_PRESETS[1];
    if (!preset) return;

    const { targetTrackId = null, startTime = null } = options || {};
    const hasExplicitStart = typeof startTime === 'number' && Number.isFinite(startTime);
    const finalStart = hasExplicitStart
      ? Math.max(0, Math.round(startTime * 100) / 100)
      : Math.round(currentTimeRef.current * 100) / 100;

    updateTracks((prevTracks) => {
      const workingTracks = [...prevTracks];
      const explicitIdx = targetTrackId ? workingTracks.findIndex((t) => t.id === targetTrackId) : -1;
      let targetIdx =
        explicitIdx !== -1 && isTrackCompatibleWithType(workingTracks[explicitIdx], 'filter')
          ? explicitIdx
          : -1;

      if (targetIdx === -1) {
        // Reutilizar una pista dedicada de filtros que no se solape en ese instante
        targetIdx = workingTracks.findIndex(
          (t) =>
            getTrackCategory(t) === 'filter' &&
            !t.clips.some((c) => finalStart < c.start + c.duration && finalStart + 5.0 > c.start)
        );
      }

      if (targetIdx === -1) {
        // Como una pista de filtro solo afecta a las pistas DEBAJO de ella, insertar la nueva pista de filtro
        // justo ENCIMA de la primera pista visual para que aplique de inmediato al video/fotos de abajo.
        const firstVisualIdx = workingTracks.findIndex((t) => getTrackCategory(t) === 'visual');
        const newFilterTrack = {
          id: `track_${Date.now()}_filter`,
          name: `Filtros ${workingTracks.filter((t) => getTrackCategory(t) === 'filter').length + 1}`,
          muted: false,
          hidden: false,
          clips: []
        };
        if (firstVisualIdx !== -1) {
          workingTracks.splice(firstVisualIdx, 0, newFilterTrack);
          targetIdx = firstVisualIdx;
        } else {
          workingTracks.unshift(newFilterTrack);
          targetIdx = 0;
        }
      }

      const newFilterClip = {
        id: 'filter_' + Date.now() + '_' + Math.random().toString(36).substring(7),
        type: 'filter',
        name: preset.id === 'none' ? 'Ajuste libre' : preset.name,
        filterId: preset.id,
        filterIntensity: 1,
        start: finalStart,
        duration: 5.0
      };

      setSelectedClipId(newFilterClip.id);

      return workingTracks.map((t, idx) =>
        idx === targetIdx ? { ...t, clips: [...t.clips, newFilterClip] } : t
      );
    });
  }, [updateTracks]);

  const handleApplyFilter = useCallback((filterId) => {
    const preset = FILTER_PRESETS.find((f) => f.id === filterId);
    if (selectedClip?.type === 'filter') {
      updateClipById(selectedClip.id, {
        filterId,
        name: filterId === 'none' ? 'Ajuste libre' : (preset?.name || filterId),
        filterIntensity: selectedClip.filterIntensity ?? 1
      });
      return;
    }
    if (preset) {
      handleAddFilterToTimeline(preset);
    }
  }, [selectedClip, updateClipById, handleAddFilterToTimeline]);

  const handleApplyFilterToAll = useCallback((filterId) => {
    updateTracks((prev) =>
      prev.map((t) => ({
        ...t,
        clips: t.clips.map((c) => (isTransitionableClip(c) ? { ...c, filterId, filterIntensity: c.filterIntensity ?? 1 } : c))
      }))
    );
  }, [updateTracks]);

  // --- Transiciones ---
  // Precalcular pares visuales adyacentes SOLO cuando cambian las pistas (evita O(N²) en cada tick de reproducción)
  const adjacentVisualCuts = useMemo(() => {
    const cuts = [];
    tracks.forEach((track) => {
      const visual = track.clips.filter(isTransitionableClip);
      if (visual.length < 2) return;
      visual.sort((a, b) => a.start - b.start);
      for (let i = 1; i < visual.length; i++) {
        const prev = visual[i - 1];
        const clip = visual[i];
        if (Math.abs((prev.start + prev.duration) - clip.start) <= 0.05) {
          cuts.push({ clip, prev });
        }
      }
    });
    return cuts;
  }, [tracks]);

  // Destino: el clip seleccionado si tiene un clip anterior pegado en su pista; si no,
  // el corte entre clips visuales más cercano al cabezal (a menos de 1 s).
  const transitionTarget = useMemo(() => {
    if (selectedClip && isTransitionableClip(selectedClip)) {
      const track = tracks.find((t) => t.clips.some((c) => c.id === selectedClip.id));
      const prev = track ? findPreviousAdjacentClip(track, selectedClip) : null;
      if (prev) return { clip: selectedClip, prev };
    }
    let best = null;
    for (let i = 0; i < adjacentVisualCuts.length; i++) {
      const entry = adjacentVisualCuts[i];
      const dist = Math.abs(entry.clip.start - currentTime);
      if (dist < 1 && (!best || dist < best.dist)) {
        best = { clip: entry.clip, prev: entry.prev, dist };
      }
    }
    return best ? { clip: best.clip, prev: best.prev } : null;
  }, [tracks, selectedClip, adjacentVisualCuts, currentTime]);

  // Solo cambia de identidad cuando cambia el destino, no con cada frame del cabezal
  const transitionTargetKey = transitionTarget ? `${transitionTarget.prev.id}>${transitionTarget.clip.id}` : '';
  const stableTransitionTarget = useMemo(() => transitionTarget, [transitionTargetKey, transitionTarget?.clip, transitionTarget?.prev]);

  const handleDropTransitionToCut = useCallback((targetClipId, type, sourceClipId = null, customDuration = null, snapStart = null) => {
    if (!targetClipId || !type) return;
    updateTracks((prev) =>
      prev.map((t) => ({
        ...t,
        clips: t.clips.map((c) => {
          if (sourceClipId && sourceClipId !== targetClipId && c.id === sourceClipId) {
            return { ...c, transition: null };
          }
          if (c.id === targetClipId) {
            return {
              ...c,
              start: typeof snapStart === 'number' && Number.isFinite(snapStart) ? Math.max(0, snapStart) : c.start,
              transition: {
                type,
                duration: customDuration ?? c.transition?.duration ?? DEFAULT_TRANSITION_DURATION
              }
            };
          }
          return c;
        })
      }))
    );
    setSelectedClipId(targetClipId);
  }, [updateTracks]);

  const handleClearDraggingTransition = useCallback(() => {
    setDraggingTransition(null);
  }, []);

  // Mover el fantasma visual de transición directamente en el DOM (0 re-renders de React durante el arrastre)
  useEffect(() => {
    if (!draggingTransition) return;
    const prevCursor = document.body.style.cursor;
    document.body.style.cursor = 'grabbing';
    if (transitionGhostRef.current) {
      transitionGhostRef.current.style.transform = `translate3d(${Math.round(draggingTransition.x + 12)}px, ${Math.round(draggingTransition.y - 14)}px, 0)`;
    }

    const onMove = (e) => {
      if (transitionGhostRef.current) {
        transitionGhostRef.current.style.transform = `translate3d(${Math.round(e.clientX + 12)}px, ${Math.round(e.clientY - 14)}px, 0)`;
      }
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setDraggingTransition(null);
      }
    };
    window.addEventListener('mousemove', onMove, { passive: true });
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.cursor = prevCursor;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [draggingTransition]);

  const handleRemoveTransition = useCallback(() => {
    if (!stableTransitionTarget) return;
    updateClipById(stableTransitionTarget.clip.id, { transition: null });
  }, [stableTransitionTarget, updateClipById]);

  const handleRemoveClipTransition = useCallback((clipId) => {
    if (!clipId) return;
    updateClipById(clipId, { transition: null });
  }, [updateClipById]);

  const handleChangeTransitionDuration = useCallback((duration) => {
    if (!stableTransitionTarget?.clip.transition) return;
    updateClipById(stableTransitionTarget.clip.id, {
      transition: { ...stableTransitionTarget.clip.transition, duration }
    });
  }, [stableTransitionTarget, updateClipById]);

  const openFiltersTab = useCallback(() => setActiveTab('filters'), []);
  const openSubtitleModal = useCallback(() => setIsSubtitleModalOpen(true), []);
  const closeSubtitleModal = useCallback(() => setIsSubtitleModalOpen(false), []);
  const openExportModal = useCallback(() => setIsExportModalOpen(true), []);
  const closeExportModal = useCallback(() => setIsExportModalOpen(false), []);

  // 1. Si estamos en modo 'home', mostrar Hub de Proyectos
  if (viewMode === 'home') {
    return (
      <HomeScreen
        projects={projects}
        onNewProject={handleNewProject}
        onOpenProject={handleOpenProject}
        onDeleteProject={handleDeleteProject}
        onDuplicateProject={handleDuplicateProject}
      />
    );
  }

  // 2. Si estamos en modo 'editor', mostrar editor de Cortex
  return (
    <div
      className="cortex-editor w-screen h-screen flex flex-col bg-[#0e0e11] text-gray-100 overflow-hidden font-sans relative"
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {isDraggingFiles && (
        <div className="absolute inset-0 z-[100] bg-cyan-500/10 backdrop-blur-sm border-4 border-dashed border-cyan-400/70 flex items-center justify-center pointer-events-none">
          <div className="bg-[#16161a]/95 px-8 py-6 rounded-2xl border border-cyan-500/40 shadow-2xl text-center">
            <p className="text-lg font-bold text-cyan-300">Suelta para importar</p>
            <p className="text-xs text-gray-400 mt-1">Videos, fotos y audios se añadirán a la biblioteca</p>
          </div>
        </div>
      )}

      {/* Barra Superior con botón para volver a Proyectos */}
      <Navbar
        projectName={projectName}
        setProjectName={setProjectName}
        currentTime={currentTime}
        totalDuration={totalDuration}
        isPlaying={isPlaying}
        setIsPlaying={setIsPlaying}
        aspectRatio={aspectRatio}
        setAspectRatio={setAspectRatio}
        onOpenAutoSubtitles={openSubtitleModal}
        onOpenExport={openExportModal}
        onGoHome={handleGoHome}
        saveState={saveState}
        canUndo={historyFlags.canUndo}
        canRedo={historyFlags.canRedo}
        onUndo={handleUndo}
        onRedo={handleRedo}
      />

      {/* Área Central: Medios + Reproductor Canvas + Inspector */}
      <div className="studio-workspace flex-1 flex overflow-hidden">
        <MediaPanel
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          mediaPool={mediaPool}
          kitItems={kitItems}
          defaultImportDir={settings.defaultImportDir}
          lastImportDir={settings.lastImportDir}
          kitFolderDir={settings.kitFolderDir}
          onImportFiles={handleImportFiles}
          onPickDefaultImportDir={handlePickDefaultImportDir}
          onClearDefaultImportDir={handleClearDefaultImportDir}
          onToggleKitItem={handleToggleKitItem}
          onImportToKit={handleImportToKit}
          onSyncKitFolder={handleSyncKitFolder}
          onRemoveKitItem={handleRemoveKitItem}
          onAddMediaToTimeline={handleAddMediaToTimeline}
          onAddTextToTimeline={handleAddTextToTimeline}
          onDeleteMedia={handleDeleteMedia}
          subtitles={allSubtitles}
          onOpenAutoSubtitles={openSubtitleModal}
          onSelectSubtitle={handleSelectSubtitle}
          onApplySubtitleTheme={handleApplySubtitleTheme}
          activeThemeId={activeThemeId}
          activeBgMode={activeBgMode}
          onChangeBgMode={handleChangeBgMode}
          activeSubtitleId={activeSubtitleId}
          selectedClip={selectedClip}
          onApplyFilter={handleApplyFilter}
          onAddFilterToTimeline={handleAddFilterToTimeline}
          onApplyFilterToAll={handleApplyFilterToAll}
          transitionTarget={stableTransitionTarget}
          onRemoveTransition={handleRemoveTransition}
          onChangeTransitionDuration={handleChangeTransitionDuration}
          onTransitionDragStart={setDraggingTransition}
        />

        <CanvasPlayer
          currentTime={currentTime}
          setCurrentTime={setCurrentTime}
          totalDuration={totalDuration}
          isPlaying={isPlaying}
          setIsPlaying={setIsPlaying}
          aspectRatio={aspectRatio}
          tracks={tracks}
          onUpdateClipDuration={handleUpdateClipDuration}
        />

        <PropertiesPanel
          selectedClipId={selectedClipId}
          tracks={tracks}
          setTracks={updateTracks}
          totalDuration={totalDuration}
          aspectRatio={aspectRatio}
          onOpenFilters={openFiltersTab}
        />
      </div>

      {/* Línea de Tiempo: Pistas Universales con soporte libre para Video, Audio, Fotos y Texto */}
      <Timeline
        currentTime={currentTime}
        setCurrentTime={setCurrentTime}
        totalDuration={totalDuration}
        tracks={tracks}
        setTracks={updateTracks}
        selectedClipId={selectedClipId}
        setSelectedClipId={setSelectedClipId}
        zoom={zoom}
        setZoom={setZoom}
        isPlaying={isPlaying}
        onDropMediaToTrack={handleAddMediaToTimeline}
        onDropTextToTrack={handleAddTextToTimeline}
        onDropFilterToTrack={handleAddFilterToTimeline}
        onDropFilesToTrack={handleDropFilesToTrack}
        onRemoveClipTransition={handleRemoveClipTransition}
        draggingTransition={draggingTransition}
        onStartTransitionDrag={setDraggingTransition}
        onDropTransitionToCut={handleDropTransitionToCut}
        onClearDraggingTransition={handleClearDraggingTransition}
      />

      {draggingTransition && (
        <div
          ref={transitionGhostRef}
          style={{
            transform: `translate3d(${Math.round(draggingTransition.x + 12)}px, ${Math.round(draggingTransition.y - 14)}px, 0)`
          }}
          className="fixed top-0 left-0 z-[120] pointer-events-none px-2.5 py-1 rounded-full bg-cyan-400 text-black text-[11px] font-extrabold shadow-xl border border-white/80 flex items-center space-x-1.5 will-change-transform"
        >
          <span>⇄</span>
          <span>{draggingTransition.name}</span>
        </div>
      )}

      {/* Modales */}
      <AutoSubtitleModal
        isOpen={isSubtitleModalOpen}
        onClose={closeSubtitleModal}
        mediaPool={mediaPool}
        tracks={tracks}
        onApplySubtitles={handleApplySubtitles}
      />

      <ExportModal
        isOpen={isExportModalOpen}
        onClose={closeExportModal}
        totalDuration={totalDuration}
        aspectRatio={aspectRatio}
        tracks={tracks}
      />
    </div>
  );
}
