import { defineVoice, sample } from '@amigo/trommel';

export const snare = defineVoice({
  source: sample({ file: '../../samples/drums/snare.wav' }),
  polyphony: { poly: 4, stealing: 'oldest' },
});
