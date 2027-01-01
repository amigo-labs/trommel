import { isVoice, type Voice, type VoiceDefinition } from '@amigo/trommel';
import { type ProjectFs, walkFiles } from './fs.js';
import type { ModuleLoader } from './modules.js';
import { basename, dirname, extension, join, relative } from './paths.js';

export const VOICES_DIR = 'voices';
export const SAMPLES_DIR = 'samples';
export const AUDIO_EXTENSIONS = ['wav', 'flac', 'aif', 'aiff', 'ogg', 'mp3'];

export interface VoiceEntry {
  /** Voice id = export name. */
  id: string;
  /** Voice file (project-relative). */
  file: string;
  voice: Voice;
  /** Definition with `source.file` rewritten to the project-relative path. */
  definition: VoiceDefinition;
  /** Project-relative sample path (= engine sample key). */
  samplePath: string;
  /** Folder below `voices/` used for grouping (`drums`). */
  group: string;
}

export interface VoiceProblem {
  file: string;
  message: string;
}

export interface VoiceScan {
  voices: VoiceEntry[];
  problems: VoiceProblem[];
}

/** Evaluates all voice files and collects exported voices. */
export async function scanVoices(fs: ProjectFs, loader: ModuleLoader): Promise<VoiceScan> {
  const voices: VoiceEntry[] = [];
  const problems: VoiceProblem[] = [];
  const seen = new Map<string, string>();
  const files = (await walkFiles(fs, VOICES_DIR)).filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'));
  for (const file of files) {
    let ns: Record<string, unknown>;
    try {
      ns = await loader.import(file);
    } catch (err) {
      problems.push({ file, message: err instanceof Error ? err.message : String(err) });
      continue;
    }
    // index.ts files usually re-export voices defined elsewhere.
    if (basename(file) === 'index.ts') continue;
    for (const [id, value] of Object.entries(ns)) {
      if (!isVoice(value)) continue;
      const other = seen.get(id);
      if (other) {
        problems.push({ file, message: `voice "${id}" is already defined in ${other}` });
        continue;
      }
      seen.set(id, file);
      const def = value.__voiceDefinition;
      const samplePath = join(dirname(file), def.source.file);
      voices.push({
        id,
        file,
        voice: value,
        definition: { ...def, source: { ...def.source, file: samplePath } },
        samplePath,
        group: dirname(file).slice(VOICES_DIR.length + 1),
      });
    }
  }
  return { voices, problems };
}

/** Turns a file name into a valid, camelCase TS identifier. */
export function voiceIdentifier(fileName: string): string {
  const stem = fileName.replace(/\.[^.]+$/, '');
  const words = stem.split(/[^A-Za-z0-9]+/).filter(Boolean);
  let id = words
    .map((w, i) => (i === 0 ? w.charAt(0).toLowerCase() + w.slice(1) : w.charAt(0).toUpperCase() + w.slice(1)))
    .join('');
  if (!id) id = 'voice';
  if (/^\d/.test(id)) id = `v${id}`;
  return id;
}

/** Source code of a new voice file playing `samplePath`. */
export function voiceFileSource(id: string, voiceFile: string, samplePath: string): string {
  const file = relative(dirname(voiceFile), samplePath);
  return `import { defineVoice, sample } from '@amigo/trommel';

export const ${id} = defineVoice({
  source: sample({ file: ${JSON.stringify(file)} }),
});
`;
}

export interface ImportedSample {
  voiceId: string;
  voiceFile: string;
  samplePath: string;
}

/**
 * Imports an audio file: copies it to `samples/<group>/` and creates
 * `voices/<group>/<id>.ts` with a default voice definition.
 */
export async function importSample(
  fs: ProjectFs,
  fileName: string,
  bytes: Uint8Array,
  group = '',
  existingIds: Iterable<string> = [],
): Promise<ImportedSample> {
  if (!AUDIO_EXTENSIONS.includes(extension(fileName))) {
    throw new Error(`unsupported audio format: ${fileName}`);
  }
  const taken = new Set(existingIds);
  const base = voiceIdentifier(fileName);
  let voiceId = base;
  for (let n = 2; taken.has(voiceId) || (await fs.exists(join(VOICES_DIR, group, `${voiceId}.ts`))); n++) {
    voiceId = `${base}${n}`;
  }
  let samplePath = join(SAMPLES_DIR, group, basename(fileName));
  // The voice name may be free while its sample file belongs to another voice.
  for (let n = 1; await fs.exists(samplePath); n++) {
    samplePath = join(SAMPLES_DIR, group, `${voiceId}${n > 1 ? `-${n}` : ''}.${extension(fileName)}`);
  }
  const voiceFile = join(VOICES_DIR, group, `${voiceId}.ts`);
  await fs.writeBytes(samplePath, bytes);
  await fs.writeText(voiceFile, voiceFileSource(voiceId, voiceFile, samplePath));
  return { voiceId, voiceFile, samplePath };
}
