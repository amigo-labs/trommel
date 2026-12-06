# amigo-trommel — guide for agents

amigo-trommel is a game-audio authoring tool. A project is a directory of
TypeScript files; those files are the source of truth. The tools read and
edit them exactly like the editor does.

## Project layout

```
my-game.trommel/
├── project.trommel        # marker: identifies the folder as a project
├── trommel.config.ts      # name, version, build options
├── voices/**/*.ts         # export const kick = defineVoice({...})
├── patterns/*.ts          # export default definePattern({...}) or stack(...)
└── samples/**/*.wav       # audio the voices play
```

## Voices

A voice plays one sample through a fixed chain:

1. Sample source (`source.file`, `rootNote`, loop points, start/end).
2. Modulation: envelopes and LFOs on targets such as `amp`, `pitch` and `filter.cutoff`.
3. Filter (`lowpass`/`highpass`/`bandpass`/`notch`).
4. FX slots: distortion, delay, reverb, chorus, bitcrusher, eq3.
5. Polyphony (`poly`/`mono`, stealing).

A voice has no static gain. Loudness comes from:

- the trigger's `velocity` and `pan`
- `amp` envelopes
- per pattern, the mixer's track `gain`

`externalParams` lists the parameters the game sets at runtime.

Use `voice.get` to see the exact JSON shape before changing a voice with `voice.update`. `voice.update` takes a JSON merge patch: arrays such as `fx` are replaced whole.

There is no synthesis from scratch: every voice is based on a sample.

## Patterns

Patterns are Strudel code: `stack(s("bd ~ sd ~"), s("hh*8").gain(0.5))`.

- One cycle is one bar.
- `s("…")` picks voices by id or by Strudel alias: `bd` → kick, `sd` → snare, `hh` → hihat.
- `note("c3 e3")` adds pitch.
- `definePattern({ pattern, tempo, swing, humanize, mixer })` adds options.

`pattern.update` can replace single stack arguments (`tracks` ops), so you do not need to rewrite the whole file.

## Hearing without ears

You cannot listen to audio, so work with these representations instead:

- `pattern.events` shows the rhythm symbolically: times, voices, pitch, velocity, and counts per voice.
- `render.voice` / `render.pattern` return measurements:
  - `peakDb` / `rmsDb`: loudness. Around −1 dBFS peak is the ceiling; `clippedSamples` should be 0.
  - `crestDb`: how punchy the sound is. Drums run 12–20 dB; sustained pads 3–8 dB.
  - `bands`: energy share in low (<250 Hz), lowMid, highMid and high (>6 kHz), plus `centroidHz` (brightness).
  - `windows`: the same measurements over time.
  - `onsets`: where hits start.
- `images: ["spectrogram", "waveform"]` adds pictures. Spectrogram: log frequency, bright = loud. Waveform: yellow lines mark onsets.
- `analyze.audio` measures any file. Use `include: ["beats"]` for BPM and `["loops"]` for loop points.

### Typical loop

1. `project.info`
2. Edit with `voice.update` or `pattern.update`.
3. `render.*` and compare the measurements to the goal.
4. Adjust and repeat.
5. `project.validate`, then `project.build`.

When the human asks how something sounds, describe what the numbers and images show, and say that a person should listen to confirm.
