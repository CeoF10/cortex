/**
 * Convierte cualquier ruta local (Linux o Windows) o URL heredada (file://, media:///)
 * al servidor local de streaming HTTP Range de Cortex (en Tauri) o al esquema media://local/?path=...
 */
let runtimeServerConfig = null;

export function setMediaServerConfig(config) {
  if (config && typeof config.baseUrl === 'string' && typeof config.token === 'string') {
    runtimeServerConfig = { baseUrl: config.baseUrl, token: config.token };
  }
}

export function toMediaUrl(filePath) {
  if (!filePath || typeof filePath !== 'string') return '';
  const encoded = encodeURIComponent(filePath);
  if (runtimeServerConfig) {
    return `${runtimeServerConfig.baseUrl}?token=${encodeURIComponent(runtimeServerConfig.token)}&path=${encoded}`;
  }
  return `media://local/?path=${encoded}`;
}

export function normalizeMediaUrl(url, filePath) {
  // Si tenemos la ruta local absoluta, siempre generar la URL activa de streaming
  if (filePath && typeof filePath === 'string') {
    const isAbs = filePath.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(filePath) || filePath.startsWith('\\\\');
    if (isAbs) return toMediaUrl(filePath);
  }

  if (url && typeof url === 'string') {
    // Re-vincular URLs guardadas de sesiones anteriores (media://local/?path=... o http://127.0.0.1:.../media?path=...)
    if (url.startsWith('media://local/?') || /^http:\/\/127\.0\.0\.1:\d+\/media\?/.test(url)) {
      try {
        const parsed = new URL(url);
        const extracted = parsed.searchParams.get('path');
        if (extracted) return toMediaUrl(extracted);
      } catch {
        return url;
      }
      return url;
    }

    if (url.startsWith('media://')) {
      const raw = url.replace(/^media:\/\//, '');
      try {
        let decoded = decodeURIComponent(raw);
        if (!decoded.startsWith('/') && !/^[a-zA-Z]:[\\/]/.test(decoded)) {
          decoded = '/' + decoded;
        }
        return toMediaUrl(decoded);
      } catch {
        return url;
      }
    }

    if (url.startsWith('file://')) {
      try {
        const parsed = new URL(url);
        let decoded = decodeURIComponent(parsed.pathname);
        if (/^\/[a-zA-Z]:\//.test(decoded)) decoded = decoded.slice(1);
        return toMediaUrl(decoded);
      } catch {
        return url;
      }
    }

    if (url.startsWith('blob:') || url.startsWith('data:')) return url;
    if (url.startsWith('https://') || url.startsWith('http://')) return url;
  }

  return url || '';
}

export function normalizeThumbnailUrl(thumbnail, filePath, type) {
  if (typeof thumbnail === 'string' && thumbnail.startsWith('data:')) {
    return thumbnail;
  }
  if (type === 'image') {
    return normalizeMediaUrl(thumbnail, filePath) || null;
  }
  if (typeof thumbnail === 'string' && thumbnail.length > 0) {
    return normalizeMediaUrl(thumbnail, filePath) || null;
  }
  return null;
}
