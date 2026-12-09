import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development the API server runs on :3000; Vite proxies /api to it.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/api': 'http://localhost:3000' } },
  build: { outDir: 'dist', sourcemap: false },
});
