//! Freeverb-style reverb (8 parallel combs + 4 series allpasses per channel)
//! with RT60-based feedback.

use super::{AudioEffect, ReverbType, mix};
use crate::math::powf;

const COMBS: [usize; 8] = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASSES: [usize; 4] = [556, 441, 341, 225];
const STEREO_SPREAD: usize = 23;
const INPUT_GAIN: f32 = 0.015;

#[derive(Debug, Clone)]
struct Comb {
    buf: Vec<f32>,
    pos: usize,
    feedback: f32,
    store: f32,
}

impl Comb {
    #[inline]
    fn process(&mut self, input: f32, damp: f32) -> f32 {
        let out = self.buf[self.pos];
        self.store = out * (1.0 - damp) + self.store * damp;
        self.buf[self.pos] = input + self.store * self.feedback;
        self.pos = (self.pos + 1) % self.buf.len();
        out
    }
}

#[derive(Debug, Clone)]
struct Allpass {
    buf: Vec<f32>,
    pos: usize,
}

impl Allpass {
    #[inline]
    fn process(&mut self, input: f32) -> f32 {
        let delayed = self.buf[self.pos];
        let out = delayed - input;
        self.buf[self.pos] = input + delayed * 0.5;
        self.pos = (self.pos + 1) % self.buf.len();
        out
    }
}

/// Algorithmic stereo reverb.
#[derive(Debug, Clone)]
pub struct Reverb {
    mode: ReverbType,
    size: f32,
    decay: f32,
    mix: f32,
    damp: f32,
    sample_rate: u32,
    combs: [Vec<Comb>; 2],
    allpasses: [Vec<Allpass>; 2],
}

impl Reverb {
    /// Creates the effect (allocates its delay lines; `size` is fixed).
    pub fn new(mode: ReverbType, size: f32, decay: f32, mix: f32, sample_rate: u32) -> Self {
        let (scale, damp) = match mode {
            ReverbType::Plate => (0.7, 0.2),
            ReverbType::Hall => (1.0, 0.45),
            ReverbType::Spring => (0.45, 0.1),
        };
        let factor = scale * (0.5 + size.clamp(0.0, 1.0)) * sample_rate as f32 / 44_100.0;
        let len = |base: usize, ch: usize| {
            (((base + ch * STEREO_SPREAD) as f32 * factor) as usize).max(1)
        };
        let combs = [0, 1].map(|ch| {
            COMBS
                .iter()
                .map(|&b| Comb {
                    buf: vec![0.0; len(b, ch)],
                    pos: 0,
                    feedback: 0.0,
                    store: 0.0,
                })
                .collect()
        });
        let allpasses = [0, 1].map(|ch| {
            ALLPASSES
                .iter()
                .map(|&b| Allpass {
                    buf: vec![0.0; len(b, ch)],
                    pos: 0,
                })
                .collect()
        });
        let mut r = Self {
            mode,
            size,
            decay,
            mix,
            damp,
            sample_rate,
            combs,
            allpasses,
        };
        r.update_feedback();
        r
    }

    /// Reverb character.
    pub fn mode(&self) -> ReverbType {
        self.mode
    }

    fn update_feedback(&mut self) {
        let decay = self.decay.clamp(0.05, 30.0);
        let sr = self.sample_rate as f32;
        for ch in &mut self.combs {
            for c in ch.iter_mut() {
                // -60 dB after `decay` seconds.
                c.feedback = powf(10.0, -3.0 * c.buf.len() as f32 / sr / decay).min(0.98);
            }
        }
    }
}

impl AudioEffect for Reverb {
    fn process(&mut self, buffer: &mut [f32], _sample_rate: u32) {
        let amount = self.mix.clamp(0.0, 1.0);
        let damp = self.damp;
        for frame in buffer.as_chunks_mut::<2>().0 {
            let input = (frame[0] + frame[1]) * INPUT_GAIN;
            for ch in 0..2 {
                let mut acc = 0.0;
                for c in self.combs[ch].iter_mut() {
                    acc += c.process(input, damp);
                }
                for a in self.allpasses[ch].iter_mut() {
                    acc = a.process(acc);
                }
                frame[ch] = mix(frame[ch], acc, amount);
            }
        }
    }

    fn set_param(&mut self, param: &str, value: f32) {
        match param {
            "decay" => {
                self.decay = value;
                self.update_feedback();
            }
            "mix" => self.mix = value,
            _ => {}
        }
    }

    fn param(&self, param: &str) -> Option<f32> {
        match param {
            "size" => Some(self.size),
            "decay" => Some(self.decay),
            "mix" => Some(self.mix),
            _ => None,
        }
    }

    fn kind(&self) -> &'static str {
        "reverb"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fx::test_util::{impulse, peak};

    fn tail_energy(decay: f32) -> f32 {
        let mut r = Reverb::new(ReverbType::Plate, 0.5, decay, 1.0, 48_000);
        let mut buf = impulse(48_000);
        r.process(&mut buf, 48_000);
        buf[48_000..].iter().map(|s| s * s).sum()
    }

    #[test]
    fn longer_decay_rings_longer() {
        assert!(tail_energy(3.0) > tail_energy(0.3) * 10.0);
    }

    #[test]
    fn produces_wet_signal_and_stays_bounded() {
        let mut r = Reverb::new(ReverbType::Hall, 1.0, 10.0, 1.0, 44_100);
        let mut buf = vec![0.5; 44_100 * 2];
        r.process(&mut buf, 44_100);
        let p = peak(&buf);
        assert!(p > 0.01 && p < 10.0, "{p}");
    }
}
