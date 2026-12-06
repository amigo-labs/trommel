//! Bus compressor and master limiter.

use super::AudioEffect;
use crate::math::{db_to_gain, expf, gain_to_db};

fn coefficient(secs: f32, sample_rate: u32) -> f32 {
    if secs <= 0.0 {
        0.0
    } else {
        expf(-1.0 / (secs * sample_rate as f32))
    }
}

/// Feed-forward peak compressor (hard knee, stereo-linked).
#[derive(Debug, Clone)]
pub struct Compressor {
    threshold: f32,
    ratio: f32,
    attack: f32,
    release: f32,
    makeup: f32,
    sample_rate: u32,
    attack_coef: f32,
    release_coef: f32,
    makeup_gain: f32,
    /// Current gain reduction in dB (>= 0).
    reduction: f32,
}

impl Compressor {
    /// Creates the effect.
    pub fn new(
        threshold: f32,
        ratio: f32,
        attack: f32,
        release: f32,
        makeup: f32,
        sample_rate: u32,
    ) -> Self {
        let mut c = Self {
            threshold,
            ratio,
            attack,
            release,
            makeup,
            sample_rate,
            attack_coef: 0.0,
            release_coef: 0.0,
            makeup_gain: 1.0,
            reduction: 0.0,
        };
        c.update();
        c
    }

    fn update(&mut self) {
        self.attack_coef = coefficient(self.attack, self.sample_rate);
        self.release_coef = coefficient(self.release, self.sample_rate);
        self.makeup_gain = db_to_gain(self.makeup);
    }

    /// Current gain reduction in dB.
    pub fn reduction_db(&self) -> f32 {
        self.reduction
    }
}

impl AudioEffect for Compressor {
    fn process(&mut self, buffer: &mut [f32], _sample_rate: u32) {
        let slope = 1.0 - 1.0 / self.ratio.max(1.0);
        for frame in buffer.as_chunks_mut::<2>().0 {
            let level = gain_to_db(frame[0].abs().max(frame[1].abs()));
            let target = (level - self.threshold).max(0.0) * slope;
            let coef = if target > self.reduction {
                self.attack_coef
            } else {
                self.release_coef
            };
            self.reduction = target + (self.reduction - target) * coef;
            let gain = db_to_gain(-self.reduction) * self.makeup_gain;
            frame[0] *= gain;
            frame[1] *= gain;
        }
    }

    fn set_param(&mut self, param: &str, value: f32) {
        match param {
            "threshold" => self.threshold = value,
            "ratio" => self.ratio = value,
            "attack" => self.attack = value,
            "release" => self.release = value,
            "makeup" => self.makeup = value,
            _ => return,
        }
        self.update();
    }

    fn param(&self, param: &str) -> Option<f32> {
        match param {
            "threshold" => Some(self.threshold),
            "ratio" => Some(self.ratio),
            "attack" => Some(self.attack),
            "release" => Some(self.release),
            "makeup" => Some(self.makeup),
            _ => None,
        }
    }

    fn kind(&self) -> &'static str {
        "compressor"
    }
}

/// Peak limiter with instant attack; output never exceeds the ceiling.
#[derive(Debug, Clone)]
pub struct Limiter {
    ceiling: f32,
    release: f32,
    sample_rate: u32,
    ceiling_gain: f32,
    release_coef: f32,
    gain: f32,
}

impl Limiter {
    /// Creates the effect.
    pub fn new(ceiling: f32, release: f32, sample_rate: u32) -> Self {
        let mut l = Self {
            ceiling,
            release,
            sample_rate,
            ceiling_gain: 1.0,
            release_coef: 0.0,
            gain: 1.0,
        };
        l.update();
        l
    }

    fn update(&mut self) {
        self.ceiling_gain = db_to_gain(self.ceiling);
        self.release_coef = coefficient(self.release, self.sample_rate);
    }
}

impl AudioEffect for Limiter {
    fn process(&mut self, buffer: &mut [f32], _sample_rate: u32) {
        let ceiling = self.ceiling_gain;
        for frame in buffer.as_chunks_mut::<2>().0 {
            let peak = frame[0].abs().max(frame[1].abs());
            let needed = if peak > ceiling { ceiling / peak } else { 1.0 };
            self.gain = if needed < self.gain {
                needed
            } else {
                1.0 + (self.gain - 1.0) * self.release_coef
            }
            .min(1.0);
            frame[0] = (frame[0] * self.gain).clamp(-ceiling, ceiling);
            frame[1] = (frame[1] * self.gain).clamp(-ceiling, ceiling);
        }
    }

    fn set_param(&mut self, param: &str, value: f32) {
        match param {
            "ceiling" => self.ceiling = value,
            "release" => self.release = value,
            _ => return,
        }
        self.update();
    }

    fn param(&self, param: &str) -> Option<f32> {
        match param {
            "ceiling" => Some(self.ceiling),
            "release" => Some(self.release),
            _ => None,
        }
    }

    fn kind(&self) -> &'static str {
        "limiter"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fx::test_util::peak;

    #[test]
    fn compressor_reduces_loud_signals() {
        let mut c = Compressor::new(-20.0, 4.0, 0.0, 0.1, 0.0, 48_000);
        let mut loud = vec![1.0; 2_000];
        c.process(&mut loud, 48_000);
        // 20 dB over threshold at 4:1 → 15 dB reduction.
        assert!((c.reduction_db() - 15.0).abs() < 0.01);
        let mut quiet = vec![0.05; 2_000];
        let mut c = Compressor::new(-20.0, 4.0, 0.0, 0.1, 0.0, 48_000);
        c.process(&mut quiet, 48_000);
        assert!((quiet[1_999] - 0.05).abs() < 1e-6);
    }

    #[test]
    fn limiter_holds_ceiling() {
        let mut l = Limiter::new(-6.0, 0.05, 48_000);
        let mut buf: Vec<f32> = (0..4_800)
            .map(|i| if i % 3 == 0 { 3.0 } else { -0.2 })
            .collect();
        l.process(&mut buf, 48_000);
        assert!(peak(&buf) <= db_to_gain(-6.0) + 1e-6);
    }
}
