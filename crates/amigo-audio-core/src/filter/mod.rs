//! State-variable filter (topology-preserving transform after Simper),
//! stable under fast cutoff/resonance modulation.

use serde::{Deserialize, Serialize};

use crate::math::{tanf, tanhf};

/// Filter mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FilterType {
    /// Low-pass.
    Lowpass,
    /// High-pass.
    Highpass,
    /// Band-pass.
    Bandpass,
    /// Notch.
    Notch,
    /// No filtering.
    #[default]
    Bypass,
}

fn default_cutoff() -> f32 {
    20_000.0
}

/// The filter slot of a voice definition.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilterConfig {
    /// Mode.
    #[serde(rename = "type")]
    pub filter_type: FilterType,
    /// Cutoff in Hz.
    #[serde(default = "default_cutoff")]
    pub cutoff: f32,
    /// Resonance `0..=1`.
    #[serde(default)]
    pub resonance: f32,
    /// Saturation before the filter `0..=1`.
    #[serde(default)]
    pub drive: f32,
}

impl Default for FilterConfig {
    fn default() -> Self {
        Self {
            filter_type: FilterType::Bypass,
            cutoff: default_cutoff(),
            resonance: 0.0,
            drive: 0.0,
        }
    }
}

impl FilterConfig {
    /// Magnitude response (linear gain) at `freq` Hz for `sample_rate`,
    /// matching [`SvfFilter`] without drive. Used for UI curves.
    pub fn magnitude(&self, freq: f32, sample_rate: u32) -> f32 {
        if self.filter_type == FilterType::Bypass {
            return 1.0;
        }
        let nyquist = sample_rate as f32 * 0.49;
        let fc = self.cutoff.clamp(10.0, nyquist);
        let pi = core::f32::consts::PI;
        // Bilinear transform: s = j * tan(pi f / sr) / tan(pi fc / sr).
        let w = tanf(pi * freq.clamp(0.0, nyquist) / sample_rate as f32)
            / tanf(pi * fc / sample_rate as f32);
        let res = self.resonance.clamp(0.0, 1.0);
        let k = core::f32::consts::SQRT_2 * (1.0 - res) + 0.02 * res;
        // D(s) = s^2 + k s + 1 at s = jw → (1 - w^2) + j k w
        let d = ((1.0 - w * w).powi(2) + (k * w).powi(2)).sqrt();
        let num = match self.filter_type {
            FilterType::Lowpass => 1.0,
            FilterType::Highpass => w * w,
            FilterType::Bandpass => w,
            FilterType::Notch => (1.0 - w * w).abs(),
            FilterType::Bypass => d,
        };
        num / d
    }
}

#[derive(Debug, Clone, Copy, Default)]
struct SvfState {
    ic1: f32,
    ic2: f32,
}

/// Stereo state-variable filter.
#[derive(Debug, Clone)]
pub struct SvfFilter {
    filter_type: FilterType,
    cutoff_hz: f32,
    resonance: f32,
    drive: f32,
    sample_rate: u32,
    k: f32,
    a1: f32,
    a2: f32,
    a3: f32,
    state: [SvfState; 2],
}

impl SvfFilter {
    /// Creates a filter for `sample_rate`.
    pub fn new(config: FilterConfig, sample_rate: u32) -> Self {
        let mut f = Self {
            filter_type: config.filter_type,
            cutoff_hz: config.cutoff,
            resonance: config.resonance,
            drive: config.drive.clamp(0.0, 1.0),
            sample_rate,
            k: 2.0,
            a1: 0.0,
            a2: 0.0,
            a3: 0.0,
            state: [SvfState::default(); 2],
        };
        f.update();
        f
    }

    /// Changes the cutoff (Hz).
    pub fn set_cutoff(&mut self, hz: f32) {
        self.cutoff_hz = hz;
        self.update();
    }

    /// Changes the resonance (`0..=1`).
    pub fn set_resonance(&mut self, q: f32) {
        self.resonance = q;
        self.update();
    }

    /// Changes cutoff and resonance at once (one coefficient update).
    pub fn set_cutoff_and_resonance(&mut self, hz: f32, q: f32) {
        self.cutoff_hz = hz;
        self.resonance = q;
        self.update();
    }

    /// Whether the filter is bypassed.
    pub fn is_bypass(&self) -> bool {
        self.filter_type == FilterType::Bypass
    }

    fn update(&mut self) {
        let nyquist = self.sample_rate as f32 * 0.49;
        let fc = if self.cutoff_hz.is_finite() {
            self.cutoff_hz.clamp(10.0, nyquist)
        } else {
            nyquist
        };
        let res = if self.resonance.is_finite() {
            self.resonance.clamp(0.0, 1.0)
        } else {
            0.0
        };
        let g = tanf(core::f32::consts::PI * fc / self.sample_rate as f32);
        // k = 1/Q: sqrt(2) (Butterworth, no resonance) down to 0.02 (near
        // self-oscillation).
        self.k = core::f32::consts::SQRT_2 * (1.0 - res) + 0.02 * res;
        self.a1 = 1.0 / (1.0 + g * (g + self.k));
        self.a2 = g * self.a1;
        self.a3 = g * self.a2;
    }

