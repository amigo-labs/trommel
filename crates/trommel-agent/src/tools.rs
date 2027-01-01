//! Tool implementations.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use amigo_audio_core::analysis::{
    analyze_beats, analyze_levels, analyze_onsets, analyze_silence, suggest_loop_points,
};
use amigo_audio_core::render::{RenderEvent, render_deterministic};
use amigo_audio_core::sample::{Interpolation, WavBitDepth, decode_file, encode_wav};
use amigo_audio_core::{AudioEngine, CHANNELS, MixerConfig, VoiceDefinition, VoiceParams};
use amigo_trommel_build::bundle::{BuildOptions, build};
use amigo_trommel_build::project::{PatternInfo, Project, StrategyOverride, VoiceInfo};
use amigo_trommel_build::render::{DEFAULT_SAMPLE_RATE, render_pattern};
use serde_json::{Map, Value, json};

use crate::image::{spectrogram_image, waveform};
use crate::{AgentError, ToolOutput, Workspace, js};

type Args = Map<String, Value>;
type Res = Result<ToolOutput, AgentError>;

const AUDIO_EXT: &[&str] = &["wav", "flac", "ogg", "mp3", "aif", "aiff"];

// ------------------------------------------------------------ arguments

fn str_arg<'a>(args: &'a Args, key: &str) -> Result<&'a str, AgentError> {
    args.get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| AgentError::new(format!("missing string argument `{key}`")))
}

fn opt_str<'a>(args: &'a Args, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str)
}

fn opt_f64(args: &Args, key: &str) -> Option<f64> {
    args.get(key).and_then(Value::as_f64)
}

fn opt_u32(args: &Args, key: &str) -> Option<u32> {
    args.get(key)
        .and_then(Value::as_u64)
        .map(|v| u32::try_from(v).unwrap_or(u32::MAX))
}

fn opt_bool(args: &Args, key: &str) -> bool {
    args.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn ident(name: &str, what: &str) -> Result<(), AgentError> {
    let ok = !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '$');
    if ok {
        Ok(())
    } else {
        Err(AgentError::new(format!("invalid {what} `{name}`")))
    }
}

// --------------------------------------------------------------- project

fn project_root(ws: &Workspace, args: &Args) -> Result<PathBuf, AgentError> {
    let root = ws.resolve(opt_str(args, "project").unwrap_or("."))?;
    if !root.is_dir() {
        return Err(AgentError::new(format!(
            "project `{}` is not a directory",
            ws.relative(&root)
        )));
    }
    if !root.join(amigo_trommel_build::marker::FILE).is_file()
        && !root.join("trommel.config.ts").is_file()
        && !root.join("voices").is_dir()
        && !root.join("patterns").is_dir()
    {
        return Err(AgentError::new(format!(
            "`{}` is not a Trommel project (no project.trommel, trommel.config.ts, voices/ or patterns/)",
            ws.relative(&root)
        )));
    }
    Ok(root)
}

fn load(root: &Path, cycles: Option<u32>) -> Result<Project, AgentError> {
    Ok(Project::load(root, StrategyOverride::default(), cycles)?)
}

fn find_voice<'a>(p: &'a Project, id: &str) -> Result<&'a VoiceInfo, AgentError> {
    p.voices.iter().find(|v| v.id == id).ok_or_else(|| {
        AgentError::new(format!(
            "no voice `{id}`; voices: {}",
            p.voices
                .iter()
                .map(|v| v.id.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        ))
    })
}

fn find_pattern<'a>(p: &'a Project, name: &str) -> Result<&'a PatternInfo, AgentError> {
    p.patterns.iter().find(|x| x.name == name).ok_or_else(|| {
        let errs: Vec<&String> = p
            .errors
            .iter()
            .filter(|e| e.starts_with(&format!("patterns/{name}.ts")))
            .collect();
        if errs.is_empty() {
            AgentError::new(format!(
                "no pattern `{name}`; patterns: {}",
                p.patterns
                    .iter()
                    .map(|x| x.name.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            ))
        } else {
            AgentError::new(format!("pattern `{name}` does not evaluate: {}", errs[0]))
        }
    })
}

fn strategy(p: &PatternInfo) -> String {
    format!("{:?}", p.strategy).to_lowercase()
}

