import { stack, s } from '@strudel/core';
import { definePattern, reverb, limiter } from '@amigo/trommel';

export default definePattern({
  pattern: stack(
    s('bd*4').gain(0.9),
    s('~ sd ~ sd'),
    s('~ ~ ~ [sd sd]?').gain(0.4),
  ),
  tempo: 128,
  swing: 0.2,
  mixer: {
    tracks: {
      kick: { gain: 1 },
      snare: { gain: 0.8, sends: { room: 0.25 } },
    },
    busses: { room: { fx: [reverb({ type: 'hall', mix: 1 })] } },
    master: { gain: 0.9, fx: [limiter()] },
  },
});
