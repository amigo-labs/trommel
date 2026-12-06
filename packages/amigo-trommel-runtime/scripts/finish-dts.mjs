// tsc drops the triple-slash reference to the Strudel typings when emitting
// declarations; copy them and reference them from dist/index.d.ts so that
// projects importing @amigo/trommel get types for '@strudel/core'.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';

copyFileSync('src/pattern/strudel.d.ts', 'dist/pattern/strudel.d.ts');
const ref = '/// <reference path="./pattern/strudel.d.ts" />\n';
const index = readFileSync('dist/index.d.ts', 'utf8');
if (!index.startsWith(ref)) writeFileSync('dist/index.d.ts', ref + index);
