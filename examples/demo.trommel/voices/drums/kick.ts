import { defineVoice, sample } from '@amigo/trommel';

export const kick = defineVoice({
  source: sample({ file: '../../samples/drums/kick-808.wav', rootNote: 'C2' }),
  externalParams: ['punch'],
});
