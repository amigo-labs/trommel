use super::{AudioEffect, mix};
use crate::math::{cosf, sinf};

const BASE_DELAY_SECS: f32 = 0.012;
const MAX_DEPTH_SECS: f32 = 0.008;

/// Stereo chorus: two modulated delay lines with quadrature LFOs.
#[derive(Debug, Clone)]
pub struct Chorus {
    rate: f32,
    depth: f32,
    mix: f32,
    sample_rate: u32,
    buffers: [Vec<f32>; 2],
    write: usize,
    /// Rotation oscillator state (sin, cos) — deterministic, no per-sample
    /// transcendental calls.
    osc: (f32, f32),
}

impl Chorus {
    /// Creates the effect.
    pub fn new(rate: f32, depth: f32, mix: f32, sample_rate: u32) -> Self {
        let len = ((BASE_DELAY_SECS + MAX_DEPTH_SECS) * sample_rate as f32) as usize + 4;
        Self {
            rate,
            depth,
            mix,
            sample_rate,
            buffers: [vec![0.0; len], vec![0.0; len]],
            write: 0,
            osc: (0.0, 1.0),
        }
    }

    #[inline]
    fn read(&self, ch: usize, delay: f32) -> f32 {
        let buf = &self.buffers[ch];
        let len = buf.len() as f32;
        let mut pos = self.write as f32 - delay;
        if pos < 0.0 {
            pos += len;
        }
        let i = pos as usize % buf.len();
        let frac = pos - pos.floor();
        let a = buf[i];
        let b = buf[(i + 1) % buf.len()];
        a + (b - a) * frac
    }
}

impl AudioEffect for Chorus {
    fn process(&mut self, buffer: &mut [f32], _sample_rate: u32) {
        let sr = self.sample_rate as f32;
        let w = core::f32::consts::TAU * self.rate.max(0.0) / sr;
        let (rs, rc) = (sinf(w), cosf(w));
        let base = BASE_DELAY_SECS * sr;
        let depth = MAX_DEPTH_SECS * sr * self.depth.clamp(0.0, 1.0);
        let amount = self.mix.clamp(0.0, 1.0);
        let len = self.buffers[0].len();
        for frame in buffer.as_chunks_mut::<2>().0 {
            let (s, c) = self.osc;
            self.osc = (s * rc + c * rs, c * rc - s * rs);
            let norm = 1.0 / (self.osc.0 * self.osc.0 + self.osc.1 * self.osc.1).sqrt();
            self.osc = (self.osc.0 * norm, self.osc.1 * norm);
            self.buffers[0][self.write] = frame[0];
            self.buffers[1][self.write] = frame[1];
            let wet_l = self.read(0, base + depth * 0.5 * (1.0 + s));
            let wet_r = self.read(1, base + depth * 0.5 * (1.0 + c));
            self.write = (self.write + 1) % len;
            frame[0] = mix(frame[0], wet_l, amount);
            frame[1] = mix(frame[1], wet_r, amount);
        }
    }

    fn set_param(&mut self, param: &str, value: f32) {
        match param {
            "rate" => self.rate = value,
            "depth" => self.depth = value,
            "mix" => self.mix = value,
            _ => {}
        }
    }

    fn param(&self, param: &str) -> Option<f32> {
        match param {
            "rate" => Some(self.rate),
            "depth" => Some(self.depth),
            "mix" => Some(self.mix),
            _ => None,
        }
    }

    fn kind(&self) -> &'static str {
        "chorus"
    }

    fn silent_gap_secs(&self) -> f32 {
        BASE_DELAY_SECS + MAX_DEPTH_SECS
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delays_and_modulates() {
        let mut c = Chorus::new(2.0, 1.0, 1.0, 1_000);
        let mut buf = vec![1.0; 200];
        c.process(&mut buf, 1_000);
        // Fully wet: silent until the base delay has passed.
        assert_eq!(buf[0], 0.0);
        assert!(buf[190] > 0.9);
    }
}
