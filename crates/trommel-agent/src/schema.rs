//! Tool names, descriptions and input schemas.

use serde_json::{Value, json};

use crate::ToolDef;

fn obj(props: Value, required: &[&str]) -> Value {
    let mut p = props;
    p.as_object_mut().expect("props object").insert(
        "project".into(),
        json!({ "type": "string", "description": "Project directory, relative to the workspace (default `.`)." }),
    );
    json!({ "type": "object", "properties": p, "required": required, "additionalProperties": false })
}

fn render_opts() -> Value {
    json!({
        "out": { "type": "string", "description": "Optional workspace path for the rendered WAV (refused in read-only mode)." },
        "images": { "type": "array", "items": { "enum": ["waveform", "spectrogram"] }, "description": "Images to return with the measurements (PNG)." },
        "includeAudio": { "type": "boolean", "description": "Also return the WAV as MCP audio content. Off by default: most models cannot listen, and audio is large." }
    })
}

fn merge(mut a: Value, b: Value) -> Value {
    let m = a.as_object_mut().expect("object");
    for (k, v) in b.as_object().expect("object") {
        m.insert(k.clone(), v.clone());
    }
    a
}

fn def(
    name: &'static str,
    description: &'static str,
    writes: bool,
    input_schema: Value,
) -> ToolDef {
    ToolDef {
        name,
        description,
        input_schema,
        writes,
    }
}

