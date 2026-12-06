//! Modulation sources (envelopes, LFOs) and modulation targets.

mod envelope;
mod lfo;

pub use envelope::{AdsrEnvelope, EnvelopeCurve, EnvelopeStage};
pub use lfo::{Lfo, LfoSync, LfoWaveform};

use serde::{Deserialize, Serialize};

/// A modulation slot of a voice definition (JSON: `kind: "envelope" | "lfo"`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ModulationSlot {
    /// ADSR envelope.
    Envelope(EnvelopeConfig),
    /// Low-frequency oscillator.
    Lfo(LfoConfig),
}

impl ModulationSlot {
    /// Target string (`amp`, `pitch`, `filter.cutoff`, `fx.delay.mix`, ...).
    pub fn target(&self) -> &str {
        match self {
            Self::Envelope(e) => &e.target,
            Self::Lfo(l) => &l.target,
        }
    }
}

fn one() -> f32 {
    1.0
}

/// Envelope slot parameters (times in seconds).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvelopeConfig {
    /// Modulation target.
    pub target: String,
    /// Attack time.
    pub attack: f32,
    /// Decay time.
    pub decay: f32,
    /// Sustain level `0..=1`.
    pub sustain: f32,
    /// Release time.
    pub release: f32,
    /// Scaling of the envelope (unit depends on the target).
    #[serde(default = "one")]
    pub amount: f32,
    /// Segment curve.
    #[serde(default)]
    pub curve: EnvelopeCurve,
}

/// LFO slot parameters.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfoConfig {
    /// Modulation target.
    pub target: String,
    /// Waveform.
    pub waveform: LfoWaveform,
    /// Hz (`sync: free`) or cycle length in beats (`sync: tempo`).
    pub rate: f32,
    /// Depth (unit depends on the target).
    pub amount: f32,
    /// Start phase `0..=1`.
    #[serde(default)]
    pub phase: f32,
    /// Free-running or tempo-synced.
    #[serde(default)]
    pub sync: LfoSync,
}

/// A parsed modulation target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Target {
    /// Amplitude (multiplicative, `amount` = depth).
    Amp,
    /// Pitch, `amount` in octaves.
    Pitch,
    /// Filter cutoff, `amount` in octaves.
    FilterCutoff,
    /// Filter resonance, additive.
    FilterResonance,
    /// Pan, additive.
    Pan,
    /// Parameter of the first FX of a kind, additive: `fx.<kind>.<param>`.
    Fx {
        /// FX kind, e.g. `delay`.
        kind: String,
        /// Parameter name, e.g. `mix`.
        param: String,
    },
}

impl Target {
    /// Parses a target string; unknown targets yield `None`.
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "amp" => Self::Amp,
            "pitch" => Self::Pitch,
            "filter.cutoff" => Self::FilterCutoff,
            "filter.resonance" => Self::FilterResonance,
            "pan" => Self::Pan,
            other => {
                let rest = other.strip_prefix("fx.")?;
                let (kind, param) = rest.split_once('.')?;
                if kind.is_empty() || param.is_empty() {
                    return None;
                }
                Self::Fx {
                    kind: kind.to_owned(),
                    param: param.to_owned(),
                }
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_targets() {
        assert_eq!(Target::parse("amp"), Some(Target::Amp));
        assert_eq!(
            Target::parse("fx.delay.mix"),
            Some(Target::Fx {
                kind: "delay".into(),
                param: "mix".into()
            })
        );
        assert_eq!(Target::parse("fx.delay"), None);
        assert_eq!(Target::parse("brightness"), None);
    }

    #[test]
    fn slot_json() {
        let s: ModulationSlot = serde_json::from_str(
            r#"{"kind":"envelope","target":"amp","attack":0,"decay":0.3,"sustain":0,"release":0.1}"#,
        )
        .unwrap();
        let ModulationSlot::Envelope(e) = &s else {
            panic!()
        };
        assert_eq!((e.amount, e.curve), (1.0, EnvelopeCurve::Exp));
        let l: ModulationSlot = serde_json::from_str(
            r#"{"kind":"lfo","target":"pan","waveform":"triangle","rate":2,"amount":0.5,"sync":"tempo"}"#,
        )
        .unwrap();
        assert_eq!(l.target(), "pan");
    }
}
