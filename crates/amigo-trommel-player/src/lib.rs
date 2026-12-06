//! Loads and plays `.trommel` bundles produced by `amigo-trommel-build`.
//!
//! This is the Trommel side of the Amigo Engine integration: the engine
//! owns an [`AudioBundle`], calls [`AudioBundle::process`] from its audio
//! callback and triggers voices / starts patterns from game code.
//!
//! ```no_run
//! use amigo_trommel_player::AudioBundle;
//! let mut audio = AudioBundle::load("game-audio.trommel-bundle", 48_000, 256)?;
//! audio.play("kick")?;
//! audio.play_with("footstep", &[("surface", "grass".into()), ("velocity", 0.7.into())])?;
//! audio.start_pattern("combat-beat")?;
//! # Ok::<(), amigo_trommel_player::PlayerError>(())
//! ```

use std::cell::{RefCell, RefMut};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use amigo_audio_core::render::time_to_frame;
use amigo_audio_core::{
    AudioEngine, InstanceId, MixerConfig, ParamValue, VoiceDefinition, VoiceParams,
};
use amigo_trommel_js::{JsDirProvider, JsHost, SharedEngine, js_string};
use serde::Deserialize;
use serde_json::Value;

/// Errors of bundle loading and playback.
#[derive(Debug)]
pub enum PlayerError {
    /// File access.
    Io(PathBuf, std::io::Error),
    /// Malformed manifest or voice JSON.
    Invalid(String),
    /// Audio engine error.
    Engine(amigo_audio_core::EngineError),
    /// JavaScript evaluation error (dynamic patterns).
    Js(amigo_trommel_js::JsError),
}

impl std::fmt::Display for PlayerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(p, e) => write!(f, "{}: {e}", p.display()),
            Self::Invalid(m) => write!(f, "{m}"),
            Self::Engine(e) => write!(f, "{e}"),
            Self::Js(e) => write!(f, "{e}"),
        }
    }
}

impl std::error::Error for PlayerError {}

impl From<amigo_audio_core::EngineError> for PlayerError {
    fn from(e: amigo_audio_core::EngineError) -> Self {
        Self::Engine(e)
    }
}

impl From<amigo_trommel_js::JsError> for PlayerError {
    fn from(e: amigo_trommel_js::JsError) -> Self {
        Self::Js(e)
    }
}

pub type Result<T> = std::result::Result<T, PlayerError>;

/// Kind of a bundled pattern.
#[derive(Debug, Clone, PartialEq)]
pub enum PatternKind {
    /// Pre-rendered loop.
    Static {
        /// Audio file (bundle-relative).
        path: String,
        /// Loop length in seconds.
        duration: f64,
    },
    /// Evaluated live with QuickJS.
    Dynamic {
        /// Entry module (bundle-relative), e.g. `modules/patterns/combat.js`.
        entry: String,
    },
}

/// A pattern of the bundle.
#[derive(Debug, Clone, PartialEq)]
pub struct PatternEntry {
    pub name: String,
    pub tempo: f64,
    pub kind: PatternKind,
}

/// The parsed bundle (manifest, voices, patterns).
#[derive(Debug, Clone)]
pub struct Bundle {
    pub root: PathBuf,
    pub name: String,
    pub version: String,
    pub voices: BTreeMap<String, VoiceDefinition>,
    pub patterns: BTreeMap<String, PatternEntry>,
}

fn read(path: &Path) -> Result<Vec<u8>> {
    std::fs::read(path).map_err(|e| PlayerError::Io(path.to_owned(), e))
}

#[derive(Deserialize)]
struct Manifest {
    name: String,
    version: String,
    format_version: String,
    #[serde(default)]
    voices: BTreeMap<String, Value>,
    #[serde(default)]
    patterns: BTreeMap<String, Value>,
}

