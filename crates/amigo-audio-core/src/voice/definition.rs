//! Serializable voice definitions.
//!
//! The JSON shape mirrors the TypeScript API of `amigo-trommel-runtime`
//! (camelCase keys, tagged unions use a `kind` discriminant). See
//! `docs/specs/audio/amigo-audio-core.md`, section "Voice-JSON-Format".

use std::collections::BTreeMap;

use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::NoteName;
use crate::filter::FilterConfig;
use crate::fx::FxSlot;
use crate::modulation::{ModulationSlot, Target};
use crate::{EngineError, Result};

/// Parameters every voice understands without declaring them.
pub const STANDARD_PARAMS: [&str; 3] = ["pitch", "velocity", "pan"];

/// Complete description of a voice: `[Sample] → [Modulation] → [Filter] → [FX]`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceDefinition {
    /// Sound source.
    pub source: VoiceSource,
    /// Modulation slots (envelopes, LFOs).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub modulation: Vec<ModulationSlot>,
    /// The voice filter (absent = bypass).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filter: Option<FilterConfig>,
    /// Internal FX chain, applied in order after the filter.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fx: Vec<FxSlot>,
    /// Names of parameters that may be set from outside at runtime.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub external_params: Vec<String>,
    /// How external parameters map onto voice parameters.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub param_bindings: BTreeMap<String, ParamBinding>,
    /// Polyphony behaviour.
    #[serde(default)]
    pub polyphony: PolyphonyConfig,
}

impl VoiceDefinition {
    /// Creates a voice playing `file` with all defaults.
    pub fn from_sample(file: impl Into<String>) -> Self {
        Self {
            source: VoiceSource::Sample(SampleSource::new(file)),
            modulation: Vec::new(),
            filter: None,
            fx: Vec::new(),
            external_params: Vec::new(),
            param_bindings: BTreeMap::new(),
            polyphony: PolyphonyConfig::default(),
        }
    }

    /// Parses a voice definition from JSON.
    pub fn from_json(json: &str) -> Result<Self> {
        let def: Self = serde_json::from_str(json)?;
        def.validate()?;
        Ok(def)
    }

    /// Serializes the definition to JSON.
    pub fn to_json(&self) -> String {
        serde_json::to_string(self).expect("voice definitions always serialize")
    }

    /// Checks value ranges that the type system cannot express.
    pub fn validate(&self) -> Result<()> {
        let invalid = |m: String| Err(EngineError::InvalidDefinition(m));
        match &self.source {
            VoiceSource::Sample(s) => {
                if s.file.is_empty() {
                    return invalid("sample.file must not be empty".into());
                }
                if !(s.start_offset.is_finite() && s.start_offset >= 0.0) {
                    return invalid("sample.startOffset must be >= 0".into());
                }
                if !s.detune.is_finite() {
                    return invalid("sample.detune must be finite".into());
                }
                if let (Some(a), Some(b)) = (s.loop_start, s.loop_end)
                    && !(a >= 0.0 && b > a)
                {
                    return invalid("sample loop requires 0 <= loopStart < loopEnd".into());
                }
            }
        }
        if let PolyphonyConfig::Poly { voices, .. } = self.polyphony
            && voices == 0
        {
            return invalid("polyphony.poly must be >= 1".into());
        }
        for (i, slot) in self.modulation.iter().enumerate() {
            self.check_target(slot.target(), &format!("modulation[{i}]"))?;
            let ok = match slot {
                ModulationSlot::Envelope(e) => {
                    [e.attack, e.decay, e.release]
                        .iter()
                        .all(|t| t.is_finite() && *t >= 0.0)
                        && (0.0..=1.0).contains(&e.sustain)
                        && e.amount.is_finite()
                }
                ModulationSlot::Lfo(l) => {
                    l.rate.is_finite()
                        && l.rate >= 0.0
                        && l.amount.is_finite()
                        && l.phase.is_finite()
                }
            };
            if !ok {
                return invalid(format!("modulation[{i}] has out-of-range values"));
            }
        }
        if let Some(f) = &self.filter
            && !(f.cutoff.is_finite()
                && f.cutoff > 0.0
                && (0.0..=1.0).contains(&f.resonance)
                && (0.0..=1.0).contains(&f.drive))
        {
            return invalid("filter has out-of-range values".into());
        }
        for slot in &self.fx {
            slot.config.validate()?;
        }
        for (name, binding) in &self.param_bindings {
            if !self.external_params.contains(name) && !STANDARD_PARAMS.contains(&name.as_str()) {
                return invalid(format!(
                    "paramBindings.{name}: not declared in externalParams"
                ));
            }
            match binding {
                ParamBinding::Enum { values, bindings } => {
                    for b in bindings {
                        if !values.contains(&b.when) {
                            return invalid(format!(
                                "paramBindings.{name}: `{}` is not one of the values",
                                b.when
                            ));
                        }
                        for target in b.set.keys() {
                            self.check_target(target, &format!("paramBindings.{name}"))?;
                        }
                    }
                }
                ParamBinding::Continuous { range, bindings } => {
                    if !(range[0].is_finite() && range[1].is_finite() && range[1] > range[0]) {
                        return invalid(format!("paramBindings.{name}: invalid range"));
                    }
                    for b in bindings {
                        self.check_target(&b.target, &format!("paramBindings.{name}"))?;
                    }
                }
            }
        }
        Ok(())
    }

