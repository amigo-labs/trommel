//! Internal effects (voice FX chain) and mixer effects (bus/master).
//!
//! All effects process interleaved stereo in place.

mod bitcrusher;
mod chorus;
mod delay;
mod distortion;
mod dynamics;
mod eq3;
mod reverb;

pub use bitcrusher::Bitcrusher;
pub use chorus::Chorus;
pub use delay::Delay;
pub use distortion::Distortion;
pub use dynamics::{Compressor, Limiter};
pub use eq3::Eq3;
pub use reverb::Reverb;

use serde::{Deserialize, Serialize};

use crate::{EngineError, Result};

/// An audio effect working on interleaved stereo buffers.
pub trait AudioEffect: Send + std::fmt::Debug {
    /// Processes `buffer` (interleaved stereo) in place.
    fn process(&mut self, buffer: &mut [f32], sample_rate: u32);
    /// Sets a parameter by name; unknown names are ignored.
    fn set_param(&mut self, param: &str, value: f32);
    /// Current value of a parameter.
    fn param(&self, param: &str) -> Option<f32>;
    /// Kind name as used in JSON and modulation targets (`delay`).
    fn kind(&self) -> &'static str;
    /// Tempo change (for beat-synced parameters).
    fn set_tempo(&mut self, _bpm: f32) {}
    /// Longest stretch of silent output while the effect may still produce
    /// sound later (e.g. the delay time), in seconds.
    fn silent_gap_secs(&self) -> f32 {
        0.0
    }
}

/// Delay time: seconds or beat notation (`"1/4"` = one quarter note).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum DelayTime {
    /// Seconds.
    Seconds(f32),
    /// Note value relative to a whole note, e.g. `"1/8"`.
    Beats(String),
}

impl DelayTime {
    /// Resolves to seconds at `bpm` (a quarter note is one beat).
    pub fn seconds(&self, bpm: f32) -> Result<f32> {
        match self {
            Self::Seconds(s) => Ok(*s),
            Self::Beats(text) => {
                let err =
                    || EngineError::InvalidDefinition(format!("invalid beat notation `{text}`"));
                let (n, d) = text.split_once('/').ok_or_else(err)?;
                let n: f32 = n.trim().parse().map_err(|_| err())?;
                let d: f32 = d.trim().parse().map_err(|_| err())?;
                if !(n > 0.0 && d > 0.0) {
                    return Err(err());
                }
                Ok(n / d * 4.0 * 60.0 / bpm.max(1.0))
            }
        }
    }
}

fn one() -> f32 {
    1.0
}

/// Distortion curve.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DistortionType {
    /// tanh saturation.
    #[default]
    Soft,
    /// Hard clipping.
    Hard,
    /// Wave folding.
    Foldback,
}

/// Reverb character.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReverbType {
    /// Dense and bright.
    #[default]
    Plate,
    /// Large and dark.
    Hall,
    /// Short and metallic.
    Spring,
}

/// Effect configuration (JSON: `kind` discriminator).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FxConfig {
    /// Distortion.
    Distortion {
        /// Curve.
        #[serde(default, rename = "type")]
        mode: DistortionType,
        /// Drive `0..=1`.
        drive: f32,
        /// Wet/dry `0..=1`.
        #[serde(default = "one")]
        mix: f32,
    },
    /// Feedback delay.
    #[serde(rename_all = "camelCase")]
    Delay {
        /// Delay time.
        time: DelayTime,
        /// Feedback `0..1`.
        feedback: f32,
        /// Wet/dry.
        mix: f32,
        /// Alternate between left and right.
        #[serde(default)]
        ping_pong: bool,
    },
    /// Algorithmic reverb.
    Reverb {
        /// Character.
        #[serde(default, rename = "type")]
        mode: ReverbType,
        /// Room size `0..=1` (fixed after creation).
        #[serde(default = "half")]
        size: f32,
        /// RT60 in seconds.
        #[serde(default = "default_decay")]
        decay: f32,
        /// Wet/dry.
        #[serde(default = "default_reverb_mix")]
        mix: f32,
    },
    /// Chorus.
    Chorus {
        /// LFO rate in Hz.
        rate: f32,
        /// Depth `0..=1`.
        depth: f32,
        /// Wet/dry.
        mix: f32,
    },
    /// Bit depth and sample-rate reduction.
    #[serde(rename_all = "camelCase")]
    Bitcrusher {
        /// Bit depth `1..=16`.
        bits: f32,
        /// Target sample rate in Hz.
        sample_rate: f32,
        /// Wet/dry.
        #[serde(default = "one")]
        mix: f32,
    },
    /// 3-band EQ (gains in dB).
    #[serde(rename_all = "camelCase")]
    Eq3 {
        /// Low shelf gain.
        low: f32,
        /// Mid peak gain.
        mid: f32,
        /// High shelf gain.
        high: f32,
        /// Low/mid crossover (Hz).
        #[serde(default = "default_low_freq")]
        low_freq: f32,
        /// Mid/high crossover (Hz).
        #[serde(default = "default_high_freq")]
        high_freq: f32,
    },
    /// Bus compressor.
    Compressor {
        /// Threshold in dB.
        #[serde(default = "default_threshold")]
        threshold: f32,
        /// Ratio (`4` = 4:1).
        #[serde(default = "default_ratio")]
        ratio: f32,
        /// Attack in seconds.
        #[serde(default = "default_attack")]
        attack: f32,
        /// Release in seconds.
        #[serde(default = "default_release")]
        release: f32,
        /// Make-up gain in dB.
        #[serde(default)]
        makeup: f32,
    },
    /// Master limiter.
    Limiter {
        /// Ceiling in dB.
        #[serde(default = "default_ceiling")]
        ceiling: f32,
        /// Release in seconds.
        #[serde(default = "default_limiter_release")]
        release: f32,
    },
}

