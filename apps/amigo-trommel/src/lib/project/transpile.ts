/** TypeScript → JavaScript via SWC (wasm build in the browser). */

export type Transpile = (source: string, filename: string) => Promise<string>;

export const SWC_OPTIONS = {
  jsc: { parser: { syntax: 'typescript' as const }, target: 'es2022' as const },
  module: { type: 'es6' as const },
  sourceMaps: false,
  isModule: true,
};

let swcReady: Promise<typeof import('@swc/wasm-web')> | undefined;

/** Browser transpiler backed by `@swc/wasm-web` (loaded lazily). */
export const swcWasmTranspile: Transpile = async (source, filename) => {
  swcReady ??= import('@swc/wasm-web').then(async (swc) => {
    await swc.default();
    return swc;
  });
  const swc = await swcReady;
  return swc.transformSync(source, { ...SWC_OPTIONS, filename }).code;
};