    fn check_target(&self, target: &str, path: &str) -> Result<()> {
        match Target::parse(target) {
            None => Err(EngineError::InvalidDefinition(format!(
                "{path}: unknown target `{target}`"
            ))),
            Some(Target::Fx { kind, .. }) if !self.fx.iter().any(|f| f.config.kind() == kind) => {
                Err(EngineError::InvalidDefinition(format!(
                    "{path}: target `{target}` refers to a missing fx `{kind}`"
                )))
            }
            Some(_) => Ok(()),
        }
    }

    /// Key of the sample referenced by the source.
    pub fn sample_key(&self) -> &str {
        match &self.source {
            VoiceSource::Sample(s) => &s.file,
        }
    }
}

/// Mapping of an external parameter onto voice parameters.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ParamBinding {
    /// Discrete values, each setting target values.
    Enum {
        /// Allowed values.
        values: Vec<String>,
        /// Target values per enum value.
        bindings: Vec<EnumBinding>,
    },
    /// Continuous value mapped onto targets.
    Continuous {
        /// Input range.
        range: [f32; 2],
        /// Target mappings.
        bindings: Vec<ContinuousBinding>,
    },
}

/// `{ when: "grass", set: { "filter.cutoff": 2000 } }`
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EnumBinding {
    /// Enum value.
    pub when: String,
    /// Target → value.
    pub set: BTreeMap<String, f32>,
}

/// `{ target: "filter.cutoff", map: { from: [0, 1], to: [500, 5000] } }`
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ContinuousBinding {
    /// Target.
    pub target: String,
    /// Mapping.
    pub map: ParamMap,
}

/// Mapping of a continuous parameter.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ParamMap {
    /// `"linear"`: the value normalised to `0..=1` over the range.
    Named(LinearMap),
    /// Linear map from one interval onto another (clamped).
    Range {
        /// Input interval.
        from: [f32; 2],
        /// Output interval.
        to: [f32; 2],
    },
}

/// The only named mapping.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LinearMap {
    /// Normalised linear mapping.
    Linear,
}

impl ParamMap {
    /// Maps `value` (within `range`) to the target value.
    pub fn apply(&self, value: f32, range: [f32; 2]) -> f32 {
        match self {
            Self::Named(LinearMap::Linear) => {
                ((value - range[0]) / (range[1] - range[0])).clamp(0.0, 1.0)
            }
            Self::Range { from, to } => {
                let span = from[1] - from[0];
                let t = if span == 0.0 {
                    0.0
                } else {
                    ((value - from[0]) / span).clamp(0.0, 1.0)
                };
                to[0] + (to[1] - to[0]) * t
            }
        }
    }
}

/// Sound source of a voice. Phase 1 only knows samples.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum VoiceSource {
    /// Sample playback.
    Sample(SampleSource),
}

