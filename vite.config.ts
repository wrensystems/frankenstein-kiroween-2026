import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// One config, two builds: `vite build` emits the client to dist/client and
// `vite build --ssr src/server/main.ts` emits the server to dist/server.
// Both resolve import.meta.glob registries at build time.
export default defineConfig(({ isSsrBuild }) => ({
  plugins: [react()],
  build: isSsrBuild
    ? { outDir: 'dist/server', target: 'node22', emptyOutDir: true, sourcemap: true }
    : { outDir: 'dist/client', emptyOutDir: true, sourcemap: true },
}));