fn half() -> f32 {
    0.5
}
fn default_decay() -> f32 {
    1.5
}
fn default_reverb_mix() -> f32 {
    0.3
}
fn default_low_freq() -> f32 {
    250.0
}
fn default_high_freq() -> f32 {
    4_000.0
}
fn default_threshold() -> f32 {
    -18.0
}
fn default_ratio() -> f32 {
    4.0
}
fn default_attack() -> f32 {
    0.01
}
fn default_release() -> f32 {
    0.1
}
fn default_ceiling() -> f32 {
    -0.3
}
fn default_limiter_release() -> f32 {
    0.05
}

impl FxConfig {
    /// Kind name (`delay`, `reverb`, ...).
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Distortion { .. } => "distortion",
            Self::Delay { .. } => "delay",
            Self::Reverb { .. } => "reverb",
            Self::Chorus { .. } => "chorus",
            Self::Bitcrusher { .. } => "bitcrusher",
            Self::Eq3 { .. } => "eq3",
            Self::Compressor { .. } => "compressor",
            Self::Limiter { .. } => "limiter",
        }
    }

    /// Validates the configuration.
    pub fn validate(&self) -> Result<()> {
        let check = |name: &str, v: f32, lo: f32, hi: f32| {
            if v.is_finite() && (lo..=hi).contains(&v) {
                Ok(())
            } else {
                Err(EngineError::InvalidDefinition(format!(
                    "fx.{}.{name} must be in [{lo}, {hi}], got {v}",
                    self.kind()
                )))
            }
        };
        match self {
            Self::Distortion { drive, mix, .. } => {
                check("drive", *drive, 0.0, 1.0)?;
                check("mix", *mix, 0.0, 1.0)
            }
            Self::Delay {
                time,
                feedback,
                mix,
                ..
            } => {
                check("time", time.seconds(120.0)?, 0.0, delay::MAX_DELAY_SECS)?;
                check("feedback", *feedback, 0.0, 0.99)?;
                check("mix", *mix, 0.0, 1.0)
            }
            Self::Reverb {
                size, decay, mix, ..
            } => {
                check("size", *size, 0.0, 1.0)?;
                check("decay", *decay, 0.05, 30.0)?;
                check("mix", *mix, 0.0, 1.0)
            }
            Self::Chorus { rate, depth, mix } => {
                check("rate", *rate, 0.0, 20.0)?;
                check("depth", *depth, 0.0, 1.0)?;
                check("mix", *mix, 0.0, 1.0)
            }
            Self::Bitcrusher {
                bits,
                sample_rate,
                mix,
            } => {
                check("bits", *bits, 1.0, 16.0)?;
                check("sampleRate", *sample_rate, 1.0, 192_000.0)?;
                check("mix", *mix, 0.0, 1.0)
            }
            Self::Eq3 {
                low,
                mid,
                high,
                low_freq,
                high_freq,
            } => {
                check("low", *low, -24.0, 24.0)?;
                check("mid", *mid, -24.0, 24.0)?;
                check("high", *high, -24.0, 24.0)?;
                check("lowFreq", *low_freq, 20.0, 20_000.0)?;
                check("highFreq", *high_freq, *low_freq, 20_000.0)
            }
            Self::Compressor {
                threshold,
                ratio,
                attack,
                release,
                makeup,
            } => {
                check("threshold", *threshold, -80.0, 0.0)?;
                check("ratio", *ratio, 1.0, 100.0)?;
                check("attack", *attack, 0.0, 1.0)?;
                check("release", *release, 0.001, 5.0)?;
                check("makeup", *makeup, -24.0, 24.0)
            }
            Self::Limiter { ceiling, release } => {
                check("ceiling", *ceiling, -24.0, 0.0)?;
                check("release", *release, 0.001, 5.0)
            }
        }
    }

    /// Instantiates the effect.
    pub fn build(&self, sample_rate: u32, bpm: f32) -> Result<Box<dyn AudioEffect>> {
        self.validate()?;
        Ok(match self {
            Self::Distortion { mode, drive, mix } => Box::new(Distortion::new(*mode, *drive, *mix)),
            Self::Delay {
                time,
                feedback,
                mix,
                ping_pong,
            } => Box::new(Delay::new(
                time.clone(),
                *feedback,
                *mix,
                *ping_pong,
                sample_rate,
                bpm,
            )?),
            Self::Reverb {
                mode,
                size,
                decay,
                mix,
            } => Box::new(Reverb::new(*mode, *size, *decay, *mix, sample_rate)),
            Self::Chorus { rate, depth, mix } => {
                Box::new(Chorus::new(*rate, *depth, *mix, sample_rate))
            }
            Self::Bitcrusher {
                bits,
                sample_rate: target,
                mix,
            } => Box::new(Bitcrusher::new(*bits, *target, *mix)),
            Self::Eq3 {
                low,
                mid,
                high,
                low_freq,
                high_freq,
            } => Box::new(Eq3::new(
                *low,
                *mid,
                *high,
                *low_freq,
                *high_freq,
                sample_rate,
            )),
            Self::Compressor {
                threshold,
                ratio,
                attack,
                release,
                makeup,
            } => Box::new(Compressor::new(
                *threshold,
                *ratio,
                *attack,
                *release,
                *makeup,
                sample_rate,
            )),
            Self::Limiter { ceiling, release } => {
                Box::new(Limiter::new(*ceiling, *release, sample_rate))
            }
        })
    }
}