    /// Filters one sample of channel `ch` (0 = left, 1 = right).
    #[inline]
    pub fn process_channel(&mut self, input: f32, ch: usize) -> f32 {
        if self.filter_type == FilterType::Bypass {
            return input;
        }
        let v0 = if self.drive > 0.0 {
            let gain = 1.0 + self.drive * 9.0;
            tanhf(input * gain) / tanhf(gain).max(1e-6)
        } else {
            input
        };
        let s = &mut self.state[ch & 1];
        let v3 = v0 - s.ic2;
        let v1 = self.a1 * s.ic1 + self.a2 * v3;
        let v2 = s.ic2 + self.a2 * s.ic1 + self.a3 * v3;
        s.ic1 = 2.0 * v1 - s.ic1;
        s.ic2 = 2.0 * v2 - s.ic2;
        match self.filter_type {
            FilterType::Lowpass => v2,
            FilterType::Highpass => v0 - self.k * v1 - v2,
            FilterType::Bandpass => v1,
            FilterType::Notch => v0 - self.k * v1,
            FilterType::Bypass => input,
        }
    }

    /// Mono processing as sketched in the spec (uses the left state).
    pub fn process(&mut self, input: f32, _sample_rate: u32) -> f32 {
        self.process_channel(input, 0)
    }

    /// Filters an interleaved stereo buffer in place.
    pub fn process_stereo(&mut self, buffer: &mut [f32]) {
        if self.is_bypass() {
            return;
        }
        for frame in buffer.as_chunks_mut::<2>().0 {
            frame[0] = self.process_channel(frame[0], 0);
            frame[1] = self.process_channel(frame[1], 1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::math::sinf;

    /// RMS of a filtered sine after the transient.
    fn response(filter_type: FilterType, cutoff: f32, freq: f32) -> f32 {
        let sr = 48_000;
        let mut f = SvfFilter::new(
            FilterConfig {
                filter_type,
                cutoff,
                resonance: 0.0,
                drive: 0.0,
            },
            sr,
        );
        let mut sum = 0.0;
        let n = 9_600;
        for i in 0..n {
            let x = sinf(core::f32::consts::TAU * freq * i as f32 / sr as f32);
            let y = f.process_channel(x, 0);
            if i >= n / 2 {
                sum += y * y;
            }
        }
        (sum / (n / 2) as f32).sqrt() * core::f32::consts::SQRT_2
    }

    #[test]
    fn lowpass_and_highpass() {
        assert!(response(FilterType::Lowpass, 1_000.0, 100.0) > 0.95);
        assert!(response(FilterType::Lowpass, 1_000.0, 10_000.0) < 0.05);
        assert!(response(FilterType::Highpass, 1_000.0, 100.0) < 0.05);
        assert!(response(FilterType::Highpass, 1_000.0, 10_000.0) > 0.95);
        // -3 dB at the cutoff (Butterworth at zero resonance).
        let at_cutoff = response(FilterType::Lowpass, 1_000.0, 1_000.0);
        assert!(
            (at_cutoff - core::f32::consts::FRAC_1_SQRT_2).abs() < 0.05,
            "{at_cutoff}"
        );
    }

    #[test]
    fn bandpass_and_notch() {
        assert!(
            response(FilterType::Bandpass, 1_000.0, 1_000.0)
                > response(FilterType::Bandpass, 1_000.0, 8_000.0)
        );
        assert!(response(FilterType::Notch, 1_000.0, 1_000.0) < 0.1);
        assert!(response(FilterType::Bypass, 1_000.0, 1_000.0) > 0.99);
    }

    #[test]
    fn analytic_magnitude_matches_measurement() {
        for (t, f) in [
            (FilterType::Lowpass, 300.0),
            (FilterType::Lowpass, 3_000.0),
            (FilterType::Highpass, 500.0),
            (FilterType::Bandpass, 1_000.0),
        ] {
            let cfg = FilterConfig {
                filter_type: t,
                cutoff: 1_000.0,
                resonance: 0.0,
                drive: 0.0,
            };
            let measured = response(t, 1_000.0, f);
            let analytic = cfg.magnitude(f, 48_000);
            assert!(
                (measured - analytic).abs() < 0.03,
                "{t:?} {f}: {measured} vs {analytic}"
            );
        }
    }

    #[test]
    fn stable_with_extreme_settings() {
        let mut f = SvfFilter::new(
            FilterConfig {
                filter_type: FilterType::Lowpass,
                cutoff: 1e9,
                resonance: 5.0,
                drive: 1.0,
            },
            44_100,
        );
        for i in 0..10_000 {
            f.set_cutoff(if i % 2 == 0 { 20.0 } else { 20_000.0 });
            let y = f.process_channel(if i % 7 == 0 { 1.0 } else { -0.5 }, 1);
            assert!(y.is_finite());
        }
    }
}
