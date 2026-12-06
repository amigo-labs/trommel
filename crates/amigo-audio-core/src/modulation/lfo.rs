//! Low-frequency oscillator.

use serde::{Deserialize, Serialize};

use crate::math::sinf;

/// LFO waveform.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LfoWaveform {
    /// Sine.
    Sine,
    /// Triangle.
    Triangle,
    /// Square.
    Square,
    /// Rising sawtooth.
    Sawtooth,
    /// Sample & hold random value per cycle.
    Random,
}

/// Rate interpretation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LfoSync {
    /// `rate` in Hz.
    #[default]
    Free,
    /// `rate` is the cycle length in beats.
    Tempo,
}

/// Bipolar LFO, output `-amount..=amount`.
#[derive(Debug, Clone)]
pub struct Lfo {
    waveform: LfoWaveform,
    rate_hz: f32,
    phase: f32,
    amount: f32,
    seed: u32,
    held: f32,
}

impl Lfo {
    /// Creates an LFO. `seed` makes the random waveform deterministic.
    pub fn new(waveform: LfoWaveform, rate_hz: f32, phase: f32, amount: f32, seed: u32) -> Self {
        let mut lfo = Self {
            waveform,
            rate_hz: rate_hz.max(0.0),
            phase: phase.rem_euclid(1.0),
            amount,
            seed: seed | 1,
            held: 0.0,
        };
        lfo.held = lfo.next_random();
        lfo
    }

    /// Converts a tempo-synced rate (beats per cycle) to Hz.
    pub fn tempo_rate_hz(beats_per_cycle: f32, bpm: f32) -> f32 {
        if beats_per_cycle <= 0.0 {
            0.0
        } else {
            bpm / 60.0 / beats_per_cycle
        }
    }

    fn next_random(&mut self) -> f32 {
        // xorshift32 — deterministic on every platform.
        let mut x = self.seed;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.seed = x;
        (x >> 8) as f32 / (1u32 << 24) as f32 * 2.0 - 1.0
    }

    /// Current value without advancing.
    pub fn value(&self) -> f32 {
        let p = self.phase;
        let raw = match self.waveform {
            LfoWaveform::Sine => sinf(p * core::f32::consts::TAU),
            LfoWaveform::Triangle => {
                if p < 0.25 {
                    4.0 * p
                } else if p < 0.75 {
                    2.0 - 4.0 * p
                } else {
                    4.0 * p - 4.0
                }
            }
            LfoWaveform::Square => {
                if p < 0.5 {
                    1.0
                } else {
                    -1.0
                }
            }
            LfoWaveform::Sawtooth => 2.0 * p - 1.0,
            LfoWaveform::Random => self.held,
        };
        raw * self.amount
    }

    /// Advances by `dt` seconds and returns the new value.
    pub fn advance(&mut self, dt: f32) -> f32 {
        let next = self.phase + self.rate_hz * dt;
        if next >= 1.0 {
            self.held = self.next_random();
        }
        self.phase = next.rem_euclid(1.0);
        self.value()
    }

    /// Per-sample processing as sketched in the spec.
    pub fn process(&mut self, sample_rate: u32) -> f32 {
        self.advance(1.0 / sample_rate as f32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waveforms() {
        let mut tri = Lfo::new(LfoWaveform::Triangle, 1.0, 0.0, 2.0, 1);
        assert_eq!(tri.value(), 0.0);
        assert!((tri.advance(0.25) - 2.0).abs() < 1e-6);
        assert!((tri.advance(0.5) + 2.0).abs() < 1e-6);
        let sq = Lfo::new(LfoWaveform::Square, 1.0, 0.6, 1.0, 1);
        assert_eq!(sq.value(), -1.0);
        let saw = Lfo::new(LfoWaveform::Sawtooth, 1.0, 0.75, 1.0, 1);
        assert_eq!(saw.value(), 0.5);
        let sine = Lfo::new(LfoWaveform::Sine, 1.0, 0.25, 1.0, 1);
        assert!((sine.value() - 1.0).abs() < 1e-6);
    }

    #[test]
    fn random_holds_per_cycle() {
        let mut r = Lfo::new(LfoWaveform::Random, 10.0, 0.0, 1.0, 42);
        let a = r.advance(0.01);
        assert_eq!(r.advance(0.01), a);
        let b = r.advance(0.1);
        assert_ne!(a, b);
        assert!((-1.0..=1.0).contains(&b));
    }

    #[test]
    fn tempo_rate() {
        assert_eq!(Lfo::tempo_rate_hz(1.0, 120.0), 2.0);
        assert_eq!(Lfo::tempo_rate_hz(4.0, 120.0), 0.5);
    }
}
