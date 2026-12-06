// Copies examples/demo.trommel into public/demo and writes a file index, so
// the web build can open the demo project read-only via fetch().
import { cpSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, '../../../examples/demo.trommel');
const dest = path.resolve(here, '../public/demo');
const skip = new Set(['node_modules', 'package.json', 'tsconfig.json']);

rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
const files = [];
function walk(dir, rel) {
  for (const name of readdirSync(dir)) {
    if (skip.has(name)) continue;
    const abs = path.join(dir, name);
    const r = rel ? `${rel}/${name}` : name;
    if (statSync(abs).isDirectory()) walk(abs, r);
    else {
      cpSync(abs, path.join(dest, r), { recursive: true });
      files.push(r);
    }
  }
}
walk(src, '');
writeFileSync(path.join(dest, 'index.json'), JSON.stringify({ name: 'demo.trommel', files: files.sort() }, null, 2));
console.log(`demo project: ${files.length} files`);
