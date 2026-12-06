import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [svelte()],
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@amigo/trommel', '@swc/wasm-web'] },
  build: { target: 'es2022' },
  test: { include: ['src/**/*.test.ts'] },
});
