//! ADSR envelope.

use serde::{Deserialize, Serialize};

/// Shape of envelope segments.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EnvelopeCurve {
    /// Straight lines.
    Linear,
    /// Fast start, slow end (analog-style). Default.
    #[default]
    Exp,
    /// Slow start, fast end.
    Log,
}

impl EnvelopeCurve {
    /// Maps segment progress `0..=1` onto the curve (polynomial, so it is
    /// deterministic without transcendental functions).
    #[inline]
    pub fn shape(self, p: f32) -> f32 {
        let p = p.clamp(0.0, 1.0);
        match self {
            Self::Linear => p,
            Self::Exp => {
                let q = 1.0 - p;
                1.0 - q * q * q
            }
            Self::Log => p * p * p,
        }
    }
}

/// Current stage of an envelope.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnvelopeStage {
    /// Rising to 1.
    Attack,
    /// Falling to the sustain level.
    Decay,
    /// Holding the sustain level while the gate is open.
    Sustain,
    /// Falling to 0 after note-off.
    Release,
    /// Finished.
    Idle,
}

/// ADSR envelope with output `0..=1`.
#[derive(Debug, Clone)]
pub struct AdsrEnvelope {
    attack: f32,
    decay: f32,
    sustain: f32,
    release: f32,
    curve: EnvelopeCurve,
    stage: EnvelopeStage,
    /// Elapsed time in the current stage (seconds).
    elapsed: f32,
    level: f32,
    /// Level when the current stage started.
    start_level: f32,
}

impl AdsrEnvelope {
    /// Creates an envelope in the attack stage.
    pub fn new(attack: f32, decay: f32, sustain: f32, release: f32, curve: EnvelopeCurve) -> Self {
        let mut env = Self {
            attack: attack.max(0.0),
            decay: decay.max(0.0),
            sustain: sustain.clamp(0.0, 1.0),
            release: release.max(0.0),
            curve,
            stage: EnvelopeStage::Attack,
            elapsed: 0.0,
            level: 0.0,
            start_level: 0.0,
        };
        env.skip_zero_stages();
        env
    }

    /// Current stage.
    pub fn stage(&self) -> EnvelopeStage {
        self.stage
    }

    /// Current level.
    pub fn level(&self) -> f32 {
        self.level
    }

    /// Whether the envelope produces no further output: idle, or holding
    /// a sustain level of zero.
    pub fn is_silent(&self) -> bool {
        self.stage == EnvelopeStage::Idle
            || (self.stage == EnvelopeStage::Sustain && self.sustain <= 0.0)
    }

    /// Note-off: enter the release stage from the current level.
    pub fn release(&mut self) {
        if matches!(self.stage, EnvelopeStage::Release | EnvelopeStage::Idle) {
            return;
        }
        self.enter(EnvelopeStage::Release);
        self.skip_zero_stages();
    }

    fn enter(&mut self, stage: EnvelopeStage) {
        self.stage = stage;
        self.elapsed = 0.0;
        self.start_level = self.level;
    }

    fn skip_zero_stages(&mut self) {
        loop {
            match self.stage {
                EnvelopeStage::Attack if self.attack <= 0.0 => {
                    self.level = 1.0;
                    self.enter(EnvelopeStage::Decay);
                }
                EnvelopeStage::Decay if self.decay <= 0.0 => {
                    self.level = self.sustain;
                    self.enter(EnvelopeStage::Sustain);
                }
                EnvelopeStage::Release if self.release <= 0.0 => {
                    self.level = 0.0;
                    self.enter(EnvelopeStage::Idle);
                }
                _ => return,
            }
        }
    }

    /// Advances by `dt` seconds and returns the new level.
    pub fn advance(&mut self, dt: f32) -> f32 {
        self.elapsed += dt;
        match self.stage {
            EnvelopeStage::Attack => {
                let p = self.elapsed / self.attack;
                self.level = self.start_level + (1.0 - self.start_level) * self.curve.shape(p);
                if p >= 1.0 {
                    self.level = 1.0;
                    self.enter(EnvelopeStage::Decay);
                    self.skip_zero_stages();
                }
            }
            EnvelopeStage::Decay => {
                let p = self.elapsed / self.decay;
                self.level = 1.0 - (1.0 - self.sustain) * self.curve.shape(p);
                if p >= 1.0 {
                    self.level = self.sustain;
                    self.enter(EnvelopeStage::Sustain);
                }
            }
            EnvelopeStage::Sustain => self.level = self.sustain,
            EnvelopeStage::Release => {
                let p = self.elapsed / self.release;
                self.level = self.start_level * (1.0 - self.curve.shape(p));
                if p >= 1.0 {
                    self.level = 0.0;
                    self.enter(EnvelopeStage::Idle);
                }
            }
            EnvelopeStage::Idle => self.level = 0.0,
        }
        self.level
    }

    /// Per-sample processing as sketched in the spec.
    pub fn process(&mut self, gate: bool, sample_rate: u32) -> f32 {
        if !gate {
            self.release();
        }
        self.advance(1.0 / sample_rate as f32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linear_adsr_shape() {
        let mut e = AdsrEnvelope::new(0.1, 0.1, 0.5, 0.2, EnvelopeCurve::Linear);
        assert!((e.advance(0.05) - 0.5).abs() < 1e-6);
        assert!((e.advance(0.05) - 1.0).abs() < 1e-6);
        assert_eq!(e.stage(), EnvelopeStage::Decay);
        assert!((e.advance(0.05) - 0.75).abs() < 1e-6);
        e.advance(0.05);
        assert_eq!(e.stage(), EnvelopeStage::Sustain);
        assert!((e.advance(1.0) - 0.5).abs() < 1e-6);
        e.release();
        assert!((e.advance(0.1) - 0.25).abs() < 1e-6);
        e.advance(0.1);
        assert_eq!(e.stage(), EnvelopeStage::Idle);
        assert!(e.is_silent());
    }

    #[test]
    fn zero_attack_starts_at_peak() {
        let mut e = AdsrEnvelope::new(0.0, 0.3, 0.0, 0.1, EnvelopeCurve::Exp);
        assert_eq!(e.stage(), EnvelopeStage::Decay);
        assert!(e.advance(0.0) > 0.999);
        assert!(e.advance(0.05) < 1.0);
        e.advance(0.3);
        assert!(e.is_silent());
    }

    #[test]
    fn release_during_attack_continues_from_level() {
        let mut e = AdsrEnvelope::new(1.0, 0.1, 1.0, 1.0, EnvelopeCurve::Linear);
        e.advance(0.5);
        e.release();
        assert!((e.advance(0.5) - 0.25).abs() < 1e-6);
    }

    #[test]
    fn curves() {
        assert_eq!(EnvelopeCurve::Exp.shape(0.5), 0.875);
        assert_eq!(EnvelopeCurve::Log.shape(0.5), 0.125);
        assert_eq!(EnvelopeCurve::Linear.shape(2.0), 1.0);
    }
}
