use super::{AudioEffect, mix};
use crate::math::powf;

/// Bit depth and sample-rate reduction.
#[derive(Debug, Clone)]
pub struct Bitcrusher {
    bits: f32,
    target_rate: f32,
    mix: f32,
    phase: f32,
    held: [f32; 2],
}

impl Bitcrusher {
    /// Creates the effect.
    pub fn new(bits: f32, target_rate: f32, mix: f32) -> Self {
        Self {
            bits,
            target_rate,
            mix,
            phase: 1.0,
            held: [0.0; 2],
        }
    }
}

impl AudioEffect for Bitcrusher {
    fn process(&mut self, buffer: &mut [f32], sample_rate: u32) {
        let levels = powf(2.0, self.bits.clamp(1.0, 16.0) - 1.0);
        let step = (self.target_rate / sample_rate as f32).clamp(0.0, 1.0);
        let amount = self.mix.clamp(0.0, 1.0);
        for frame in buffer.as_chunks_mut::<2>().0 {
            if self.phase >= 1.0 {
                self.phase -= 1.0;
                for ch in 0..2 {
                    self.held[ch] = (frame[ch] * levels).round() / levels;
                }
            }
            self.phase += step;
            for ch in 0..2 {
                frame[ch] = mix(frame[ch], self.held[ch], amount);
            }
        }
    }

    fn set_param(&mut self, param: &str, value: f32) {
        match param {
            "bits" => self.bits = value,
            "sampleRate" => self.target_rate = value,
            "mix" => self.mix = value,
            _ => {}
        }
    }

    fn param(&self, param: &str) -> Option<f32> {
        match param {
            "bits" => Some(self.bits),
            "sampleRate" => Some(self.target_rate),
            "mix" => Some(self.mix),
            _ => None,
        }
    }

    fn kind(&self) -> &'static str {
        "bitcrusher"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quantizes_and_holds() {
        let mut b = Bitcrusher::new(2.0, 500.0, 1.0);
        let mut buf = [0.3, 0.3, 0.9, 0.9, 0.1, 0.1, 0.1, 0.1];
        b.process(&mut buf, 1_000);
        // 2 bits → steps of 0.5; new value every second frame.
        assert_eq!(buf, [0.5, 0.5, 0.5, 0.5, 0.0, 0.0, 0.0, 0.0]);
    }
}