impl Bundle {
    /// Reads `manifest.json` and all voice definitions.
    pub fn load(root: impl AsRef<Path>) -> Result<Self> {
        let root = root.as_ref().to_owned();
        let manifest: Manifest = serde_json::from_slice(&read(&root.join("manifest.json"))?)
            .map_err(|e| PlayerError::Invalid(format!("manifest.json: {e}")))?;
        if !manifest.format_version.starts_with("1.") {
            return Err(PlayerError::Invalid(format!(
                "unsupported bundle format {}",
                manifest.format_version
            )));
        }
        let mut voices = BTreeMap::new();
        for (id, entry) in &manifest.voices {
            let path = entry["path"]
                .as_str()
                .ok_or_else(|| PlayerError::Invalid(format!("voice `{id}` has no path")))?;
            let json = String::from_utf8_lossy(&read(&root.join(path))?).into_owned();
            voices.insert(id.clone(), VoiceDefinition::from_json(&json)?);
        }
        let mut patterns = BTreeMap::new();
        for (name, entry) in &manifest.patterns {
            let tempo = entry["tempo"].as_f64().unwrap_or(120.0);
            let kind = match entry["type"].as_str() {
                Some("static") => PatternKind::Static {
                    path: entry["path"].as_str().unwrap_or_default().to_owned(),
                    duration: entry["duration"].as_f64().unwrap_or(0.0),
                },
                Some("dynamic") => {
                    let meta_path = entry["metadata"].as_str().unwrap_or_default();
                    let meta: Value = serde_json::from_slice(&read(&root.join(meta_path))?)
                        .map_err(|e| PlayerError::Invalid(format!("{meta_path}: {e}")))?;
                    PatternKind::Dynamic {
                        entry: meta["entry"].as_str().unwrap_or_default().to_owned(),
                    }
                }
                other => {
                    return Err(PlayerError::Invalid(format!(
                        "pattern `{name}` has unknown type {other:?}"
                    )));
                }
            };
            patterns.insert(
                name.clone(),
                PatternEntry {
                    name: name.clone(),
                    tempo,
                    kind,
                },
            );
        }
        Ok(Self {
            root,
            name: manifest.name,
            version: manifest.version,
            voices,
            patterns,
        })
    }
}

enum Active {
    Static(InstanceId),
    Dynamic {
        start_frame: u64,
        cps: f64,
        scheduled_until: f64,
        triggered: Vec<InstanceId>,
    },
}

/// Lookahead for dynamic patterns, in seconds beyond the current block.
pub const LOOKAHEAD_SECS: f64 = 0.05;

/// Plays a bundle on its own [`AudioEngine`].
pub struct AudioBundle {
    bundle: Bundle,
    engine: SharedEngine,
    js: Option<JsHost>,
    active: BTreeMap<String, Active>,
}

impl AudioBundle {
    /// Loads a bundle and its samples/voices into a new engine.
    pub fn load(path: impl AsRef<Path>, sample_rate: u32, block_size: usize) -> Result<Self> {
        let bundle = Bundle::load(path)?;
        let mut engine = AudioEngine::new(sample_rate, block_size);
        for (id, def) in &bundle.voices {
            let key = def.sample_key().to_owned();
            if !engine.has_sample(&key) {
                engine.load_sample_bytes(key.clone(), &read(&bundle.root.join(&key))?)?;
            }
            engine.load_voice(id.clone(), def.clone())?;
        }
        Ok(Self {
            bundle,
            engine: Rc::new(RefCell::new(engine)),
            js: None,
            active: BTreeMap::new(),
        })
    }

    /// The loaded bundle.
    pub fn bundle(&self) -> &Bundle {
        &self.bundle
    }

