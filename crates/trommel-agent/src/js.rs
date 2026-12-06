//! Calls into the runtime's TypeScript codegen (QuickJS core bundle), so
//! agent edits are byte-identical to editor edits.

use std::path::Path;

use amigo_trommel_build::compile::js::{js_string, project_host};
use serde_json::Value;

use crate::AgentError;

/// Evaluates `body` in a module that imports `names` from the runtime and
/// must assign the result to `result`; returns it as JSON.
fn run(root: &Path, names: &str, body: &str) -> Result<Value, AgentError> {
    let mut host = project_host(root)?;
    let code = format!(
        "import {{ {names} }} from '@amigo/trommel';\nlet result;\n{body}\nexport const out = JSON.stringify(result ?? null);"
    );
    let out = host
        .eval(&code)
        .map_err(|e| AgentError::new(e.to_string()))?;
    serde_json::from_str(&out).map_err(|e| AgentError::new(e.to_string()))
}

fn string(v: Value) -> Result<String, AgentError> {
    v.as_str()
        .map(str::to_owned)
        .ok_or_else(|| AgentError::new("codegen returned no source"))
}

/// Source of a new voice file.
pub fn voice_file(root: &Path, id: &str, def: &Value) -> Result<String, AgentError> {
    string(run(
        root,
        "voiceFile",
        &format!("result = voiceFile({}, {def});", js_string(id)),
    )?)
}

/// `src` with voice `id`'s definition replaced.
pub fn update_voice_source(
    root: &Path,
    src: &str,
    id: &str,
    def: &Value,
) -> Result<String, AgentError> {
    string(run(
        root,
        "updateVoiceSource",
        &format!(
            "result = updateVoiceSource({}, {}, {def});",
            js_string(src),
            js_string(id)
        ),
    )?)
}

/// Source of a new pattern file.
pub fn new_pattern_source(
    root: &Path,
    tracks: &[String],
    tempo: f64,
) -> Result<String, AgentError> {
    let tracks = serde_json::to_string(tracks).expect("strings serialize");
    string(run(
        root,
        "newPatternSource",
        &format!("result = newPatternSource({tracks}, {tempo});"),
    )?)
}

/// Applies pattern edits (see `pattern.update`) to `src`.
pub fn edit_pattern(root: &Path, src: &str, edits: &Value) -> Result<String, AgentError> {
    string(run(
        root,
        "addTrack, moveTrack, removeTrack, replaceTrack, setPatternMixer, setPatternNumber",
        &format!(
            "let s = {};\nconst e = {edits};\n\
             for (const k of ['tempo', 'swing', 'humanize']) if (k in e) s = setPatternNumber(s, k, e[k] ?? undefined);\n\
             if ('mixer' in e) s = setPatternMixer(s, e.mixer ?? undefined);\n\
             for (const t of e.tracks ?? []) {{\n\
               if (t.op === 'set') s = replaceTrack(s, t.index, t.code);\n\
               else if (t.op === 'add') s = addTrack(s, t.code);\n\
               else if (t.op === 'remove') s = removeTrack(s, t.index);\n\
               else if (t.op === 'move') s = moveTrack(s, t.index, t.to);\n\
               else throw new Error('unknown track op ' + t.op);\n\
             }}\nresult = s;",
            js_string(src)
        ),
    )?)
}

/// Imports a Standard MIDI File as step tracks: `{ tempo, bars, tracks: [code], offGrid }`.
pub fn midi_import(root: &Path, bytes: &[u8], voices: &Value) -> Result<Value, AgentError> {
    let bytes = serde_json::to_string(bytes).expect("bytes serialize");
    run(
        root,
        "parseMidiFile, midiToStepTracks, stepTrackCode, suggestDrumVoice",
        &format!(
            "const file = parseMidiFile(new Uint8Array({bytes}));\n\
             const map = {voices};\n\
             const imp = midiToStepTracks(file, (n) => map[String(n.note)] ?? suggestDrumVoice(n.note));\n\
             result = {{ tempo: imp.tempo, bars: imp.bars, offGrid: imp.offGrid, tracks: imp.tracks.map((t) => ({{ voice: t.voice, code: stepTrackCode(t, imp.bars) }})) }};"
        ),
    )
}

/// Exports pattern file `file` as SMF bytes.
pub fn midi_export(
    root: &Path,
    file: &str,
    voices: &Value,
    cycles: u32,
) -> Result<Vec<u8>, AgentError> {
    let v = run(
        root,
        "patternDefinitionOf, patternToMidi, voicePool, writeMidiFile, initStrudel",
        &format!(
            "import m from {};\ninitStrudel();\n\
             const def = patternDefinitionOf(m);\n\
             if (!def) throw new Error('default export is not a pattern');\n\
             result = [...writeMidiFile(patternToMidi(def, voicePool({voices}), {{ cycles: {cycles} }}))];",
            js_string(file)
        ),
    )?;
    serde_json::from_value(v).map_err(|e| AgentError::new(e.to_string()))
}