/// Writes `src` to project file `file`, re-evaluates the project and
/// restores the previous state if that file now has errors.
fn write_validated(
    ws: &Workspace,
    root: &Path,
    file: &str,
    src: &str,
) -> Result<Project, AgentError> {
    let path = root.join(file);
    let rel = ws.relative(&path);
    let path = ws.resolve_write(&rel)?;
    // Bytes, not text: a file that is not UTF-8 must come back as well.
    let before = match fs::read(&path) {
        Ok(b) => Some(b),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    fs::write(&path, src)?;
    let restore = || match &before {
        Some(b) => fs::write(&path, b),
        None => fs::remove_file(&path),
    };
    let project = match load(root, None) {
        Ok(p) => p,
        Err(e) => {
            restore()?;
            return Err(e);
        }
    };
    let errs: Vec<&String> = project
        .errors
        .iter()
        .filter(|e| e.starts_with(file))
        .collect();
    if !errs.is_empty() {
        let msg = errs
            .iter()
            .map(|e| e.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        restore()?;
        return Err(AgentError::new(format!(
            "not written, the file would not evaluate:\n{msg}"
        )));
    }
    Ok(project)
}

fn changed(ws: &Workspace, root: &Path, file: &str, json: Value) -> ToolOutput {
    ToolOutput {
        json,
        changed_files: vec![ws.relative(&root.join(file))],
        ..ToolOutput::default()
    }
}

// ----------------------------------------------------------- path maths

fn dir_of(file: &str) -> &str {
    file.rsplit_once('/').map_or("", |(d, _)| d)
}

/// `target` (project-relative) as seen from directory `dir`.
fn relative_to(dir: &str, target: &str) -> String {
    let d: Vec<&str> = dir.split('/').filter(|s| !s.is_empty()).collect();
    let t: Vec<&str> = target.split('/').filter(|s| !s.is_empty()).collect();
    let common = d.iter().zip(&t).take_while(|(a, b)| a == b).count();
    let mut parts: Vec<&str> = vec![".."; d.len() - common];
    parts.extend(&t[common..]);
    let s = parts.join("/");
    if s.starts_with("..") {
        s
    } else {
        format!("./{s}")
    }
}

/// Voice JSON with `source.file` relative to the project.
fn voice_json(v: &VoiceInfo) -> Value {
    let mut j = v.json.clone();
    j["source"]["file"] = Value::String(v.sample_path.clone());
    j
}

/// Checks a project-view definition and converts it to the file's view.
fn to_file_view(root: &Path, file: &str, def: &Value) -> Result<Value, AgentError> {
    let sample = def["source"]["file"].as_str().ok_or_else(|| {
        AgentError::new("definition.source.file (project-relative sample path) is required")
    })?;
    let sample = amigo_trommel_js::normalize(sample);
    // Unknown keys would be dropped silently by the parser: refuse them.
    const KNOWN: &[&str] = &[
        "kind",
        "source",
        "modulation",
        "filter",
        "fx",
        "externalParams",
        "paramBindings",
        "polyphony",
    ];
    if let Some(obj) = def.as_object() {
        let unknown: Vec<&str> = obj
            .keys()
            .map(String::as_str)
            .filter(|k| !KNOWN.contains(k))
            .collect();
        if !unknown.is_empty() {
            return Err(AgentError::new(format!(
                "unknown voice field(s): {}; a voice has {}. Levels are set per pattern in the mixer (mixer.update tracks.<voice>.gain) or per trigger (velocity).",
                unknown.join(", "),
                KNOWN[1..].join(", ")
            )));
        }
    }
    VoiceDefinition::from_json(&def.to_string())
        .map_err(|e| AgentError::new(format!("invalid voice definition: {e}")))?;
    if !root.join(&sample).is_file() {
        return Err(AgentError::new(format!(
            "sample `{sample}` does not exist in the project"
        )));
    }
    let mut out = def.clone();
    out["source"]["file"] = Value::String(relative_to(dir_of(file), &sample));
    Ok(out)
}

/// RFC 7386 JSON merge patch.
fn merge_patch(target: &mut Value, patch: &Value) {
    if let Value::Object(p) = patch {
        if !target.is_object() {
            *target = json!({});
        }
        let t = target.as_object_mut().expect("object");
        for (k, v) in p {
            if v.is_null() {
                t.remove(k);
            } else {
                merge_patch(t.entry(k.clone()).or_insert(Value::Null), v);
            }
        }
    } else {
        *target = patch.clone();
    }
}

// -------------------------------------------------------------- dispatch

pub fn dispatch(ws: &Workspace, name: &str, a: &Args) -> Res {
    match name {
        "project.info" => project_info(ws, a),
        "project.validate" => project_validate(ws, a),
        "project.build" => project_build(ws, a),
        "voice.list" => voice_list(ws, a),
        "voice.get" => voice_get(ws, a),
        "voice.create" => voice_create(ws, a),
        "voice.update" => voice_update(ws, a),
        "voice.delete" => voice_delete(ws, a),
        "pattern.list" => pattern_list(ws, a),
        "pattern.get" => pattern_get(ws, a),
        "pattern.create" => pattern_create(ws, a),
        "pattern.update" => pattern_update(ws, a),
        "pattern.delete" => pattern_delete(ws, a),
        "pattern.events" => pattern_events(ws, a),
        "mixer.get" => mixer_get(ws, a),
        "mixer.update" => mixer_update(ws, a),
        "sample.list" => sample_list(ws, a),
        "sample.import" => sample_import(ws, a),
        "render.voice" => render_voice(ws, a),
        "render.pattern" => render_pattern_tool(ws, a),
        "analyze.audio" => analyze_audio(ws, a),
        "analyze.spectrogram" | "analyze.waveform" => analyze_image(ws, name, a),
        "midi.import" => midi_import(ws, a),
        "midi.export" => midi_export(ws, a),
        _ => Err(AgentError::new(format!("unknown tool `{name}`"))),
    }
}

// --------------------------------------------------------------- project

fn pattern_summary(p: &PatternInfo) -> Value {
    json!({
        "name": p.name, "file": p.file, "tempo": p.tempo, "cycles": p.cycles,
        "duration": p.duration, "strategy": strategy(p), "strategyReason": p.strategy_reason,
        "events": p.events.len(), "voices": p.referenced_voices(),
    })
}

fn project_info(ws: &Workspace, a: &Args) -> Res {
    let root = project_root(ws, a)?;
    let p = load(&root, None)?;
    let samples = audio_files(&root);
    Ok(ToolOutput::json(json!({
        "project": ws.relative(&root),
        "name": p.name, "version": p.version,
        "voices": p.voices.iter().map(|v| json!({ "id": v.id, "file": v.file, "sample": v.sample_path })).collect::<Vec<_>>(),
        "patterns": p.patterns.iter().map(pattern_summary).collect::<Vec<_>>(),
        "samples": samples,
        "errors": p.errors, "warnings": p.warnings,
    })))
}

fn project_validate(ws: &Workspace, a: &Args) -> Res {
    let p = load(&project_root(ws, a)?, None)?;
    Ok(ToolOutput::json(json!({
        "ok": p.errors.is_empty(), "errors": p.errors, "warnings": p.warnings,
        "voices": p.voices.len(), "patterns": p.patterns.len(),
    })))
}

fn project_build(ws: &Workspace, a: &Args) -> Res {
    let root = project_root(ws, a)?;
    let out = match opt_str(a, "out") {
        Some(o) => ws.resolve(o)?,
        None => root.join("dist"),
    };
    let p = load(&root, None)?;
    if !p.errors.is_empty() {
        return Err(AgentError::new(format!(
            "project has errors:\n{}",
            p.errors.join("\n")
        )));
    }
    let report = build(
        &p,
        &BuildOptions {
            output: out,
            sample_rate: opt_u32(a, "sampleRate").unwrap_or(DEFAULT_SAMPLE_RATE),
            verbose: false,
        },
    )?;
    Ok(ToolOutput {
        json: json!({
            "bundle": ws.relative(&report.bundle), "files": report.files, "bytes": report.bytes,
            "staticPatterns": report.static_patterns, "dynamicPatterns": report.dynamic_patterns,
            "warnings": p.warnings,
        }),
        changed_files: vec![ws.relative(&report.bundle)],
        ..ToolOutput::default()
    })
}

// ----------------------------------------------------------------- voices

fn voice_list(ws: &Workspace, a: &Args) -> Res {
    let p = load(&project_root(ws, a)?, None)?;
    Ok(ToolOutput::json(json!({
        "voices": p.voices.iter().map(|v| json!({
            "id": v.id, "file": v.file, "sample": v.sample_path,
            "polyphony": v.json.get("polyphony"),
        })).collect::<Vec<_>>(),
    })))
}

fn voice_get(ws: &Workspace, a: &Args) -> Res {
    let root = project_root(ws, a)?;
    let p = load(&root, None)?;
    let v = find_voice(&p, str_arg(a, "id")?)?;
    Ok(ToolOutput::json(json!({
        "id": v.id, "file": v.file, "definition": voice_json(v),
        "source": fs::read_to_string(root.join(&v.file))?,
    })))
}

fn voice_create(ws: &Workspace, a: &Args) -> Res {
    let root = project_root(ws, a)?;
    let id = str_arg(a, "id")?;
    ident(id, "voice id")?;
    let file = opt_str(a, "file")
        .map(amigo_trommel_js::normalize)
        .unwrap_or_else(|| format!("voices/{id}.ts"));
    if !file.ends_with(".ts") {
        return Err(AgentError::new("voice file must end in .ts"));
    }
    // The project only reads voices from there (`index.ts` re-exports them).
    if !file.starts_with("voices/") || file.ends_with("/index.ts") || file.ends_with(".d.ts") {
        return Err(AgentError::new(format!(
            "voice file must be below voices/ and not an index.ts: {file}"
        )));
    }
    let p = load(&root, None)?;
    if let Some(v) = p.voices.iter().find(|v| v.id == id) {
        return Err(AgentError::new(format!(
            "voice `{id}` already exists in {}",
            v.file
        )));
    }
    if root.join(&file).exists() {
        return Err(AgentError::new(format!("{file} already exists")));
    }
    let def = a.get("definition").cloned().unwrap_or(Value::Null);
    let file_def = to_file_view(&root, &file, &def)?;
    let src = js::voice_file(&root, id, &file_def)?;
    let p = write_validated(ws, &root, &file, &src)?;
    let v = find_voice(&p, id)?;
    Ok(changed(
        ws,
        &root,
        &file,
        json!({ "id": id, "file": file, "definition": voice_json(v) }),
    ))
}

fn voice_update(ws: &Workspace, a: &Args) -> Res {
    let root = project_root(ws, a)?;
    let id = str_arg(a, "id")?;
    let p = load(&root, None)?;
    let v = find_voice(&p, id)?;
    let mut def = voice_json(v);
    merge_patch(&mut def, a.get("patch").unwrap_or(&Value::Null));
    let file_def = to_file_view(&root, &v.file, &def)?;
    let src = fs::read_to_string(root.join(&v.file))?;
    let new_src = js::update_voice_source(&root, &src, id, &file_def)?;
    let file = v.file.clone();
    let p = write_validated(ws, &root, &file, &new_src)?;
    let v = find_voice(&p, id)?;
    Ok(changed(
        ws,
        &root,
        &file,
        json!({ "id": id, "file": file, "definition": voice_json(v) }),
    ))
}

fn voice_delete(ws: &Workspace, a: &Args) -> Res {
    let root = project_root(ws, a)?;
    let id = str_arg(a, "id")?;
    let p = load(&root, None)?;
    let v = find_voice(&p, id)?;
    let others: Vec<&str> = p
        .voices
        .iter()
        .filter(|o| o.file == v.file && o.id != id)
        .map(|o| o.id.as_str())
        .collect();
    if !others.is_empty() {
        return Err(AgentError::new(format!(
            "{} also defines {}; edit the file instead",
            v.file,
            others.join(", ")
        )));
    }
    let path = ws.resolve_write(&ws.relative(&root.join(&v.file)))?;
    fs::remove_file(path)?;
    let used: Vec<&str> = p
        .patterns
        .iter()
        .filter(|x| x.referenced_voices().iter().any(|r| r == id))
        .map(|x| x.name.as_str())
        .collect();
    Ok(changed(
        ws,
        &root,
        &v.file,
        json!({ "deleted": v.file, "usedByPatterns": used }),
    ))
}

// --------------------------------------------------------------- patterns

fn pattern_list(ws: &Workspace, a: &Args) -> Res {
    let p = load(&project_root(ws, a)?, None)?;
    Ok(ToolOutput::json(json!({
        "patterns": p.patterns.iter().map(pattern_summary).collect::<Vec<_>>(),
        "errors": p.errors.iter().filter(|e| e.starts_with("patterns/")).collect::<Vec<_>>(),
    })))
}

fn pattern_get(ws: &Workspace, a: &Args) -> Res {
    let root = project_root(ws, a)?;
    let p = load(&root, None)?;
    let x = find_pattern(&p, str_arg(a, "name")?)?;
    Ok(ToolOutput::json(json!({
        "name": x.name, "file": x.file, "source": x.source, "tempo": x.tempo,
        "mixer": x.mixer, "unknownSounds": x.unknown_sounds,
        "strategy": strategy(x), "strategyReason": x.strategy_reason,
    })))
}

fn pattern_file(name: &str) -> Result<String, AgentError> {
    ident(name, "pattern name")?;
    Ok(format!("patterns/{name}.ts"))
}

fn pattern_create(ws: &Workspace, a: &Args) -> Res {
    let root = project_root(ws, a)?;
    let name = str_arg(a, "name")?;
    let file = pattern_file(name)?;
    if root.join(&file).exists() {
        return Err(AgentError::new(format!("{file} already exists")));
    }
    let src = match opt_str(a, "source") {
        Some(s) => s.to_owned(),
        None => {
            let tracks: Vec<String> = a
                .get("tracks")
                .and_then(|t| serde_json::from_value(t.clone()).ok())
                .ok_or_else(|| AgentError::new("give `source` or `tracks`"))?;
            js::new_pattern_source(&root, &tracks, opt_f64(a, "tempo").unwrap_or(120.0))?
        }
    };
    let p = write_validated(ws, &root, &file, &src)?;
    let x = find_pattern(&p, name)?;
    Ok(changed(
        ws,
        &root,
        &file,
        pattern_summary_with_warnings(&p, x),
    ))
}

fn pattern_summary_with_warnings(p: &Project, x: &PatternInfo) -> Value {
    let mut s = pattern_summary(x);
    s["unknownSounds"] = json!(x.unknown_sounds);
    s["warnings"] = json!(
        p.warnings
            .iter()
            .filter(|w| w.starts_with(&x.file))
            .collect::<Vec<_>>()
    );
    s
}

fn pattern_update(ws: &Workspace, a: &Args) -> Res {
    let root = project_root(ws, a)?;
    let name = str_arg(a, "name")?;
    let file = pattern_file(name)?;
    let path = root.join(&file);
    if !path.is_file() {
        return Err(AgentError::new(format!("no pattern `{name}` ({file})")));
    }
    let mut src = match opt_str(a, "source") {
        Some(s) => s.to_owned(),
        None => fs::read_to_string(&path)?,
    };
    let mut edits = Map::new();
    for k in ["tempo", "swing", "humanize", "mixer", "tracks"] {
        if let Some(v) = a.get(k) {
            edits.insert(k.into(), v.clone());
        }
    }
    if let Some(m) = edits.get("mixer").filter(|m| !m.is_null()) {
        serde_json::from_value::<MixerConfig>(m.clone())
            .map_err(|e| AgentError::new(format!("invalid mixer: {e}")))?;
    }
    if !edits.is_empty() {
        src = js::edit_pattern(&root, &src, &Value::Object(edits))?;
    }
    let p = write_validated(ws, &root, &file, &src)?;
    let x = find_pattern(&p, name)?;
    Ok(changed(
        ws,
        &root,
        &file,
        pattern_summary_with_warnings(&p, x),
    ))
}

fn pattern_delete(ws: &Workspace, a: &Args) -> Res {
    let root = project_root(ws, a)?;
    let file = pattern_file(str_arg(a, "name")?)?;
    let path = ws.resolve_write(&ws.relative(&root.join(&file)))?;
    if !path.is_file() {
        return Err(AgentError::new(format!("{file} does not exist")));
    }
    fs::remove_file(path)?;
    Ok(changed(ws, &root, &file, json!({ "deleted": file })))
}

/// Rounds every float in `v` to 3 decimals (measurements are not more
/// precise than that, and long floats waste model context).
fn compact(v: &mut Value) {
    match v {
        Value::Number(n) if n.is_f64() => {
            if let Some(f) = n.as_f64().map(|f| round(f, 3))
                && let Some(num) = serde_json::Number::from_f64(f)
            {
                *n = num;
            }
        }
        Value::Array(a) => a.iter_mut().for_each(compact),
        Value::Object(o) => o.values_mut().for_each(compact),
        _ => {}
    }
}

fn round(v: f64, digits: i32) -> f64 {
    let f = 10f64.powi(digits);
    (v * f).round() / f
}

fn pattern_events(ws: &Workspace, a: &Args) -> Res {
    let root = project_root(ws, a)?;
    let cycles = opt_u32(a, "cycles").unwrap_or(1).clamp(1, 64);
    let p = load(&root, Some(cycles))?;
    let x = find_pattern(&p, str_arg(a, "name")?)?;
    let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
    let events: Vec<Value> = x
        .events
        .iter()
        .map(|e| {
            *counts.entry(e.voice.as_str()).or_default() += 1;
            let mut ev = json!({
                "time": round(e.time, 4), "duration": round(e.duration, 4), "voice": e.voice,
                "cycle": round(e.time / x.duration * f64::from(cycles), 4),
            });
            if let Value::Object(params) = &e.params {
                for (k, v) in params {
                    ev[k] = v.clone();
                }
            }
            ev
        })
        .collect();
    Ok(ToolOutput::json(json!({
        "name": x.name, "tempo": x.tempo, "cycles": cycles,
        "cycleSeconds": round(x.duration / f64::from(cycles), 6), "duration": x.duration,
        "countsPerVoice": counts, "unknownSounds": x.unknown_sounds, "events": events,
    })))
}

fn mixer_get(ws: &Workspace, a: &Args) -> Res {
    let p = load(&project_root(ws, a)?, None)?;
    let x = find_pattern(&p, str_arg(a, "pattern")?)?;
    Ok(ToolOutput::json(
        json!({ "pattern": x.name, "mixer": x.mixer }),
    ))
}

fn mixer_update(ws: &Workspace, a: &Args) -> Res {
    let mut args = Map::new();
    args.insert("name".into(), json!(str_arg(a, "pattern")?));
    args.insert(
        "mixer".into(),
        a.get("mixer").cloned().unwrap_or(Value::Null),
    );
    if let Some(p) = a.get("project") {
        args.insert("project".into(), p.clone());
    }
    pattern_update(ws, &args)
}

// ---------------------------------------------------------------- samples

fn walk(dir: &Path, rel: &str, out: &mut Vec<String>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || ["node_modules", "dist", "build"].contains(&name.as_str()) {
            continue;
        }
        let r = if rel.is_empty() {
            name.clone()
        } else {
            format!("{rel}/{name}")
        };
        let ft = e.file_type();
        if ft.as_ref().is_ok_and(|t| t.is_dir()) {
            walk(&e.path(), &r, out);
        } else if ft.is_ok_and(|t| t.is_file()) {
            let ext = name
                .rsplit_once('.')
                .map(|(_, x)| x.to_lowercase())
                .unwrap_or_default();
            if AUDIO_EXT.contains(&ext.as_str()) {
                out.push(r);
            }
        }
    }
}

fn audio_files(root: &Path) -> Vec<String> {
    let mut out = Vec::new();
    walk(root, "", &mut out);
    out
}

fn sample_list(ws: &Workspace, a: &Args) -> Res {
    let root = project_root(ws, a)?;
    let list: Vec<Value> = audio_files(&root)
        .into_iter()
        .map(|f| match decode_file(root.join(&f)) {
            Ok(s) => json!({
                "path": f, "duration": round(s.duration_secs(), 4),
                "channels": s.channel_count(), "sampleRate": s.sample_rate(),
            }),
            Err(e) => json!({ "path": f, "error": e.to_string() }),
        })
        .collect();
    Ok(ToolOutput::json(json!({ "samples": list })))
}

fn sample_import(ws: &Workspace, a: &Args) -> Res {
    let root = project_root(ws, a)?;
    let from = ws.resolve(str_arg(a, "from")?)?;
    let sample = decode_file(&from)?;
    let file_name = from
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or_else(|| AgentError::new("`from` is not a file"))?;
    let to = opt_str(a, "to")
        .map(amigo_trommel_js::normalize)
        .unwrap_or_else(|| format!("samples/{file_name}"));
    let target = ws.resolve_write(&ws.relative(&root.join(&to)))?;
    if target.exists() {
        return Err(AgentError::new(format!("{to} already exists")));
    }
    fs::copy(&from, &target)?;
    Ok(changed(
        ws,
        &root,
        &to,
        json!({
            "path": to, "duration": round(sample.duration_secs(), 4),
            "channels": sample.channel_count(), "sampleRate": sample.sample_rate(),
        }),
    ))
}

// -------------------------------------------------------------- rendering

fn engine_with(root: &Path, voices: &[&VoiceInfo]) -> Result<AudioEngine, AgentError> {
    let mut engine = AudioEngine::new(DEFAULT_SAMPLE_RATE, 128);
    engine.set_interpolation(Interpolation::Sinc);
    for v in voices {
        if !engine.has_sample(&v.sample_path) {
            engine.load_sample(
                v.sample_path.clone(),
                decode_file(root.join(&v.sample_path))?,
            );
        }
        engine.load_voice(v.id.clone(), v.definition.clone())?;
    }
    Ok(engine)
}

fn mono(interleaved: &[f32]) -> Vec<f32> {
    interleaved
        .chunks(CHANNELS)
        .map(|f| f.iter().sum::<f32>() / f.len() as f32)
        .collect()
}

/// Measurements, optional WAV file / images / audio content.
fn report(ws: &Workspace, a: &Args, interleaved: &[f32], sample_rate: u32, mut json: Value) -> Res {
    let m = mono(interleaved);
    let levels = analyze_levels(&m, sample_rate, 8);
    let onsets = analyze_onsets(&m, sample_rate);
    json["levels"] = serde_json::to_value(&levels).expect("serialize");
    json["onsets"] = json!(
        onsets
            .onsets
            .iter()
            .map(|o| round(f64::from(o.time_seconds), 4))
            .collect::<Vec<_>>()
    );
    let mut out = ToolOutput::default();
    let wants_wav = opt_str(a, "out").is_some() || opt_bool(a, "includeAudio");
    if wants_wav {
        let wav = encode_wav(
            interleaved,
            CHANNELS as u16,
            sample_rate,
            WavBitDepth::Int24,
        )?;
        if let Some(path) = opt_str(a, "out") {
            let p = ws.resolve_write(path)?;
            fs::write(&p, &wav)?;
            json["out"] = json!(ws.relative(&p));
            out.changed_files.push(ws.relative(&p));
        }
        if opt_bool(a, "includeAudio") {
            out.audio_wav = Some(wav);
        }
    }
    let dur = m.len() as f64 / f64::from(sample_rate);
    let marks: Vec<f64> = onsets
        .onsets
        .iter()
        .map(|o| f64::from(o.time_seconds))
        .collect();
    for kind in a
        .get("images")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let img = match kind.as_str() {
            Some("waveform") => waveform(&m, sample_rate, 0.0, dur, 800, 200, &marks),
            Some("spectrogram") => spectrogram_image(&m, sample_rate, 0.0, dur, 800, 300),
            _ => {
                return Err(AgentError::new(
                    "images: use \"waveform\" or \"spectrogram\"",
                ));
            }
        };
        out.images.push(img.png()?);
    }
    compact(&mut json);
    out.json = json;
    Ok(out)
}