    /// Direct access to the engine (mixer, parameters, ...).
    pub fn engine(&self) -> RefMut<'_, AudioEngine> {
        self.engine.borrow_mut()
    }

    /// Plays a voice with default parameters.
    pub fn play(&mut self, voice: &str) -> Result<InstanceId> {
        Ok(self
            .engine
            .borrow_mut()
            .trigger(voice, VoiceParams::default())?)
    }

    /// Plays a voice with parameters (`pitch`, `velocity`, `pan` or
    /// external parameters of the voice).
    pub fn play_with(&mut self, voice: &str, params: &[(&str, ParamValue)]) -> Result<InstanceId> {
        let mut p = VoiceParams::default();
        for (name, value) in params {
            match (*name, value.as_number()) {
                ("pitch", Some(v)) => p.pitch = v,
                ("velocity", Some(v)) => p.velocity = v,
                ("pan", Some(v)) => p.pan = v,
                _ => {
                    p.external.insert((*name).to_owned(), value.clone());
                }
            }
        }
        Ok(self.engine.borrow_mut().trigger(voice, p)?)
    }

    fn js(&mut self) -> Result<&mut JsHost> {
        if self.js.is_none() {
            let host = JsHost::new(Box::new(JsDirProvider::new(self.bundle.root.clone())))?;
            host.install_native_bridge(self.engine.clone())?;
            let voices = serde_json::to_string(&self.bundle.voices).expect("voices serialize");
            let mut host = host;
            host.eval(&format!(
                "import {{ queryEvents, voicePool, initStrudel }} from '@amigo/trommel';\n\
                 initStrudel();\n\
                 globalThis.__trommel_patterns__ = {{}};\n\
                 globalThis.__trommel_pool__ = voicePool({voices});\n\
                 globalThis.__trommel_query__ = (arg) => {{\n\
                   const {{ name, from, to }} = JSON.parse(arg);\n\
                   return JSON.stringify(queryEvents(globalThis.__trommel_patterns__[name], from, to, globalThis.__trommel_pool__));\n\
                 }};\n\
                 export const out = '';"
            ))?;
            self.js = Some(host);
        }
        Ok(self.js.as_mut().expect("initialised above"))
    }

    /// Evaluates JS with `globalThis.__trommel_native__` bound to this
    /// bundle's engine (e.g. game scripts using `NativeAudioEngine`).
    /// The module must export a string `out`.
    pub fn eval_js(&mut self, code: &str) -> Result<String> {
        Ok(self.js()?.eval(code)?)
    }

    /// Starts (or restarts) a pattern.
    pub fn start_pattern(&mut self, name: &str) -> Result<()> {
        self.stop_pattern(name);
        let entry = self
            .bundle
            .patterns
            .get(name)
            .cloned()
            .ok_or_else(|| PlayerError::Invalid(format!("unknown pattern `{name}`")))?;
        match &entry.kind {
            PatternKind::Static { path, .. } => {
                let voice_id = format!("__pattern:{name}");
                let mut engine = self.engine.borrow_mut();
                if !engine.has_sample(path) {
                    engine.load_sample_bytes(path.clone(), &read(&self.bundle.root.join(path))?)?;
                }
                let mut def = VoiceDefinition::from_sample(path.clone());
                let amigo_audio_core::VoiceSource::Sample(src) = &mut def.source;
                src.looping = true;
                engine.load_voice(voice_id.clone(), def)?;
                // Voices are panned with a constant-power law (-3 dB at the
                // centre); compensate so the pre-rendered mix plays at unity.
                engine.set_track_gain(&voice_id, core::f32::consts::SQRT_2);
                let id = engine.trigger(&voice_id, VoiceParams::default())?;
                self.active.insert(name.to_owned(), Active::Static(id));
            }
            PatternKind::Dynamic { entry: module } => {
                let out = self.js()?.eval(&format!(
                    "import m from {module};\n\
                     import {{ patternDefinitionOf }} from '@amigo/trommel';\n\
                     const def = patternDefinitionOf(m);\n\
                     if (!def) throw new Error('not a pattern');\n\
                     globalThis.__trommel_patterns__[{name}] = def;\n\
                     export const out = JSON.stringify({{ tempo: def.tempo ?? 120, mixer: def.mixer ?? null }});",
                    module = js_string(module),
                    name = js_string(name),
                ))?;
                let info: Value =
                    serde_json::from_str(&out).map_err(|e| PlayerError::Invalid(e.to_string()))?;
                let tempo = info["tempo"].as_f64().unwrap_or(entry.tempo);
                let mut engine = self.engine.borrow_mut();
                engine.set_tempo(tempo as f32);
                if !info["mixer"].is_null() {
                    let config: MixerConfig = serde_json::from_value(info["mixer"].clone())
                        .map_err(|e| PlayerError::Invalid(format!("mixer of `{name}`: {e}")))?;
                    engine.mixer_mut().apply_config(&config)?;
                }
                let start_frame = engine.current_frame();
                self.active.insert(
                    name.to_owned(),
                    Active::Dynamic {
                        start_frame,
                        cps: tempo / 240.0,
                        scheduled_until: 0.0,
                        triggered: Vec::new(),
                    },
                );
            }
        }
        Ok(())
    }

    /// Stops a pattern (sounding notes get a short fade).
    pub fn stop_pattern(&mut self, name: &str) {
        let mut engine = self.engine.borrow_mut();
        match self.active.remove(name) {
            Some(Active::Static(id)) => engine.stop(id),
            Some(Active::Dynamic { triggered, .. }) => {
                for id in triggered {
                    engine.stop(id);
                }
            }
            None => {}
        }
    }

    /// Whether a pattern is playing.
    pub fn is_playing(&self, name: &str) -> bool {
        self.active.contains_key(name)
    }

    /// Schedules dynamic patterns for the next block and renders it
    /// (interleaved stereo). Call from the audio callback.
    pub fn process(&mut self, output: &mut [f32]) -> Result<()> {
        let frames = (output.len() / 2) as u64;
        let names: Vec<String> = self
            .active
            .iter()
            .filter(|(_, a)| matches!(a, Active::Dynamic { .. }))
            .map(|(n, _)| n.clone())
            .collect();
        for name in names {
            let (sr, now) = {
                let e = self.engine.borrow();
                (e.sample_rate(), e.current_frame())
            };
            let Some(Active::Dynamic {
                start_frame,
                cps,
                scheduled_until,
                ..
            }) = self.active.get(&name)
            else {
                continue;
            };
            let (start_frame, cps, from) = (*start_frame, *cps, *scheduled_until);
            let horizon = (now + frames - start_frame) as f64 / f64::from(sr) + LOOKAHEAD_SECS;
            let to = horizon * cps;
            if to <= from {
                continue;
            }
            let arg = serde_json::json!({ "name": name, "from": from, "to": to }).to_string();
            let events: Vec<Value> =
                serde_json::from_str(&self.js()?.call_global("__trommel_query__", &arg)?)
                    .map_err(|e| PlayerError::Invalid(e.to_string()))?;
            let mut ids = Vec::new();
            {
                let mut engine = self.engine.borrow_mut();
                for ev in events {
                    let time = ev["time"].as_f64().unwrap_or(0.0);
                    let duration = ev["duration"].as_f64().unwrap_or(0.0);
                    let voice = ev["voice"].as_str().unwrap_or_default();
                    let params: VoiceParams =
                        serde_json::from_value(ev["params"].clone()).unwrap_or_default();
                    let frame = start_frame + time_to_frame(time, sr);
                    if let Ok(id) = engine.schedule_trigger(frame, voice, params) {
                        engine.schedule_release(frame + time_to_frame(duration, sr), id);
                        ids.push(id);
                    }
                }
            }
            if let Some(Active::Dynamic {
                scheduled_until,
                triggered,
                ..
            }) = self.active.get_mut(&name)
            {
                *scheduled_until = to;
                triggered.extend(ids);
                // Keep the list bounded (old instances have finished).
                if triggered.len() > 512 {
                    triggered.drain(..256);
                }
            }
        }
        self.engine.borrow_mut().process(output);
        Ok(())
    }
}
