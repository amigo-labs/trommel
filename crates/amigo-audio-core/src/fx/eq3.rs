//! 3-band EQ: low shelf, mid peak, high shelf (RBJ cookbook biquads).

use super::AudioEffect;
use crate::math::{cosf, powf, sinf};

#[derive(Debug, Clone, Copy, Default)]
struct Biquad {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    z: [[f32; 2]; 2],
}

#[derive(Debug, Clone, Copy)]
enum Shape {
    LowShelf,
    Peak,
    HighShelf,
}

impl Biquad {
    fn design(shape: Shape, freq: f32, gain_db: f32, sample_rate: u32) -> Self {
        let a = powf(10.0, gain_db / 40.0);
        let w0 = core::f32::consts::TAU * freq.clamp(10.0, sample_rate as f32 * 0.49)
            / sample_rate as f32;
        let (sw, cw) = (sinf(w0), cosf(w0));
        let (b0, b1, b2, a0, a1, a2) = match shape {
            Shape::Peak => {
                let alpha = sw / (2.0 * 0.7);
                (
                    1.0 + alpha * a,
                    -2.0 * cw,
                    1.0 - alpha * a,
                    1.0 + alpha / a,
                    -2.0 * cw,
                    1.0 - alpha / a,
                )
            }
            Shape::LowShelf | Shape::HighShelf => {
                // Shelf slope S = 1.
                let alpha = sw / 2.0 * core::f32::consts::SQRT_2;
                let k = 2.0 * a.sqrt() * alpha;
                if matches!(shape, Shape::LowShelf) {
                    (
                        a * ((a + 1.0) - (a - 1.0) * cw + k),
                        2.0 * a * ((a - 1.0) - (a + 1.0) * cw),
                        a * ((a + 1.0) - (a - 1.0) * cw - k),
                        (a + 1.0) + (a - 1.0) * cw + k,
                        -2.0 * ((a - 1.0) + (a + 1.0) * cw),
                        (a + 1.0) + (a - 1.0) * cw - k,
                    )
                } else {
                    (
                        a * ((a + 1.0) + (a - 1.0) * cw + k),
                        -2.0 * a * ((a - 1.0) + (a + 1.0) * cw),
                        a * ((a + 1.0) + (a - 1.0) * cw - k),
                        (a + 1.0) - (a - 1.0) * cw + k,
                        2.0 * ((a - 1.0) - (a + 1.0) * cw),
                        (a + 1.0) - (a - 1.0) * cw - k,
                    )
                }
            }
        };
        Self {
            b0: b0 / a0,
            b1: b1 / a0,
            b2: b2 / a0,
            a1: a1 / a0,
            a2: a2 / a0,
            z: [[0.0; 2]; 2],
        }
    }

    fn retune(&mut self, other: Biquad) {
        let z = self.z;
        *self = other;
        self.z = z;
    }

    #[inline]
    fn process(&mut self, x: f32, ch: usize) -> f32 {
        // Transposed direct form II.
        let z = &mut self.z[ch];
        let y = self.b0 * x + z[0];
        z[0] = self.b1 * x - self.a1 * y + z[1];
        z[1] = self.b2 * x - self.a2 * y;
        y
    }
}

/// 3-band EQ.
#[derive(Debug, Clone)]
pub struct Eq3 {
    gains: [f32; 3],
    low_freq: f32,
    high_freq: f32,
    sample_rate: u32,
    bands: [Biquad; 3],
}

impl Eq3 {
    /// Creates the effect.
    pub fn new(
        low: f32,
        mid: f32,
        high: f32,
        low_freq: f32,
        high_freq: f32,
        sample_rate: u32,
    ) -> Self {
        let mut eq = Self {
            gains: [low, mid, high],
            low_freq,
            high_freq,
            sample_rate,
            bands: [Biquad::default(); 3],
        };
        eq.redesign();
        eq
    }

    fn redesign(&mut self) {
        let mid_freq = (self.low_freq * self.high_freq).sqrt();
        let designs = [
            Biquad::design(
                Shape::LowShelf,
                self.low_freq,
                self.gains[0],
                self.sample_rate,
            ),
            Biquad::design(Shape::Peak, mid_freq, self.gains[1], self.sample_rate),
            Biquad::design(
                Shape::HighShelf,
                self.high_freq,
                self.gains[2],
                self.sample_rate,
            ),
        ];
        for (band, d) in self.bands.iter_mut().zip(designs) {
            band.retune(d);
        }
    }
}

impl AudioEffect for Eq3 {
    fn process(&mut self, buffer: &mut [f32], _sample_rate: u32) {
        if self.gains == [0.0; 3] {
            return;
        }
        for frame in buffer.as_chunks_mut::<2>().0 {
            for (ch, s) in frame.iter_mut().enumerate() {
                let mut x = *s;
                for band in &mut self.bands {
                    x = band.process(x, ch);
                }
                *s = x;
            }
        }
    }

    fn set_param(&mut self, param: &str, value: f32) {
        match param {
            "low" => self.gains[0] = value,
            "mid" => self.gains[1] = value,
            "high" => self.gains[2] = value,
            "lowFreq" => self.low_freq = value,
            "highFreq" => self.high_freq = value,
            _ => return,
        }
        self.redesign();
    }

    fn param(&self, param: &str) -> Option<f32> {
        match param {
            "low" => Some(self.gains[0]),
            "mid" => Some(self.gains[1]),
            "high" => Some(self.gains[2]),
            "lowFreq" => Some(self.low_freq),
            "highFreq" => Some(self.high_freq),
            _ => None,
        }
    }

    fn kind(&self) -> &'static str {
        "eq3"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gain_at(eq: &mut Eq3, freq: f32) -> f32 {
        let sr = 48_000.0;
        let n = 24_000;
        let mut buf: Vec<f32> = (0..n)
            .flat_map(|i| {
                let s = sinf(core::f32::consts::TAU * freq * i as f32 / sr);
                [s, s]
            })
            .collect();
        eq.process(&mut buf, 48_000);
        let tail = &buf[n..];
        tail.iter().fold(0.0f32, |m, s| m.max(s.abs()))
    }

    #[test]
    fn boosts_and_cuts_bands() {
        let mut eq = Eq3::new(12.0, 0.0, -12.0, 250.0, 4_000.0, 48_000);
        assert!(gain_at(&mut eq, 40.0) > 3.5); // ~ +12 dB
        let mut eq = Eq3::new(12.0, 0.0, -12.0, 250.0, 4_000.0, 48_000);
        assert!(gain_at(&mut eq, 15_000.0) < 0.3); // ~ -12 dB
        let mut eq = Eq3::new(0.0, 6.0, 0.0, 250.0, 4_000.0, 48_000);
        let mid = gain_at(&mut eq, 1_000.0);
        assert!((mid - 2.0).abs() < 0.1, "{mid}");
    }
}