fn render_voice(ws: &Workspace, a: &Args) -> Res {
    let root = project_root(ws, a)?;
    let p = load(&root, None)?;
    let v = find_voice(&p, str_arg(a, "voice")?)?;
    let mut engine = engine_with(&root, &[v])?;
    let mut params: VoiceParams = match a.get("params") {
        Some(Value::Object(m)) => serde_json::from_value(Value::Object(m.clone()))
            .map_err(|e| AgentError::new(format!("invalid params: {e}")))?,
        _ => VoiceParams::default(),
    };
    if let Some(pitch) = opt_f64(a, "pitch") {
        params.pitch = pitch as f32;
    }
    if let Some(vel) = opt_f64(a, "velocity") {
        params.velocity = vel.clamp(0.0, 1.0) as f32;
    }
    let hold = opt_f64(a, "hold").unwrap_or(0.5).clamp(0.0, 30.0);
    let tail = opt_f64(a, "tail").unwrap_or(1.5).clamp(0.0, 30.0);
    let event = RenderEvent {
        time: 0.0,
        voice: v.id.clone(),
        params,
        duration: Some(hold),
    };
    let audio = render_deterministic(&mut engine, &[event], hold + tail)?;
    report(
        ws,
        a,
        &audio,
        DEFAULT_SAMPLE_RATE,
        json!({
            "voice": v.id, "hold": hold, "duration": hold + tail, "sampleRate": DEFAULT_SAMPLE_RATE,
        }),
    )
}

