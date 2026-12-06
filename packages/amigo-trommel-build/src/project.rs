//! Project discovery, config and evaluation of voices and patterns.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use amigo_audio_core::VoiceDefinition;
use serde::Deserialize;
use serde_json::Value;

use crate::compile::js::{js_string, normalize, project_host};
use crate::error::{BuildError, Result};

/// `trommel.config.ts` (all fields optional).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub name: Option<String>,
    pub version: Option<String>,
    pub audio: AudioConfig,
    pub patterns: PatternsConfig,
    pub optimize: OptimizeConfig,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AudioConfig {
    pub output_format: Option<String>,
    pub sample_rate: Option<u32>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PatternsConfig {
    pub strategy: BTreeMap<String, Strategy>,
    pub default_strategy: Option<StrategyChoice>,
    pub cycles: Option<CyclesConfig>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum CyclesConfig {
    All(u32),
    PerPattern(BTreeMap<String, u32>),
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OptimizeConfig {
    pub strip_unused_voices: bool,
}

/// How a pattern ends up in the bundle.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Strategy {
    /// Pre-rendered audio.
    Static,
    /// JS for live evaluation in the engine.
    Dynamic,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StrategyChoice {
    Auto,
    Static,
    Dynamic,
}

/// Default number of cycles rendered for static patterns.
pub const DEFAULT_CYCLES: u32 = 4;

#[derive(Debug, Clone)]
pub struct VoiceInfo {
    pub id: String,
    pub file: String,
    /// Definition as produced by `defineVoice` (file-relative sample path).
    pub json: Value,
    /// Validated definition with the sample key = project path.
    pub definition: VoiceDefinition,
    pub sample_path: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct EventJson {
    pub time: f64,
    pub voice: String,
    pub params: Value,
    pub duration: f64,
}

#[derive(Debug, Clone)]
pub struct PatternInfo {
    pub name: String,
    pub file: String,
    pub source: String,
    pub tempo: f64,
    pub mixer: Option<Value>,
    pub cycles: u32,
    pub duration: f64,
    pub events: Vec<EventJson>,
    pub unknown_sounds: Vec<String>,
    pub strategy: Strategy,
    pub strategy_reason: String,
}

impl PatternInfo {
    /// Voices the pattern triggers (sorted, unique).
    pub fn referenced_voices(&self) -> Vec<String> {
        let mut v: Vec<String> = self.events.iter().map(|e| e.voice.clone()).collect();
        v.sort();
        v.dedup();
        v
    }
}

/// Strategy overrides from the command line.
#[derive(Debug, Clone, Copy, Default)]
pub struct StrategyOverride {
    pub all_static: bool,
    pub all_dynamic: bool,
}

#[derive(Debug)]
pub struct Project {
    pub root: PathBuf,
    pub name: String,
    pub version: String,
    pub config: Config,
    pub voices: Vec<VoiceInfo>,
    pub patterns: Vec<PatternInfo>,
    pub errors: Vec<String>,
    pub warnings: Vec<String>,
    /// Transpiled project modules (for dynamic patterns).
    pub js_modules: Vec<(String, String)>,
}

fn walk(root: &Path, dir: &str, out: &mut Vec<String>) {
    let Ok(entries) = std::fs::read_dir(root.join(dir)) else {
        return;
    };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let name = e.file_name().to_string_lossy().into_owned();
        let rel = if dir.is_empty() {
            name.clone()
        } else {
            format!("{dir}/{name}")
        };
        if e.path().is_dir() {
            if name != "node_modules" {
                walk(root, &rel, out);
            }
        } else {
            out.push(rel);
        }
    }
}

fn ts_files(root: &Path, dir: &str) -> Vec<String> {
    let mut files = Vec::new();
    walk(root, dir, &mut files);
    files
        .into_iter()
        .filter(|f| f.ends_with(".ts") && !f.ends_with(".d.ts"))
        .collect()
}

/// Static analysis: does the pattern use randomness or live logic?
pub fn auto_strategy(source: &str) -> (Strategy, String) {
    const DYNAMIC_CALLS: [&str; 16] = [
        "degrade",
        "sometimes",
        "often",
        "rarely",
        "almostNever",
        "almostAlways",
        "choose",
        "wchoose",
        "rand",
        "irand",
        "perlin",
        "shuffle",
        "scramble",
        "Math.random",
        "Date.now",
        "someCycles",
    ];
    for call in DYNAMIC_CALLS {
        if source.contains(call) {
            return (Strategy::Dynamic, format!("uses `{call}`"));
        }
    }
    // Mini-notation randomness inside string literals: `?` and `|`.
    let mut in_string: Option<char> = None;
    for c in source.chars() {
        match (in_string, c) {
            (None, '"' | '\'' | '`') => in_string = Some(c),
            (Some(q), c) if c == q => in_string = None,
            (Some(_), '?') => {
                return (
                    Strategy::Dynamic,
                    "random steps (`?`) in mini-notation".into(),
                );
            }
            (Some(_), '|') => {
                return (
                    Strategy::Dynamic,
                    "random choice (`|`) in mini-notation".into(),
                );
            }
            _ => {}
        }
    }
    (
        Strategy::Static,
        "only deterministic Strudel operations".into(),
    )
}

impl Project {
    /// Loads and evaluates the project at `root`.
    pub fn load(root: &Path, overrides: StrategyOverride, cli_cycles: Option<u32>) -> Result<Self> {
        if !root.is_dir() {
            return Err(BuildError::Invalid(format!(
                "{} is not a directory",
                root.display()
            )));
        }
        let mut js = project_host(root)?;
        let mut errors = Vec::new();
        let mut warnings = Vec::new();
        match crate::marker::read(root) {
            Ok(Some(m)) if m.is_newer() => warnings.push(format!(
                "{}: formatVersion {} is newer than this build knows ({})",
                crate::marker::FILE,
                m.format_version,
                crate::marker::FORMAT_VERSION
            )),
            Ok(Some(_)) => {}
            Ok(None) => warnings.push(format!(
                "{} is missing (create it with `amigo-trommel-build init`)",
                crate::marker::FILE
            )),
            Err(e) => errors.push(e.to_string()),
        }

        let config: Config = if root.join("trommel.config.ts").is_file() {
            let out = js.eval(
                "import c from 'trommel.config.ts';\nexport const out = JSON.stringify(c ?? {});",
            )?;
            serde_json::from_str(&out)
                .map_err(|e| BuildError::Invalid(format!("trommel.config.ts: {e}")))?
        } else {
            Config::default()
        };
        let dir_name = root
            .canonicalize()
            .ok()
            .and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()))
            .unwrap_or_else(|| "project".into());
        let name = config
            .name
            .clone()
            .unwrap_or_else(|| dir_name.trim_end_matches(".trommel").to_owned());
        let version = config.version.clone().unwrap_or_else(|| "0.0.0".into());

        // Voices.
        let mut voices: Vec<VoiceInfo> = Vec::new();
        for file in ts_files(root, "voices") {
            if file.ends_with("/index.ts") {
                continue;
            }
            let code = format!(
                "import * as m from {};\nimport {{ isVoice }} from '@amigo/trommel';\n\
                 export const out = JSON.stringify(Object.entries(m).filter(([, v]) => isVoice(v)).map(([k, v]) => [k, v.__voiceDefinition]));",
                js_string(&file)
            );
            let out = match js.eval(&code) {
                Ok(o) => o,
                Err(e) => {
                    errors.push(format!("{file}: {e}"));
                    continue;
                }
            };
            let list: Vec<(String, Value)> = serde_json::from_str(&out).unwrap_or_default();
            for (id, json) in list {
                if let Some(other) = voices.iter().find(|v| v.id == id) {
                    errors.push(format!(
                        "{file}: voice `{id}` is already defined in {}",
                        other.file
                    ));
                    continue;
                }
                let rel = json["source"]["file"].as_str().unwrap_or_default();
                let dir = file.rsplit_once('/').map_or("", |(d, _)| d);
                let sample_path = normalize(&format!("{dir}/{rel}"));
                let mut resolved = json.clone();
                resolved["source"]["file"] = Value::String(sample_path.clone());
                match VoiceDefinition::from_json(&resolved.to_string()) {
                    Ok(definition) => {
                        if !root.join(&sample_path).is_file() {
                            errors.push(format!(
                                "{file}: sample `{sample_path}` of voice `{id}` does not exist"
                            ));
                        }
                        voices.push(VoiceInfo {
                            id,
                            file: file.clone(),
                            json,
                            definition,
                            sample_path,
                        });
                    }
                    Err(e) => errors.push(format!("{file}: voice `{id}`: {e}")),
                }
            }
        }

        // Patterns.
        let voice_map: BTreeMap<&str, &Value> =
            voices.iter().map(|v| (v.id.as_str(), &v.json)).collect();
        let voices_js = serde_json::to_string(&voice_map).expect("voices serialize");
        let mut patterns = Vec::new();
        for file in ts_files(root, "patterns") {
            let name = file
                .trim_start_matches("patterns/")
                .trim_end_matches(".ts")
                .to_owned();
            let source = crate::error::fs::read_to_string(&root.join(&file))?;
            let cycles = cli_cycles
                .or(match &config.patterns.cycles {
                    Some(CyclesConfig::All(n)) => Some(*n),
                    Some(CyclesConfig::PerPattern(m)) => m.get(&name).copied(),
                    None => None,
                })
                .unwrap_or(DEFAULT_CYCLES)
                .max(1);
            let code = format!(
                "import m from {file};\n\
                 import {{ patternDefinitionOf, queryEvents, cyclesPerSecond, voicePool, initStrudel }} from '@amigo/trommel';\n\
                 initStrudel();\n\
                 const def = patternDefinitionOf(m);\n\
                 if (!def) throw new Error('default export is not a pattern (definePattern(...) or stack(...))');\n\
                 const unknown = new Set();\n\
                 const events = queryEvents(def, 0, {cycles}, voicePool({voices_js}), unknown);\n\
                 const tempo = def.tempo ?? 120;\n\
                 export const out = JSON.stringify({{ tempo, mixer: def.mixer ?? null, duration: {cycles} / cyclesPerSecond(tempo), events, unknown: [...unknown] }});",
                file = js_string(&file),
            );
            let out = match js.eval(&code) {
                Ok(o) => o,
                Err(e) => {
                    errors.push(format!("{file}: {e}"));
                    continue;
                }
            };
            #[derive(Deserialize)]
            struct Out {
                tempo: f64,
                mixer: Option<Value>,
                duration: f64,
                events: Vec<EventJson>,
                unknown: Vec<String>,
            }
            let parsed: Out = serde_json::from_str(&out)
                .map_err(|e| BuildError::Js(file.clone(), e.to_string()))?;
            for s in &parsed.unknown {
                warnings.push(format!("{file}: no voice for sound `{s}`"));
            }
            let (auto, reason) = auto_strategy(&source);
            let (strategy, strategy_reason) = if overrides.all_static {
                (Strategy::Static, "--pre-render-all".into())
            } else if overrides.all_dynamic {
                (Strategy::Dynamic, "--pre-render-none".into())
            } else if let Some(s) = config.patterns.strategy.get(&name) {
                (*s, "trommel.config.ts".into())
            } else {
                match config.patterns.default_strategy {
                    Some(StrategyChoice::Static) => (Strategy::Static, "defaultStrategy".into()),
                    Some(StrategyChoice::Dynamic) => (Strategy::Dynamic, "defaultStrategy".into()),
                    _ => (auto, reason),
                }
            };
            patterns.push(PatternInfo {
                name,
                file,
                source,
                tempo: parsed.tempo,
                mixer: parsed.mixer,
                cycles,
                duration: parsed.duration,
                events: parsed.events,
                unknown_sounds: parsed.unknown,
                strategy,
                strategy_reason,
            });
        }

        // Dead voices.
        let used: std::collections::BTreeSet<String> = patterns
            .iter()
            .flat_map(|p| p.referenced_voices())
            .collect();
        for v in &voices {
            if !used.contains(&v.id) {
                warnings.push(format!(
                    "{}: voice `{}` is not used by any pattern",
                    v.file, v.id
                ));
            }
        }

        let mut project = Self {
            root: root.to_owned(),
            name,
            version,
            config,
            voices,
            patterns,
            errors,
            warnings,
            js_modules: Vec::new(),
        };
        project.js_modules = js
            .loaded_modules()
            .into_iter()
            .filter_map(|m| js.loaded_source(&m).map(|c| (m, c)))
            .collect();
        Ok(project)
    }
}
