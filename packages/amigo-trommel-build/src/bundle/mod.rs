//! Bundle packaging: voices, samples, patterns and the manifest.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use amigo_audio_core::sample::{WavBitDepth, decode, encode_wav};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::error::{BuildError, Result, fs};
use crate::project::{Project, Strategy};
use crate::render::render_pattern;

/// Bundle format version written to the manifest.
pub const FORMAT_VERSION: &str = "1.0";

#[derive(Debug, Clone)]
pub struct BuildOptions {
    pub output: PathBuf,
    pub sample_rate: u32,
    pub verbose: bool,
}

#[derive(Debug)]
pub struct BuildReport {
    pub bundle: PathBuf,
    pub files: usize,
    pub bytes: u64,
    pub static_patterns: usize,
    pub dynamic_patterns: usize,
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// Builds `<output>/<name>.trommel-bundle`.
pub fn build(project: &Project, options: &BuildOptions) -> Result<BuildReport> {
    let bundle = options
        .output
        .join(format!("{}.trommel-bundle", project.name));
    if bundle.exists() {
        std::fs::remove_dir_all(&bundle).map_err(|e| BuildError::Io(bundle.clone(), e))?;
    }
    let strip_unused = project.config.optimize.strip_unused_voices;
    let used: std::collections::BTreeSet<String> = project
        .patterns
        .iter()
        .flat_map(|p| p.referenced_voices())
        .collect();

    // Samples (deduplicated by content).
    let mut by_hash: BTreeMap<String, String> = BTreeMap::new();
    let mut sample_out: BTreeMap<String, String> = BTreeMap::new(); // project path -> bundle path
    let mut samples_manifest = serde_json::Map::new();
    for voice in &project.voices {
        if strip_unused && !used.contains(&voice.id) {
            continue;
        }
        if sample_out.contains_key(&voice.sample_path) {
            continue;
        }
        let bytes = fs::read(&project.root.join(&voice.sample_path))?;
        let hash = sha256_hex(&bytes);
        if let Some(existing) = by_hash.get(&hash) {
            sample_out.insert(voice.sample_path.clone(), existing.clone());
            continue;
        }
        let mut name = file_name(&voice.sample_path).to_owned();
        if samples_manifest.contains_key(&name) {
            name = format!("{}-{name}", &hash[..8]);
        }
        let decoded = decode(&bytes, name.rsplit_once('.').map(|(_, e)| e))?;
        fs::write(&bundle.join("samples").join(&name), &bytes)?;
        samples_manifest.insert(
            name.clone(),
            json!({
                "format": name.rsplit_once('.').map_or("", |(_, e)| e).to_lowercase(),
                "sample_rate": decoded.sample_rate(),
                "channels": decoded.channel_count(),
                "duration": decoded.duration_secs(),
                "hash": hash,
            }),
        );
        let path = format!("samples/{name}");
        by_hash.insert(hash, path.clone());
        sample_out.insert(voice.sample_path.clone(), path);
    }

    // Voices.
    let mut voices_manifest = serde_json::Map::new();
    for voice in &project.voices {
        if strip_unused && !used.contains(&voice.id) {
            continue;
        }
        let sample = sample_out[&voice.sample_path].clone();
        let mut json = voice.json.clone();
        json["source"]["file"] = Value::String(sample.clone());
        let path = format!("voices/{}.json", voice.id);
        fs::write(
            &bundle.join(&path),
            serde_json::to_vec_pretty(&json).expect("json"),
        )?;
        voices_manifest.insert(
            voice.id.clone(),
            json!({
                "path": path,
                "samples": [sample],
                "external_params": voice.json["externalParams"].as_array().cloned().unwrap_or_default(),
            }),
        );
    }

    // Patterns.
    let mut patterns_manifest = serde_json::Map::new();
    let (mut n_static, mut n_dynamic) = (0, 0);
    let mut modules_written = false;
    for p in &project.patterns {
        match p.strategy {
            Strategy::Static => {
                let audio = render_pattern(project, p, options.sample_rate)?;
                let wav = encode_wav(&audio, 2, options.sample_rate, WavBitDepth::Int16)?;
                let path = format!("patterns/static/{}.wav", p.name);
                fs::write(&bundle.join(&path), &wav)?;
                patterns_manifest.insert(
                    p.name.clone(),
                    json!({
                        "type": "static",
                        "path": path,
                        "duration": p.duration,
                        "tempo": p.tempo,
                        "cycles": p.cycles,
                        "loop": true,
                        "hash": sha256_hex(&wav),
                    }),
                );
                n_static += 1;
            }
            Strategy::Dynamic => {
                if !modules_written {
                    let runtime_modules = project
                        .js_modules
                        .iter()
                        .filter(|(m, _)| m.starts_with("voices/") || m.starts_with("patterns/"));
                    for (module, js) in runtime_modules {
                        let out = format!("modules/{}", module.trim_end_matches(".ts")) + ".js";
                        fs::write(&bundle.join(out), js)?;
                    }
                    modules_written = true;
                }
                let entry = format!("modules/{}.js", p.file.trim_end_matches(".ts"));
                let path = format!("patterns/dynamic/{}.js", p.name);
                // `boss/phase1` lies one folder deeper.
                let up = "../".repeat(path.matches('/').count());
                fs::write(
                    &bundle.join(&path),
                    format!("export {{ default }} from '{up}{entry}';\n"),
                )?;
                let meta = json!({
                    "entry": entry,
                    "tempo": p.tempo,
                    "referenced_voices": p.referenced_voices(),
                    "external_params": [],
                    "mixer": p.mixer,
                });
                let meta_path = format!("patterns/dynamic/{}.json", p.name);
                fs::write(
                    &bundle.join(&meta_path),
                    serde_json::to_vec_pretty(&meta).expect("json"),
                )?;
                patterns_manifest.insert(
                    p.name.clone(),
                    json!({
                        "type": "dynamic",
                        "path": path,
                        "metadata": meta_path,
                        "referenced_voices": p.referenced_voices(),
                        "external_params": [],
                        "tempo": p.tempo,
                    }),
                );
                n_dynamic += 1;
            }
        }
    }

    let manifest = json!({
        "name": project.name,
        "version": project.version,
        "format_version": FORMAT_VERSION,
        "voices": voices_manifest,
        "patterns": patterns_manifest,
        "samples": samples_manifest,
    });
    fs::write(
        &bundle.join("manifest.json"),
        serde_json::to_vec_pretty(&manifest).expect("json"),
    )?;

    if options.verbose {
        let report = json!({
            "patterns": project.patterns.iter().map(|p| json!({
                "name": p.name, "strategy": p.strategy, "reason": p.strategy_reason,
                "cycles": p.cycles, "events": p.events.len(), "unknown_sounds": p.unknown_sounds,
            })).collect::<Vec<_>>(),
            "warnings": project.warnings,
        });
        fs::write(
            &bundle.join("debug/compile-report.json"),
            serde_json::to_vec_pretty(&report).expect("json"),
        )?;
    }

    let (files, bytes) = validate_bundle(&bundle)?;
    Ok(BuildReport {
        bundle,
        files,
        bytes,
        static_patterns: n_static,
        dynamic_patterns: n_dynamic,
    })
}

/// Checks that every file referenced by the manifest exists and that
/// pre-rendered audio matches its hash. Returns (file count, total bytes).
pub fn validate_bundle(bundle: &Path) -> Result<(usize, u64)> {
    let manifest: Value = serde_json::from_slice(&fs::read(&bundle.join("manifest.json"))?)
        .map_err(|e| BuildError::Invalid(format!("manifest.json: {e}")))?;
    let mut missing = Vec::new();
    for section in ["voices", "patterns"] {
        for (name, entry) in manifest[section].as_object().into_iter().flatten() {
            for key in ["path", "metadata"] {
                if let Some(p) = entry[key].as_str()
                    && !bundle.join(p).is_file()
                {
                    missing.push(format!("{section}.{name}: {p}"));
                }
            }
            if let (Some(p), Some(h)) = (entry["path"].as_str(), entry["hash"].as_str())
                && let Ok(bytes) = std::fs::read(bundle.join(p))
                && sha256_hex(&bytes) != h
            {
                missing.push(format!("{section}.{name}: hash mismatch"));
            }
            for s in entry["samples"].as_array().into_iter().flatten() {
                if let Some(s) = s.as_str()
                    && !bundle.join(s).is_file()
                {
                    missing.push(format!("{section}.{name}: {s}"));
                }
            }
        }
    }
    if !missing.is_empty() {
        return Err(BuildError::Invalid(format!(
            "bundle is inconsistent: {}",
            missing.join(", ")
        )));
    }
    let mut files = 0;
    let mut bytes = 0;
    let mut stack = vec![bundle.to_owned()];
    while let Some(dir) = stack.pop() {
        for e in std::fs::read_dir(&dir)
            .map_err(|e| BuildError::Io(dir.clone(), e))?
            .flatten()
        {
            let path = e.path();
            if path.is_dir() {
                stack.push(path);
            } else {
                files += 1;
                bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
            }
        }
    }
    Ok((files, bytes))
}
