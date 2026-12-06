//! Serializable voice definitions.
//!
//! The JSON shape mirrors the TypeScript API of `amigo-trommel-runtime`
//! (camelCase keys, tagged unions use a `kind` discriminant). See
//! `docs/specs/audio/amigo-audio-core.md`, section "Voice-JSON-Format".

use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::NoteName;
use crate::{EngineError, Result};

/// Complete description of a voice: `[Sample] → [Modulation] → [Filter] → [FX]`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceDefinition {
    /// Sound source.
    pub source: VoiceSource,
    /// Names of parameters that may be set from outside at runtime.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub external_params: Vec<String>,
    /// Polyphony behaviour.
    #[serde(default)]
    pub polyphony: PolyphonyConfig,
}

impl VoiceDefinition {
    /// Creates a voice playing `file` with all defaults.
    pub fn from_sample(file: impl Into<String>) -> Self {
        Self {
            source: VoiceSource::Sample(SampleSource::new(file)),
            external_params: Vec::new(),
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
        Ok(())
    }

    /// Key of the sample referenced by the source.
    pub fn sample_key(&self) -> &str {
        match &self.source {
            VoiceSource::Sample(s) => &s.file,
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