/// Sample source parameters. Times are in seconds.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SampleSource {
    /// Sample key. In projects this is the path relative to the voice file;
    /// the host loads the decoded sample under exactly this key.
    pub file: String,
    /// Pitch of the recorded sample.
    #[serde(default)]
    pub root_note: NoteName,
    /// Loop between `loop_start` and `loop_end` (whole sample if unset).
    #[serde(default, rename = "loop")]
    pub looping: bool,
    /// Loop start in seconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loop_start: Option<f64>,
    /// Loop end in seconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loop_end: Option<f64>,
    /// Offset in seconds from which playback starts.
    #[serde(default)]
    pub start_offset: f64,
    /// Play the sample backwards.
    #[serde(default)]
    pub reverse: bool,
    /// Fine tuning in cents.
    #[serde(default)]
    pub detune: f64,
}

impl SampleSource {
    /// Sample source with defaults.
    pub fn new(file: impl Into<String>) -> Self {
        Self {
            file: file.into(),
            root_note: NoteName::C4,
            looping: false,
            loop_start: None,
            loop_end: None,
            start_offset: 0.0,
            reverse: false,
            detune: 0.0,
        }
    }
}

/// Strategy used to free an instance once the polyphony limit is reached.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StealingStrategy {
    /// Stop the instance that was triggered first.
    #[default]
    Oldest,
    /// Stop the instance with the lowest current level.
    Quietest,
    /// Stop the instance whose pitch is closest to the new trigger.
    Similar,
}

/// Polyphony configuration: `"mono"` or `{ "poly": n, "stealing": ... }`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum PolyphonyConfig {
    /// One instance at a time; a new trigger cuts the old one.
    #[default]
    Mono,
    /// Up to `voices` instances, then `stealing` decides.
    Poly {
        /// Maximum number of simultaneous instances.
        voices: u32,
        /// Stealing strategy.
        stealing: StealingStrategy,
    },
}

