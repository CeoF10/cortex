/**
 * Convierte cualquier ruta local (Linux o Windows) o URL heredada (file://, media:///)
 * al esquema seguro y multiplataforma media://local/?path=...
 */
function isTauriWindows() {
  return (
    typeof window !== 'undefined' &&
    '__TAURI_INTERNALS__' in window &&
    typeof navigator !== 'undefined' &&
    /Win/i.test(navigator.platform || navigator.userAgent || '')
  );
}

export function toMediaUrl(filePath) {
  if (!filePath || typeof filePath !== 'string') return '';
  const encoded = encodeURIComponent(filePath);
  if (isTauriWindows()) {
    return `http://media.localhost/?path=${encoded}`;
  }
  return `media://local/?path=${encoded}`;
}

export function normalizeMediaUrl(url, filePath) {
  // Si tenemos la ruta local absoluta, siempre usar el esquema seguro media://
  if (filePath && typeof filePath === 'string') {
    const isAbs = filePath.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(filePath) || filePath.startsWith('\\\\');
    if (isAbs) return toMediaUrl(filePath);
  }

  if (url && typeof url === 'string') {
    if (url.startsWith('media://local/?path=')) return url;

    if (url.startsWith('media://')) {
      const raw = url.replace(/^media:\/\//, '');
      try {
        let decoded = decodeURIComponent(raw);
        if (!decoded.startsWith('/') && !/^[a-zA-Z]:[\\/]/.test(decoded)) {
          decoded = '/' + decoded;
        }
        return toMediaUrl(decoded);
      } catch (e) {
        return url;
      }
    }

    if (url.startsWith('file://')) {
      try {
        const parsed = new URL(url);
        let decoded = decodeURIComponent(parsed.pathname);
        if (/^\/[a-zA-Z]:\//.test(decoded)) decoded = decoded.slice(1);
        return toMediaUrl(decoded);
      } catch (e) {
        return url;
      }
    }

    if (url.startsWith('blob:') || url.startsWith('data:')) return url;
    if (url.startsWith('https://') || url.startsWith('http://')) return url;
  }

  return url || '';
}
