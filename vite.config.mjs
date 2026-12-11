import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// Política de seguridad de contenido estricta para el build de producción.
// Sin scripts remotos ni eval; medios locales exclusivamente vía protocolo seguro media://.
const CSP = [
  "default-src 'self' ipc: http://ipc.localhost file:",
  "script-src 'self' file:",
  "style-src 'self' file: 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' file: data: https://fonts.gstatic.com",
  "img-src 'self' file: media: http://media.localhost asset: http://asset.localhost data: blob:",
  "media-src 'self' media: http://media.localhost asset: http://asset.localhost blob:",
  "connect-src 'self' ipc: http://ipc.localhost media: http://media.localhost",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ');

function cspPlugin() {
  return {
    name: 'cortex-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`);
    }
  };
}

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), cspPlugin()],
  base: './',
  server: {
    port: 5173,
    strictPort: true,
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
});
