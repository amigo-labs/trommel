use super::{AudioEffect, DistortionType, mix};
use crate::math::tanhf;

/// Soft/hard/foldback distortion.
#[derive(Debug, Clone)]
pub struct Distortion {
    mode: DistortionType,
    drive: f32,
    mix: f32,
}

impl Distortion {
    /// Creates the effect.
    pub fn new(mode: DistortionType, drive: f32, mix: f32) -> Self {
        Self { mode, drive, mix }
    }

    fn gain(&self) -> f32 {
        1.0 + self.drive.clamp(0.0, 1.0) * 24.0
    }

    #[cfg(test)]
    fn shape(&self, x: f32) -> f32 {
        let gain = self.gain();
        self.shape_with(x, gain, 1.0 / tanhf(gain))
    }

    /// `inv_norm` = `1 / tanh(gain)`, hoisted out of the sample loop.
    #[inline]
    fn shape_with(&self, x: f32, gain: f32, inv_norm: f32) -> f32 {
        let y = x * gain;
        match self.mode {
            DistortionType::Soft => tanhf(y) * inv_norm,
            DistortionType::Hard => y.clamp(-1.0, 1.0),
            DistortionType::Foldback => 1.0 - (((y + 1.0).rem_euclid(4.0)) - 2.0).abs(),
        }
    }
}

impl AudioEffect for Distortion {
    fn process(&mut self, buffer: &mut [f32], _sample_rate: u32) {
        let amount = self.mix.clamp(0.0, 1.0);
        let gain = self.gain();
        let inv_norm = 1.0 / tanhf(gain);
        for s in buffer.iter_mut() {
            *s = mix(*s, self.shape_with(*s, gain, inv_norm), amount);
        }
    }

    fn set_param(&mut self, param: &str, value: f32) {
        match param {
            "drive" => self.drive = value,
            "mix" => self.mix = value,
            _ => {}
        }
    }

    fn param(&self, param: &str) -> Option<f32> {
        match param {
            "drive" => Some(self.drive),
            "mix" => Some(self.mix),
            _ => None,
        }
    }

    fn kind(&self) -> &'static str {
        "distortion"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn curves() {
        let hard = Distortion::new(DistortionType::Hard, 1.0, 1.0);
        assert_eq!(hard.shape(0.5), 1.0);
        let fold = Distortion::new(DistortionType::Foldback, 0.0, 1.0);
        assert!((fold.shape(0.5) - 0.5).abs() < 1e-6);
        let fold = Distortion::new(DistortionType::Foldback, 1.0 / 24.0, 1.0);
        // gain 2: 0.75 * 2 = 1.5 folds back to 0.5.
        assert!((fold.shape(0.75) - 0.5).abs() < 1e-6);
        let soft = Distortion::new(DistortionType::Soft, 0.5, 1.0);
        assert!((soft.shape(1.0) - 1.0).abs() < 1e-6);
        assert!(soft.shape(0.1) > 0.1);
    }

    #[test]
    fn dry_mix_is_transparent() {
        let mut d = Distortion::new(DistortionType::Hard, 1.0, 0.0);
        let mut buf = [0.3, -0.2];
        d.process(&mut buf, 48_000);
        assert_eq!(buf, [0.3, -0.2]);
    }
}