/// An FX slot of a voice: the effect plus its bypass switch.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FxSlot {
    /// The effect.
    #[serde(flatten)]
    pub config: FxConfig,
    /// Skip the effect without removing it from the chain.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub bypass: bool,
}

impl From<FxConfig> for FxSlot {
    fn from(config: FxConfig) -> Self {
        Self {
            config,
            bypass: false,
        }
    }
}

/// Wet/dry crossfade.
#[inline]
pub(crate) fn mix(dry: f32, wet: f32, amount: f32) -> f32 {
    dry + (wet - dry) * amount
}

#[cfg(test)]
pub(crate) mod test_util {
    /// Interleaved stereo impulse followed by silence.
    pub fn impulse(frames: usize) -> Vec<f32> {
        let mut v = vec![0.0; frames * 2];
        v[0] = 1.0;
        v[1] = 1.0;
        v
    }

    pub fn peak(buf: &[f32]) -> f32 {
        buf.iter().fold(0.0f32, |m, s| m.max(s.abs()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delay_time_notation() {
        assert_eq!(DelayTime::Beats("1/4".into()).seconds(120.0).unwrap(), 0.5);
        assert_eq!(DelayTime::Beats("3/16".into()).seconds(60.0).unwrap(), 0.75);
        assert_eq!(DelayTime::Seconds(0.2).seconds(90.0).unwrap(), 0.2);
        assert!(DelayTime::Beats("1/0".into()).seconds(120.0).is_err());
        assert!(DelayTime::Beats("x".into()).seconds(120.0).is_err());
    }

    #[test]
    fn json_and_build_all_kinds() {
        let json = r#"[
            {"kind":"distortion","drive":0.2},
            {"kind":"delay","time":"1/8","feedback":0.3,"mix":0.2,"pingPong":true},
            {"kind":"reverb","type":"hall"},
            {"kind":"chorus","rate":1,"depth":0.5,"mix":0.5},
            {"kind":"bitcrusher","bits":8,"sampleRate":11025},
            {"kind":"eq3","low":3,"mid":0,"high":-3},
            {"kind":"compressor"},
            {"kind":"limiter"}
        ]"#;
        let configs: Vec<FxConfig> = serde_json::from_str(json).unwrap();
        for c in &configs {
            let mut fx = c.build(48_000, 120.0).unwrap();
            assert_eq!(fx.kind(), c.kind());
            let mut buf = test_util::impulse(4_800);
            fx.process(&mut buf, 48_000);
            assert!(buf.iter().all(|s| s.is_finite()), "{}", c.kind());
        }
        let bad: FxConfig =
            serde_json::from_str(r#"{"kind":"delay","time":0.1,"feedback":2,"mix":0}"#).unwrap();
        assert!(bad.build(48_000, 120.0).is_err());
    }
}
