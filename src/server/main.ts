/**
 * Entry point. `pnpm dev` runs this with tsx and loads the server through Vite
 * (so import.meta.glob registries resolve from source). `pnpm start` runs the
 * Vite SSR build in dist/server, where the same globs were resolved at build time.
 */
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const dev = process.argv.includes('--dev');

if (dev) {
  const { createServer } = await import('vite');
  const vite = await createServer({ root, server: { middlewareMode: true }, appType: 'spa' });
  const { boot } = (await vite.ssrLoadModule('/src/server/boot.ts')) as typeof import('./boot');
  await boot({ root, vite });
} else {
  const { boot } = await import('./boot');
  await boot({ root });
}
