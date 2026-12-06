// Compile-time checks: this file is type-checked by `tsc --noEmit`.
import { describe, expectTypeOf, it } from 'vitest';
import { defineVoice, sample, type Voice, type VoiceTriggerParams } from '../src/index.js';

describe('type-safe triggers', () => {
  it('accepts declared external params only', () => {
    const kick = defineVoice({
      source: sample({ file: 'kick.wav' }),
      externalParams: ['pitch', 'punch'],
    });
    expectTypeOf(kick).toEqualTypeOf<Voice<'pitch' | 'punch'>>();

    const ok = () => kick.trigger({ pitch: 1.5, punch: 0.8 });
    // @ts-expect-error -- 'brightness' is not declared in externalParams
    const bad = () => kick.trigger({ pitch: 1.5, brightness: 1 });
    void ok;
    void bad;
  });

  it('voices without external params accept standard params', () => {
    const snare = defineVoice({ source: sample({ file: 'snare.wav' }) });
    expectTypeOf<Parameters<typeof snare.trigger>[0]>().toEqualTypeOf<VoiceTriggerParams<never> | undefined>();
    const ok = () => snare.trigger({ velocity: 0.5, pan: -1, pitch: 2 });
    // @ts-expect-error -- custom params must be declared
    const bad = () => snare.trigger({ punch: 1 });
    void ok;
    void bad;
  });
});
