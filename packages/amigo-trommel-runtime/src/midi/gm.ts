/** General MIDI percussion (channel 10) mapping. */

/** GM drum note → Trommel voice name (Strudel alias targets). */
export const GM_DRUMS: Readonly<Record<number, string>> = {
  35: 'kick',
  36: 'kick',
  37: 'rimshot',
  38: 'snare',
  39: 'clap',
  40: 'snare',
  41: 'lowtom',
  42: 'hihat',
  43: 'lowtom',
  44: 'hihat',
  45: 'midtom',
  46: 'openhat',
  47: 'midtom',
  48: 'hitom',
  49: 'crash',
  50: 'hitom',
  51: 'ride',
  56: 'cowbell',
  57: 'crash',
  59: 'ride',
};

/** Voice name → canonical GM note. */
export const GM_NOTE_FOR_VOICE: Readonly<Record<string, number>> = {
  kick: 36,
  rimshot: 37,
  snare: 38,
  clap: 39,
  lowtom: 41,
  hihat: 42,
  midtom: 45,
  openhat: 46,
  hitom: 48,
  crash: 49,
  ride: 51,
  cowbell: 56,
};

/** MIDI channel 10 (index 9) is percussion in GM. */
export const GM_DRUM_CHANNEL = 9;
