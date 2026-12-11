import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// La CSP estricta se aplica desde src-tauri/tauri.conf.json (donde Tauri v2 añade
// automáticamente los hashes de su puente IPC interno sin necesidad de 'unsafe-inline').
export default defineConfig({
  plugins: [react()],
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
