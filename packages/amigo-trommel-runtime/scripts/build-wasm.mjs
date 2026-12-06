// Builds amigo-audio-core for wasm32 and generates the wasm-bindgen glue in
// src/wasm/ (git-ignored). Requires `wasm-bindgen-cli` matching the
// wasm-bindgen version in Cargo.lock.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const outDir = path.resolve(here, '../src/wasm');
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit' });

run('cargo', [
  'build',
  '--release',
  '-p',
  'amigo-audio-core',
  '--target',
  'wasm32-unknown-unknown',
  '--features',
  'wasm',
]);
run('wasm-bindgen', [
  '--target',
  'web',
  '--out-dir',
  outDir,
  '--out-name',
  'amigo_audio_core',
  path.join(root, 'target/wasm32-unknown-unknown/release/amigo_audio_core.wasm'),
]);
