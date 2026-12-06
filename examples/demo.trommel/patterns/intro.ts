import { stack, s } from '@strudel/core';
import { definePattern, reverb } from '@amigo/trommel';

// Fully deterministic → pre-rendered by amigo-trommel-build.
export default definePattern({
  pattern: stack(s('bd ~ ~ bd ~ ~ bd ~'), s('~ sd').gain(0.7)),
  tempo: 100,
  mixer: {
    tracks: { snare: { sends: { room: 0.3 } } },
    busses: { room: { fx: [reverb({ type: 'plate', mix: 1 })] } },
  },
});