/// All tools, in a stable order.
pub fn tools() -> Vec<ToolDef> {
    let none = json!({});
    vec![
        def(
            "project.info",
            "Overview of a Trommel project: name, voices (id, file, sample), patterns (tempo, cycles, strategy, event count), samples, errors and warnings. Start here.",
            false,
            obj(none.clone(), &[]),
        ),
        def(
            "project.validate",
            "Evaluates every voice and pattern file like `amigo-trommel-build validate` and returns errors (with file) and warnings.",
            false,
            obj(none.clone(), &[]),
        ),
        def(
            "project.build",
            "Builds the `.trommel` bundle for the Amigo Engine (static patterns pre-rendered, dynamic patterns as JS).",
            true,
            obj(
                json!({
                    "out": { "type": "string", "description": "Output directory, relative to the workspace (default `<project>/build`)." },
                    "sampleRate": { "type": "integer", "minimum": 8000, "maximum": 192000 }
                }),
                &[],
            ),
        ),
        def(
            "voice.list",
            "Lists voices: id, file, sample path, polyphony.",
            false,
            obj(none.clone(), &[]),
        ),
        def(
            "voice.get",
            "Returns a voice definition as JSON (sample path relative to the project) plus its TypeScript source.",
            false,
            obj(json!({ "id": { "type": "string" } }), &["id"]),
        ),
        def(
            "voice.create",
            "Creates `voices/<id>.ts` from a voice definition JSON (same shape as voice.get's `definition`: kind 'sample', source.file relative to the project, envelopes, filter, fx, externalParams …). Fails if the voice or file exists.",
            true,
            obj(
                json!({
                    "id": { "type": "string", "pattern": "^[A-Za-z_$][A-Za-z0-9_$]*$" },
                    "definition": { "type": "object" },
                    "file": { "type": "string", "description": "Project-relative file (default `voices/<id>.ts`)." }
                }),
                &["id", "definition"],
            ),
        ),
        def(
            "voice.update",
            "Changes a voice with a JSON merge patch (RFC 7386) on its definition (as returned by voice.get; arrays are replaced whole, null deletes). The TypeScript file is rewritten like the editor does; other code in the file is kept. Invalid results are not written.",
            true,
            obj(
                json!({
                    "id": { "type": "string" },
                    "patch": { "type": "object" }
                }),
                &["id", "patch"],
            ),
        ),
        def(
            "voice.delete",
            "Deletes a voice's file (only if the file defines no other voice).",
            true,
            obj(json!({ "id": { "type": "string" } }), &["id"]),
        ),
        def(
            "pattern.list",
            "Lists patterns: name, file, tempo, cycles, duration, strategy, event count, voices used.",
            false,
            obj(none.clone(), &[]),
        ),
        def(
            "pattern.get",
            "Returns a pattern's TypeScript/Strudel source, tempo, mixer and unknown sounds.",
            false,
            obj(json!({ "name": { "type": "string" } }), &["name"]),
        ),
        def(
            "pattern.create",
            "Creates `patterns/<name>.ts`, either from full `source` or from Strudel `tracks` (each one `stack` argument, e.g. `s(\"kick ~ kick ~\")`) and `tempo`. Validated before it is kept.",
            true,
            obj(
                json!({
                    "name": { "type": "string", "pattern": "^[A-Za-z0-9_-]+$" },
                    "source": { "type": "string" },
                    "tracks": { "type": "array", "items": { "type": "string" } },
                    "tempo": { "type": "number", "exclusiveMinimum": 0 }
                }),
                &["name"],
            ),
        ),
        def(
            "pattern.update",
            "Edits a pattern: replace the whole `source`, or set `tempo`/`swing`/`humanize`/`mixer` (null removes) and apply `tracks` ops on the stack arguments ({op:'set',index,code} | {op:'add',code} | {op:'remove',index} | {op:'move',index,to}). Validated before it is kept.",
            true,
            obj(
                json!({
                    "name": { "type": "string" },
                    "source": { "type": "string" },
                    "tempo": { "type": ["number", "null"] },
                    "swing": { "type": ["number", "null"] },
                    "humanize": { "type": ["number", "null"] },
                    "mixer": { "type": ["object", "null"] },
                    "tracks": { "type": "array", "items": { "type": "object" } }
                }),
                &["name"],
            ),
        ),
        def(
            "pattern.delete",
            "Deletes a pattern file.",
            true,
            obj(json!({ "name": { "type": "string" } }), &["name"]),
        ),
        def(
            "pattern.events",
            "Queries the events a pattern produces (what the engine will trigger): time and duration in seconds, voice, pitch, velocity, pan, plus per-voice counts. Use this to check rhythm and structure symbolically.",
            false,
            obj(
                json!({
                    "name": { "type": "string" },
                    "cycles": { "type": "integer", "minimum": 1, "maximum": 64, "description": "Cycles (bars) to query, default 1." }
                }),
                &["name"],
            ),
        ),
        def(
            "mixer.get",
            "Returns a pattern's mixer configuration (busses, track gains, sends, master FX) or null.",
            false,
            obj(json!({ "pattern": { "type": "string" } }), &["pattern"]),
        ),
        def(
            "mixer.update",
            "Replaces a pattern's mixer configuration (null removes it).",
            true,
            obj(
                json!({
                    "pattern": { "type": "string" },
                    "mixer": { "type": ["object", "null"] }
                }),
                &["pattern", "mixer"],
            ),
        ),
        def(
            "sample.list",
            "Lists audio files in the project with duration, channels and sample rate.",
            false,
            obj(none.clone(), &[]),
        ),
        def(
            "sample.import",
            "Copies an audio file from the workspace into the project's `samples/` folder (validated by decoding).",
            true,
            obj(
                json!({
                    "from": { "type": "string", "description": "Workspace-relative audio file." },
                    "to": { "type": "string", "description": "Project-relative target (default `samples/<file name>`)." }
                }),
                &["from"],
            ),
        ),
        def(
            "render.voice",
            "Renders one note of a voice offline (deterministic) and returns measurements: peak/RMS/crest in dB, spectral balance (low/lowMid/highMid/high shares, centroid), per-window levels, onsets. Optional WAV file and images.",
            false,
            obj(
                merge(
                    json!({
                        "voice": { "type": "string" },
                        "pitch": { "type": "number", "description": "Semitones relative to the voice's root note." },
                        "velocity": { "type": "number", "minimum": 0, "maximum": 1 },
                        "hold": { "type": "number", "minimum": 0, "description": "Seconds before release (default 0.5)." },
                        "tail": { "type": "number", "minimum": 0, "description": "Seconds rendered after release (default 1.5)." },
                        "params": { "type": "object", "description": "External parameter values." }
                    }),
                    render_opts(),
                ),
                &["voice"],
            ),
        ),
        def(
            "render.pattern",
            "Renders a pattern offline as a seamless loop (deterministic, like the build's pre-render) and returns measurements as render.voice does, plus event count. Optional WAV file and images.",
            false,
            obj(
                merge(
                    json!({
                        "name": { "type": "string" },
                        "cycles": { "type": "integer", "minimum": 1, "maximum": 64 }
                    }),
                    render_opts(),
                ),
                &["name"],
            ),
        ),
        def(
            "analyze.audio",
            "Analyses an audio file in the workspace: levels and spectral balance (always), plus any of onsets, beats (BPM), loops (loop point suggestions), silence.",
            false,
            obj(
                json!({
                    "path": { "type": "string" },
                    "include": { "type": "array", "items": { "enum": ["onsets", "beats", "loops", "silence"] } },
                    "windows": { "type": "integer", "minimum": 0, "maximum": 64, "description": "Per-window measurements (default 8)." }
                }),
                &["path"],
            ),
        ),
        def(
            "analyze.spectrogram",
            "Draws a log-frequency spectrogram (30 Hz … Nyquist, −100 … 0 dB, bright = loud) of an audio file as PNG.",
            false,
            obj(
                json!({
                    "path": { "type": "string" },
                    "from": { "type": "number", "minimum": 0 },
                    "to": { "type": "number", "minimum": 0 },
                    "width": { "type": "integer" },
                    "height": { "type": "integer" }
                }),
                &["path"],
            ),
        ),
        def(
            "analyze.waveform",
            "Draws an audio file's waveform as PNG, optionally with onset markers (yellow lines).",
            false,
            obj(
                json!({
                    "path": { "type": "string" },
                    "from": { "type": "number", "minimum": 0 },
                    "to": { "type": "number", "minimum": 0 },
                    "width": { "type": "integer" },
                    "height": { "type": "integer" },
                    "onsets": { "type": "boolean" }
                }),
                &["path"],
            ),
        ),
        def(
            "midi.import",
            "Imports a Standard MIDI File as a new pattern (step tracks, one per voice). Notes map to voices via `voices` ({\"36\": \"kick\"}) or General MIDI drum names.",
            true,
            obj(
                json!({
                    "path": { "type": "string", "description": "Workspace-relative .mid file." },
                    "name": { "type": "string", "pattern": "^[A-Za-z0-9_-]+$" },
                    "voices": { "type": "object", "additionalProperties": { "type": "string" } }
                }),
                &["path", "name"],
            ),
        ),
        def(
            "midi.export",
            "Exports a pattern as a Standard MIDI File (drum voices on channel 10 with GM notes).",
            true,
            obj(
                json!({
                    "name": { "type": "string" },
                    "out": { "type": "string", "description": "Workspace-relative .mid path." },
                    "cycles": { "type": "integer", "minimum": 1, "maximum": 64 }
                }),
                &["name", "out"],
            ),
        ),
    ]
}
