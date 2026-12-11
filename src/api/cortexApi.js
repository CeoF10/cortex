import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { open, save } from '@tauri-apps/plugin-dialog';
import { setMediaServerConfig } from '../utils/mediaUrl.js';

const VIDEO_EXTS = ['mp4', 'mov', 'webm', 'mkv', 'avi'];
const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'gif'];
const AUDIO_EXTS = ['mp3', 'wav', 'aac', 'm4a', 'ogg', 'flac'];

function parentDirOf(filePath) {
  if (!filePath || typeof filePath !== 'string') return null;
  const idx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  if (idx <= 0) return null;
  return filePath.slice(0, idx);
}

export function isTauriRuntime() {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function createTauriCortexAPI() {
  let cachedSettings = null;

  const ensureSettings = async () => {
    if (cachedSettings) return cachedSettings;
    try {
      cachedSettings = await invoke('get_settings');
    } catch {
      cachedSettings = {};
    }
    return cachedSettings || {};
  };

  const persistSettingsPatch = async (patch) => {
    const cur = await ensureSettings();
    const next = { ...cur, ...patch };
    try {
      cachedSettings = await invoke('save_settings', { settings: next });
      return cachedSettings;
    } catch {
      cachedSettings = next;
      return next;
    }
  };

  return {
    isTauri: true,

    openFiles: async (explicitDir = null) => {
      const cfg = await ensureSettings();
      const defaultPath = explicitDir || cfg.defaultImportDir || cfg.lastImportDir || undefined;

      const selected = await open({
        title: 'Seleccionar videos, fotos o audios',
        multiple: true,
        defaultPath,
        filters: [
          {
            name: 'Archivos Multimedia',
            extensions: [...VIDEO_EXTS, ...IMAGE_EXTS, ...AUDIO_EXTS]
          },
          { name: 'Videos', extensions: VIDEO_EXTS },
          { name: 'Imágenes', extensions: IMAGE_EXTS },
          { name: 'Audios', extensions: AUDIO_EXTS }
        ]
      });

      if (!selected) return [];
      const paths = Array.isArray(selected) ? selected : [selected];
      if (paths.length === 0) return [];

      const dir = parentDirOf(paths[0]);
      if (dir) {
        persistSettingsPatch({ lastImportDir: dir }).catch(() => {});
      }

      return invoke('describe_files', { filePaths: paths });
    },

    pickFolder: async (explicitDir = null, title = 'Seleccionar carpeta') => {
      const cfg = await ensureSettings();
      const defaultPath = explicitDir || cfg.defaultImportDir || cfg.lastImportDir || undefined;
      const chosen = await open({
        title,
        directory: true,
        multiple: false,
        defaultPath
      });
      return typeof chosen === 'string' && chosen.length > 0 ? chosen : null;
    },

    getPathForFile: (file) => file?.path || null,

    describeFiles: (filePaths) => invoke('describe_files', { filePaths }),

    scanMediaFolder: (dirPath) => invoke('scan_media_folder', { dirPath }),

    saveFileDialog: async (defaultName = 'mi_video_cortex.mp4') => {
      let safeName = Array.from(
        String(defaultName || 'mi_video_cortex.mp4')
          .split(/[\\/]/)
          .pop()
      )
        .map((ch) => (ch.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(ch) ? '_' : ch))
        .join('');
      if (!/\.mp4$/i.test(safeName)) safeName += '.mp4';

      const cfg = await ensureSettings();
      const exportDir = cfg.lastExportDir || cfg.defaultImportDir || null;
      const sep = exportDir && exportDir.includes('\\') ? '\\' : '/';
      const defaultPath = exportDir ? `${exportDir.replace(/[\\/]+$/, '')}${sep}${safeName}` : safeName;

      const chosen = await save({
        title: 'Exportar Video',
        defaultPath,
        filters: [{ name: 'Video MP4', extensions: ['mp4'] }]
      });
      if (chosen) {
        const dir = parentDirOf(chosen);
        if (dir) persistSettingsPatch({ lastExportDir: dir }).catch(() => {});
      }
      return chosen || null;
    },

    getSettings: async () => {
      cachedSettings = await invoke('get_settings');
      return cachedSettings;
    },

    saveSettings: async (settings) => {
      cachedSettings = await invoke('save_settings', { settings });
      return cachedSettings;
    },

    getLibrary: () => invoke('get_library'),

    saveLibrary: (items) => invoke('save_library', { items }),

    listDiskProjects: () => invoke('list_disk_projects'),

    saveDiskProject: (project) => invoke('save_disk_project', { project }),

    deleteDiskProject: (projectId) => invoke('delete_disk_project', { projectId }),

    getMediaMetadata: (filePath) => invoke('get_media_metadata', { filePath }),

    getWaveform: (filePath) => invoke('get_waveform', { filePath }),

    extractThumbnail: (filePath) => invoke('extract_thumbnail', { filePath }),

    transcribeMedia: (options) => invoke('transcribe_media', { options }),

    startExport: (options) => invoke('start_export', { options }),

    cancelExport: () => invoke('cancel_export'),

    onExportProgress: (callback) => {
      let disposed = false;
      let unlistenFn = null;
      listen('export:progress', (event) => {
        if (!disposed) callback(event.payload);
      })
        .then((fn) => {
          if (disposed) fn();
          else unlistenFn = fn;
        })
        .catch(() => {});
      return () => {
        disposed = true;
        if (unlistenFn) unlistenFn();
      };
    },

    onExternalUpdate: (callback) => {
      let disposed = false;
      let unlistenFn = null;
      listen('cortex:external-update', (event) => {
        if (!disposed) callback(event.payload);
      })
        .then((fn) => {
          if (disposed) fn();
          else unlistenFn = fn;
        })
        .catch(() => {});
      return () => {
        disposed = true;
        if (unlistenFn) unlistenFn();
      };
    },

    getGpuInfo: () => invoke('get_gpu_info'),

    checkDependencies: () => invoke('check_dependencies'),

    openInFolder: (filePath) => invoke('open_in_folder', { filePath }),

    setFullscreen: (fullscreen) => invoke('set_window_fullscreen', { fullscreen }),

    isFullscreen: () => invoke('is_window_fullscreen'),

    onNativeFileDrop: (handler) => {
      let disposed = false;
      let unlistenFn = null;
      getCurrentWebview()
        .onDragDropEvent((event) => {
          if (!disposed) handler(event.payload);
        })
        .then((fn) => {
          if (disposed) fn();
          else unlistenFn = fn;
        })
        .catch(() => {});
      return () => {
        disposed = true;
        if (unlistenFn) unlistenFn();
      };
    }
  };
}

export async function initCortexAPI() {
  if (typeof window === 'undefined') return;
  if (isTauriRuntime()) {
    if (!window.cortexAPI) {
      window.cortexAPI = createTauriCortexAPI();
    }
    try {
      const cfg = await invoke('get_media_server_config');
      setMediaServerConfig(cfg);
    } catch (err) {
      console.error('No se pudo obtener la configuración del servidor multimedia:', err);
    }
  }
}
