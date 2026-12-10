import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In dev (npm run dev, port 5173) API calls go to the Express server on 8080.
const backend = process.env.NW_BACKEND || 'http://localhost:8080';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': backend, '/decide': backend, '/health': backend },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
