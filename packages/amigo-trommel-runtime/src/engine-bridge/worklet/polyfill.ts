// AudioWorkletGlobalScope lacks TextEncoder/TextDecoder in some browsers,
// but the wasm-bindgen glue needs them for string passing. Minimal UTF-8
// implementations, installed only when missing. Must be imported before the
// glue module.

class Utf8Encoder {
  readonly encoding = 'utf-8';
  encode(input = ''): Uint8Array {
    const out: number[] = [];
    for (const ch of input) {
      const cp = ch.codePointAt(0) ?? 0;
      if (cp < 0x80) out.push(cp);
      else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
      else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    }
    return new Uint8Array(out);
  }
  encodeInto(input: string, dest: Uint8Array): { read: number; written: number } {
    const bytes = this.encode(input);
    const written = Math.min(bytes.length, dest.length);
    dest.set(bytes.subarray(0, written));
    return { read: input.length, written };
  }
}

class Utf8Decoder {
  readonly encoding = 'utf-8';
  constructor(_label?: string, _options?: unknown) {}
  decode(input?: ArrayBufferView | ArrayBuffer): string {
    if (!input) return '';
    const bytes =
      input instanceof ArrayBuffer ? new Uint8Array(input) : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    let out = '';
    for (let i = 0; i < bytes.length; ) {
      const b = bytes[i++] ?? 0;
      let cp = b;
      if (b >= 0xf0) cp = ((b & 7) << 18) | (((bytes[i++] ?? 0) & 63) << 12) | (((bytes[i++] ?? 0) & 63) << 6) | ((bytes[i++] ?? 0) & 63);
      else if (b >= 0xe0) cp = ((b & 15) << 12) | (((bytes[i++] ?? 0) & 63) << 6) | ((bytes[i++] ?? 0) & 63);
      else if (b >= 0xc0) cp = ((b & 31) << 6) | ((bytes[i++] ?? 0) & 63);
      out += String.fromCodePoint(cp);
    }
    return out;
  }
}

const scope = globalThis as { TextEncoder?: unknown; TextDecoder?: unknown };
if (typeof scope.TextEncoder === 'undefined') scope.TextEncoder = Utf8Encoder;
if (typeof scope.TextDecoder === 'undefined') scope.TextDecoder = Utf8Decoder;

export { Utf8Decoder, Utf8Encoder };
