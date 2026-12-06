// Bundles src/core.ts plus Strudel into one self-contained ES module for
// QuickJS (embedded by amigo-trommel-build). Output is committed so the
// Rust build does not need Node; CI checks it is up to date.
import { build } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
await build({
  configFile: false,
  logLevel: 'warn',
  build: {
    lib: { entry: path.resolve(here, '../src/core.ts'), formats: ['es'], fileName: () => 'trommel-core.js' },
    outDir: path.resolve(here, '../../../crates/amigo-trommel-js/js'),
    emptyOutDir: false,
    minify: false,
    target: 'es2022',
    rollupOptions: { external: [] },
  },
});
