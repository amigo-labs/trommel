//! Short-time Fourier transform for spectrogram views.

use rustfft::FftPlannerScalar;
use rustfft::num_complex::Complex;

use crate::math::{cosf, gain_to_db};

/// Magnitude spectrogram in dB.
#[derive(Debug, Clone, PartialEq)]
pub struct Spectrogram {
    /// Number of time frames (columns).
    pub frames: usize,
    /// Number of frequency bins per frame (`fft_size / 2 + 1`).
    pub bins: usize,
    /// Hop size in samples.
    pub hop: usize,
    /// Sample rate of the analysed signal.
    pub sample_rate: u32,
    /// `frames × bins` magnitudes in dBFS (row-major by frame).
    pub data: Vec<f32>,
}

impl Spectrogram {
    /// Centre frequency of a bin in Hz.
    pub fn bin_frequency(&self, bin: usize) -> f32 {
        bin as f32 * self.sample_rate as f32 / ((self.bins - 1) * 2) as f32
    }
}

/// Computes a Hann-windowed STFT. `fft_size` is rounded up to a power of
/// two (min 16); `hop` defaults to a quarter of the FFT size when 0.
pub fn spectrogram(samples: &[f32], sample_rate: u32, fft_size: usize, hop: usize) -> Spectrogram {
    let n = fft_size.max(16).next_power_of_two();
    let hop = if hop == 0 { n / 4 } else { hop };
    let bins = n / 2 + 1;
    let frames = if samples.is_empty() {
        0
    } else {
        samples.len().div_ceil(hop)
    };
    let window: Vec<f32> = (0..n)
        .map(|i| 0.5 - 0.5 * cosf(core::f32::consts::TAU * i as f32 / n as f32))
        .collect();
    // Normalise so a full-scale sine reads ≈ 0 dB.
    let norm = 2.0 / window.iter().sum::<f32>();
    let fft = FftPlannerScalar::new().plan_fft_forward(n);
    let mut buf = vec![Complex::new(0.0f32, 0.0); n];
    let mut scratch = vec![Complex::new(0.0f32, 0.0); fft.get_inplace_scratch_len()];
    let mut data = Vec::with_capacity(frames * bins);
    for f in 0..frames {
        // Frames are centred on `f * hop`.
        let start = (f * hop) as isize - (n / 2) as isize;
        for (i, c) in buf.iter_mut().enumerate() {
            let idx = start + i as isize;
            let s = if idx >= 0 && (idx as usize) < samples.len() {
                samples[idx as usize]
            } else {
                0.0
            };
            *c = Complex::new(s * window[i], 0.0);
        }
        fft.process_with_scratch(&mut buf, &mut scratch);
        data.extend(buf[..bins].iter().map(|c| gain_to_db(c.norm() * norm)));
    }
    Spectrogram {
        frames,
        bins,
        hop,
        sample_rate,
        data,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::math::sinf;

    #[test]
    fn sine_peaks_at_its_bin() {
        let sr = 8_000;
        let tone: Vec<f32> = (0..8_000)
            .map(|i| sinf(core::f32::consts::TAU * 1_000.0 * i as f32 / sr as f32))
            .collect();
        let s = spectrogram(&tone, sr, 512, 0);
        assert_eq!((s.bins, s.hop, s.frames), (257, 128, 63));
        let frame = &s.data[30 * s.bins..31 * s.bins];
        let (peak_bin, peak_db) =
            frame.iter().enumerate().fold(
                (0, f32::MIN),
                |acc, (i, &v)| if v > acc.1 { (i, v) } else { acc },
            );
        assert_eq!(peak_bin, 64);
        assert!((s.bin_frequency(peak_bin) - 1_000.0).abs() < 1.0);
        assert!(peak_db.abs() < 1.0, "{peak_db}");
        assert!(frame[10] < -60.0);
    }

    #[test]
    fn empty_input() {
        assert_eq!(spectrogram(&[], 44_100, 1024, 0).frames, 0);
    }
}