impl PolyphonyConfig {
    /// Maximum number of simultaneous instances.
    pub fn max_voices(self) -> usize {
        match self {
            Self::Mono => 1,
            Self::Poly { voices, .. } => voices as usize,
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum PolyphonyRepr {
    Name(String),
    Poly {
        poly: u32,
        #[serde(default)]
        stealing: StealingStrategy,
    },
}

impl Serialize for PolyphonyConfig {
    fn serialize<S: Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        match *self {
            Self::Mono => PolyphonyRepr::Name("mono".into()),
            Self::Poly { voices, stealing } => PolyphonyRepr::Poly {
                poly: voices,
                stealing,
            },
        }
        .serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for PolyphonyConfig {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        match PolyphonyRepr::deserialize(deserializer)? {
            PolyphonyRepr::Name(n) if n == "mono" => Ok(Self::Mono),
            PolyphonyRepr::Name(n) => Err(serde::de::Error::custom(format!(
                "unknown polyphony `{n}`, expected \"mono\" or {{ poly: n }}"
            ))),
            PolyphonyRepr::Poly { poly, stealing } => Ok(Self::Poly {
                voices: poly,
                stealing,
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_minimal_voice() {
        let def = VoiceDefinition::from_json(r#"{"source":{"kind":"sample","file":"kick.wav"}}"#)
            .unwrap();
        assert_eq!(def, VoiceDefinition::from_sample("kick.wav"));
        assert_eq!(def.sample_key(), "kick.wav");
    }

    #[test]
    fn parses_full_source_and_poly() {
        let json = r#"{
            "source": {"kind":"sample","file":"pad.wav","rootNote":"C2","loop":true,
                       "loopStart":0.5,"loopEnd":1.5,"startOffset":0.1,"reverse":true,"detune":-12},
            "externalParams": ["pitch","punch"],
            "polyphony": {"poly": 4, "stealing": "quietest"}
        }"#;
        let def = VoiceDefinition::from_json(json).unwrap();
        let VoiceSource::Sample(s) = &def.source;
        assert_eq!(s.root_note.midi(), 36);
        assert!(s.looping && s.reverse);
        assert_eq!((s.loop_start, s.loop_end), (Some(0.5), Some(1.5)));
        assert_eq!(
            def.polyphony,
            PolyphonyConfig::Poly {
                voices: 4,
                stealing: StealingStrategy::Quietest
            }
        );
        let back = VoiceDefinition::from_json(&def.to_json()).unwrap();
        assert_eq!(back, def);
    }

    #[test]
    fn parses_full_runtime_output() {
        // Shape produced by defineVoice() in @amigo/trommel.
        let json = r#"{
            "source": {"kind":"sample","file":"kick.wav","rootNote":"C2","loop":false,"startOffset":0,"reverse":false,"detune":0},
            "modulation": [
                {"kind":"envelope","target":"amp","attack":0,"decay":0.3,"sustain":0,"release":0.1,"amount":1,"curve":"exp"},
                {"kind":"lfo","target":"fx.delay.mix","waveform":"sine","rate":2,"amount":0.1,"phase":0,"sync":"free"}
            ],
            "filter": {"type":"lowpass","cutoff":800,"resonance":0.3,"drive":0},
            "fx": [{"kind":"distortion","type":"soft","drive":0.2,"mix":1},
                   {"kind":"delay","time":"1/8","feedback":0.3,"mix":0.2,"pingPong":false}],
            "externalParams": ["surface","intensity"],
            "paramBindings": {
                "surface": {"type":"enum","values":["grass","stone"],
                    "bindings":[{"when":"grass","set":{"filter.cutoff":2000}},{"when":"stone","set":{"filter.cutoff":4000}}]},
                "intensity": {"type":"continuous","range":[0,1],
                    "bindings":[{"target":"amp","map":"linear"},{"target":"filter.cutoff","map":{"from":[0,1],"to":[500,5000]}}]}
            },
            "polyphony": "mono"
        }"#;
        let def = VoiceDefinition::from_json(json).unwrap();
        assert_eq!(def.modulation.len(), 2);
        assert_eq!(def.fx.len(), 2);
        assert!(!def.fx[0].bypass);
        let bypassed = VoiceDefinition::from_json(
            r#"{"source":{"kind":"sample","file":"a.wav"},"fx":[{"kind":"reverb","bypass":true}]}"#,
        )
        .unwrap();
        assert!(bypassed.fx[0].bypass);
        assert!(bypassed.to_json().contains(r#""bypass":true"#));
        assert_eq!(VoiceDefinition::from_json(&def.to_json()).unwrap(), def);
        let ParamBinding::Continuous { bindings, range } = &def.param_bindings["intensity"] else {
            panic!()
        };
        assert_eq!(bindings[1].map.apply(0.5, *range), 2750.0);
        assert_eq!(bindings[0].map.apply(2.0, *range), 1.0);
    }

    #[test]
    fn rejects_bad_targets_and_bindings() {
        let base = r#""source":{"kind":"sample","file":"a.wav"}"#;
        for extra in [
            r#""modulation":[{"kind":"envelope","target":"brightness","attack":0,"decay":0,"sustain":0,"release":0}]"#,
            r#""modulation":[{"kind":"lfo","target":"fx.reverb.mix","waveform":"sine","rate":1,"amount":1}]"#,
            r#""modulation":[{"kind":"envelope","target":"amp","attack":-1,"decay":0,"sustain":0,"release":0}]"#,
            r#""paramBindings":{"punch":{"type":"continuous","range":[0,1],"bindings":[]}}"#,
            r#""externalParams":["s"],"paramBindings":{"s":{"type":"enum","values":["a"],"bindings":[{"when":"b","set":{}}]}}"#,
            r#""filter":{"type":"lowpass","cutoff":800,"resonance":3}"#,
            r#""fx":[{"kind":"distortion","drive":5}]"#,
        ] {
            let json = format!("{{{base},{extra}}}");
            assert!(VoiceDefinition::from_json(&json).is_err(), "{extra}");
        }
    }

    #[test]
    fn mono_string() {
        let def = VoiceDefinition::from_json(
            r#"{"source":{"kind":"sample","file":"a.wav"},"polyphony":"mono"}"#,
        )
        .unwrap();
        assert_eq!(def.polyphony, PolyphonyConfig::Mono);
        assert!(def.to_json().contains(r#""polyphony":"mono""#));
    }

    #[test]
    fn rejects_invalid() {
        for json in [
            r#"{"source":{"kind":"sample","file":""}}"#,
            r#"{"source":{"kind":"oscillator"}}"#,
            r#"{"source":{"kind":"sample","file":"a","loopStart":2,"loopEnd":1}}"#,
            r#"{"source":{"kind":"sample","file":"a"},"polyphony":{"poly":0}}"#,
            r#"{"source":{"kind":"sample","file":"a"},"polyphony":"stereo"}"#,
        ] {
            assert!(VoiceDefinition::from_json(json).is_err(), "{json}");
        }
    }
}