fn render_pattern_tool(ws: &Workspace, a: &Args) -> Res {
    let root = project_root(ws, a)?;
    let name = str_arg(a, "name")?;
    let p = load(&root, opt_u32(a, "cycles").map(|c| c.clamp(1, 64)))?;
    let x = find_pattern(&p, name)?;
    let audio = render_pattern(&p, x, DEFAULT_SAMPLE_RATE)?;
    report(
        ws,
        a,
        &audio,
        DEFAULT_SAMPLE_RATE,
        json!({
            "pattern": x.name, "tempo": x.tempo, "cycles": x.cycles, "duration": x.duration,
            "events": x.events.len(), "sampleRate": DEFAULT_SAMPLE_RATE,
            "note": "Rendered as a seamless loop: FX tails of the end wrap into the start.",
        }),
    )
}

// --------------------------------------------------------------- analysis

fn load_audio(ws: &Workspace, a: &Args) -> Result<(Vec<f32>, u32, String), AgentError> {
    let path = ws.resolve(str_arg(a, "path")?)?;
    let s = decode_file(&path)?;
    Ok((s.to_mono(), s.sample_rate(), ws.relative(&path)))
}

fn analyze_audio(ws: &Workspace, a: &Args) -> Res {
    let (m, sr, path) = load_audio(ws, a)?;
    let windows = opt_u32(a, "windows").unwrap_or(8).min(64) as usize;
    let mut out = json!({
        "path": path, "sampleRate": sr,
        "levels": analyze_levels(&m, sr, windows),
    });
    let include: Vec<&str> = a
        .get("include")
        .and_then(Value::as_array)
        .map(|v| v.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    for k in include {
        out[k] = match k {
            "onsets" => serde_json::to_value(analyze_onsets(&m, sr).onsets),
            "beats" => serde_json::to_value(analyze_beats(&m, sr)),
            "loops" => {
                let b = analyze_beats(&m, sr);
                let bpm = (b.confidence >= 0.5).then_some(b.bpm);
                serde_json::to_value(suggest_loop_points(&m, sr, bpm))
            }
            "silence" => serde_json::to_value(analyze_silence(&m, sr)),
            other => return Err(AgentError::new(format!("unknown analysis `{other}`"))),
        }
        .expect("serialize");
    }
    compact(&mut out);
    Ok(ToolOutput::json(out))
}

fn analyze_image(ws: &Workspace, name: &str, a: &Args) -> Res {
    let (m, sr, path) = load_audio(ws, a)?;
    let dur = m.len() as f64 / f64::from(sr);
    let from = opt_f64(a, "from").unwrap_or(0.0).clamp(0.0, dur);
    let to = opt_f64(a, "to").unwrap_or(dur).clamp(from, dur);
    let width = opt_u32(a, "width").unwrap_or(800) as usize;
    let (img, extra) = if name == "analyze.spectrogram" {
        let height = opt_u32(a, "height").unwrap_or(300) as usize;
        (
            spectrogram_image(&m, sr, from, to, width, height),
            json!({ "frequencyAxis": "log, 30 Hz at the bottom to Nyquist at the top", "dbRange": [-100, 0] }),
        )
    } else {
        let height = opt_u32(a, "height").unwrap_or(200) as usize;
        let marks: Vec<f64> = if opt_bool(a, "onsets") {
            analyze_onsets(&m, sr)
                .onsets
                .iter()
                .map(|o| f64::from(o.time_seconds))
                .collect()
        } else {
            Vec::new()
        };
        (
            waveform(&m, sr, from, to, width, height, &marks),
            json!({ "amplitudeAxis": "-1 (bottom) to 1 (top)", "onsets": marks }),
        )
    };
    let mut json = json!({ "path": path, "from": from, "to": to, "timeAxis": "left to right" });
    for (k, v) in extra.as_object().expect("object") {
        json[k] = v.clone();
    }
    Ok(ToolOutput {
        json,
        images: vec![img.png()?],
        ..ToolOutput::default()
    })
}

// ------------------------------------------------------------------- midi

fn midi_import(ws: &Workspace, a: &Args) -> Res {
    let root = project_root(ws, a)?;
    let name = str_arg(a, "name")?;
    let file = pattern_file(name)?;
    if root.join(&file).exists() {
        return Err(AgentError::new(format!("{file} already exists")));
    }
    let bytes = fs::read(ws.resolve(str_arg(a, "path")?)?)?;
    let voices = a.get("voices").cloned().unwrap_or_else(|| json!({}));
    let imp = js::midi_import(&root, &bytes, &voices)?;
    let tracks: Vec<String> = imp["tracks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|t| t["code"].as_str().map(str::to_owned))
        .collect();
    if tracks.is_empty() {
        return Err(AgentError::new(
            "no notes could be mapped to voices; pass `voices`",
        ));
    }
    let tempo = imp["tempo"].as_f64().unwrap_or(120.0);
    let src = js::new_pattern_source(&root, &tracks, tempo)?;
    let p = write_validated(ws, &root, &file, &src)?;
    let x = find_pattern(&p, name)?;
    let mut json = pattern_summary_with_warnings(&p, x);
    json["bars"] = imp["bars"].clone();
    json["offGridNotes"] = imp["offGrid"].clone();
    Ok(changed(ws, &root, &file, json))
}

fn midi_export(ws: &Workspace, a: &Args) -> Res {
    let root = project_root(ws, a)?;
    let p = load(&root, None)?;
    let x = find_pattern(&p, str_arg(a, "name")?)?;
    let target = ws.resolve_write(str_arg(a, "out")?)?;
    let voices: BTreeMap<&str, &Value> =
        p.voices.iter().map(|v| (v.id.as_str(), &v.json)).collect();
    let bytes = js::midi_export(
        &root,
        &x.file,
        &serde_json::to_value(voices).expect("serialize"),
        opt_u32(a, "cycles").unwrap_or(1).clamp(1, 64),
    )?;
    fs::write(&target, &bytes)?;
    Ok(ToolOutput {
        json: json!({ "out": ws.relative(&target), "bytes": bytes.len() }),
        changed_files: vec![ws.relative(&target)],
        ..ToolOutput::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relative_paths() {
        assert_eq!(
            relative_to("voices", "samples/kick.wav"),
            "../samples/kick.wav"
        );
        assert_eq!(
            relative_to("voices/drums", "samples/drums/k.wav"),
            "../../samples/drums/k.wav"
        );
        assert_eq!(relative_to("", "samples/k.wav"), "./samples/k.wav");
        assert_eq!(relative_to("a", "a/k.wav"), "./k.wav");
    }

    #[test]
    fn merge_patch_rfc7386() {
        let mut t = json!({ "a": 1, "b": { "c": 2, "d": 3 }, "e": [1] });
        merge_patch(
            &mut t,
            &json!({ "a": null, "b": { "c": 5 }, "e": [2, 3], "f": "x" }),
        );
        assert_eq!(t, json!({ "b": { "c": 5, "d": 3 }, "e": [2, 3], "f": "x" }));
    }
}
