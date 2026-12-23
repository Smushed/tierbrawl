import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: __dirname,
  plugins: [react()],
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, '../shared'),
    },
  },
  server: {
    host: 'localhost',
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8080',
      '/robots.txt': 'http://127.0.0.1:8080',
      '/sitemap.xml': 'http://127.0.0.1:8080',
    },
  },
  build: {
    outDir: path.resolve(__dirname, '../dist/frontend'),
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (
            id.includes('/react/') ||
            id.includes('/react-dom/') ||
            id.includes('/scheduler/') ||
            id.includes('/react-router') ||
            id.includes('/@remix-run/')
          ) {
            return 'react';
          }
          if (id.includes('/firebase/') || id.includes('/@firebase/')) {
            return 'firebase';
          }
          if (id.includes('/lucide-react/')) {
            return 'icons';
          }
          if (id.includes('/@dnd-kit/')) {
            return 'dnd';
          }
          if (id.includes('/qrcode/')) {
            return 'qr';
          }
          return undefined;
        },
      },
    },
  },
});
