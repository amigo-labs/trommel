import type { AudioEngine } from '../types/engine.js';
import { AudioEngineError, VoiceDefinitionError } from '../types/errors.js';
import type {
  FilterConfig,
  FxConfig,
  InstanceId,
  ModulationSlot,
  ParamBindings,
  ParamValue,
  PolyphonyConfig,
  Voice,
  VoiceDefinition,
  VoiceSource,
  VoiceTriggerNode,
  VoiceTriggerParams,
} from '../types/voice.js';
import { checkOneOf, checkRange } from './validate.js';

export interface VoiceInput<TParams extends string> {
  source: VoiceSource;
  modulation?: ModulationSlot[];
  filter?: FilterConfig;
  fx?: FxConfig[];
  externalParams?: readonly TParams[];
  paramBindings?: ParamBindings<TParams>;
  /** Default `'mono'`. */
  polyphony?: PolyphonyConfig;
}

/** Remembered instance ids per voice object (oldest dropped beyond this). */
const MAX_TRACKED_INSTANCES = 256;

const STANDARD_PARAMS = new Set(['pitch', 'velocity', 'pan']);

interface Binding {
  engine: AudioEngine;
  id: string;
}

class VoiceImpl<TParams extends string> implements Voice<TParams> {
  readonly __voiceDefinition: VoiceDefinition<TParams>;
  #binding: Binding | undefined;
  readonly #instances = new Set<InstanceId>();

  constructor(definition: VoiceDefinition<TParams>) {
    this.__voiceDefinition = definition;
  }

  get __voiceId(): string {
    return this.#binding?.id ?? '';
  }

  bind(engine: AudioEngine, id: string): void {
    this.#binding = { engine, id };
    this.#instances.clear();
  }

  trigger(params?: VoiceTriggerParams<TParams>): VoiceTriggerNode<TParams> {
    const binding = this.#binding;
    if (!binding) {
      throw new AudioEngineError('voice is not loaded into an engine; call engine.loadVoice() first');
    }
    const { engine, id } = binding;
    const instanceId = engine.trigger(id, params);
    this.#instances.add(instanceId);
    if (this.#instances.size > MAX_TRACKED_INSTANCES) {
      const oldest = this.#instances.values().next().value;
      if (oldest !== undefined) this.#instances.delete(oldest);
    }
    return {
      voiceId: id,
      instanceId,
      release: () => {
        this.#instances.delete(instanceId);
        engine.release(instanceId);
      },
      stop: () => {
        this.#instances.delete(instanceId);
        engine.stop(instanceId);
      },
      setParam: (name, value: ParamValue) => engine.setInstanceParam(instanceId, name, value),
    };
  }

  release(): void {
    const binding = this.#binding;
    if (!binding) return;
    for (const instanceId of this.#instances) binding.engine.release(instanceId);
    this.#instances.clear();
  }
}

/** Whether `value` is a voice created by {@link defineVoice}. */
export function isVoice(value: unknown): value is Voice {
  return value instanceof VoiceImpl;
}

/** Binds a voice to the engine it was loaded into (used by engine bridges). */
export function bindVoice(voice: Voice, engine: AudioEngine, id: string): void {
  if (voice instanceof VoiceImpl) voice.bind(engine, id);
}

/** Returns the serializable definition of a voice or definition. */
export function voiceDefinitionOf<TParams extends string>(
  voice: Voice<TParams> | VoiceDefinition<TParams>,
): VoiceDefinition<TParams> {
  return isVoice(voice) ? (voice as Voice<TParams>).__voiceDefinition : (voice as VoiceDefinition<TParams>);
}

function validatePolyphony(p: PolyphonyConfig): PolyphonyConfig {
  if (p === 'mono') return p;
  if (typeof p !== 'object' || p === null || !Number.isInteger(p.poly)) {
    throw new VoiceDefinitionError('expected "mono" or { poly: n }', 'polyphony');
  }
  checkRange('polyphony.poly', p.poly, 1, 256);
  const stealing = checkOneOf('polyphony.stealing', p.stealing ?? 'oldest', ['oldest', 'quietest', 'similar']);
  return { poly: p.poly, stealing };
}

/**
 * Defines a voice: `[Sample] → [Modulation] → [Filter] → [FX-Chain]`.
 *
 * The declared `externalParams` become type-checked trigger parameters:
 * `kick.trigger({ punch: 1 })` compiles only when `'punch'` is declared.
 */
export function defineVoice<const TParams extends string = never>(input: VoiceInput<TParams>): Voice<TParams> {
  if (input.source?.kind !== 'sample') {
    throw new VoiceDefinitionError('expected a source created by sample()', 'source');
  }
  const definition: VoiceDefinition<TParams> = { source: input.source };
  if (input.modulation?.length) definition.modulation = [...input.modulation];
  if (input.filter) definition.filter = input.filter;
  if (input.fx?.length) definition.fx = [...input.fx];

  const externalParams = [...(input.externalParams ?? [])];
  const seen = new Set<string>();
  for (const name of externalParams) {
    if (typeof name !== 'string' || name.length === 0) {
      throw new VoiceDefinitionError('parameter names must be non-empty strings', 'externalParams');
    }
    if (seen.has(name)) throw new VoiceDefinitionError(`duplicate parameter "${name}"`, 'externalParams');
    seen.add(name);
  }
  if (externalParams.length) definition.externalParams = externalParams;

  if (input.paramBindings) {
    for (const [name, binding] of Object.entries(input.paramBindings) as [string, unknown][]) {
      if (!seen.has(name) && !STANDARD_PARAMS.has(name)) {
        throw new VoiceDefinitionError(`"${name}" is not declared in externalParams`, `paramBindings.${name}`);
      }
      const b = binding as { type?: string; values?: string[]; bindings?: { when?: string }[] };
      if (b.type === 'enum') {
        for (const entry of b.bindings ?? []) {
          if (entry.when === undefined || !b.values?.includes(entry.when)) {
            throw new VoiceDefinitionError(`"${String(entry.when)}" is not one of values`, `paramBindings.${name}`);
          }
        }
      } else if (b.type !== 'continuous') {
        throw new VoiceDefinitionError('type must be "enum" or "continuous"', `paramBindings.${name}`);
      }
    }
    definition.paramBindings = input.paramBindings;
  }

  definition.polyphony = validatePolyphony(input.polyphony ?? 'mono');
  return new VoiceImpl(definition);
}
