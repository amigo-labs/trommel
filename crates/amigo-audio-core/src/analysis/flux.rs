//! Spectral flux and related frame features.

use rustfft::FftPlannerScalar;
use rustfft::num_complex::Complex;

use crate::math::cosf;

/// Frame-wise spectral features.
#[derive(Debug, Clone)]
pub struct FluxFrames {
    /// Hop size in samples.
    pub hop: usize,
    /// Half-wave rectified log-magnitude flux per frame.
    pub flux: Vec<f32>,
    /// Spectral centroid (Hz) per frame.
    pub centroid: Vec<f32>,
    /// Frame rate in frames per second.
    pub frame_rate: f32,
}

/// Computes spectral flux with a Hann window. Frame `i` is centred on
/// sample `i * hop`.
pub fn spectral_flux(samples: &[f32], sample_rate: u32, fft_size: usize, hop: usize) -> FluxFrames {
    let n = fft_size.next_power_of_two().max(64);
    let hop = hop.max(1);
    let frames = samples.len().div_ceil(hop);
    let bins = n / 2 + 1;
    let window: Vec<f32> = (0..n)
        .map(|i| 0.5 - 0.5 * cosf(core::f32::consts::TAU * i as f32 / n as f32))
        .collect();
    let fft = FftPlannerScalar::new().plan_fft_forward(n);
    let mut buf = vec![Complex::new(0.0f32, 0.0); n];
    let mut scratch = vec![Complex::new(0.0f32, 0.0); fft.get_inplace_scratch_len()];
    let mut prev = vec![0.0f32; bins];
    let mut mag = vec![0.0f32; bins];
    let mut flux = Vec::with_capacity(frames);
    let mut centroid = Vec::with_capacity(frames);
    let bin_hz = sample_rate as f32 / n as f32;
    for f in 0..frames {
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
        let mut diff = 0.0f32;
        let (mut weighted, mut total) = (0.0f32, 0.0f32);
        for (k, m) in mag.iter_mut().enumerate() {
            let raw = buf[k].norm();
            // Log compression (pure-Rust libm, deterministic).
            *m = libm::log1pf(100.0 * raw);
            let d = *m - prev[k];
            if d > 0.0 {
                diff += d;
            }
            weighted += raw * k as f32 * bin_hz;
            total += raw;
        }
        flux.push(diff / bins as f32);
        centroid.push(if total > 1e-9 { weighted / total } else { 0.0 });
        std::mem::swap(&mut prev, &mut mag);
    }
    FluxFrames {
        hop,
        flux,
        centroid,
        frame_rate: sample_rate as f32 / hop as f32,
    }
}

/// Mean and standard deviation.
pub fn mean_std(values: &[f32]) -> (f32, f32) {
    if values.is_empty() {
        return (0.0, 0.0);
    }
    let mean = values.iter().sum::<f32>() / values.len() as f32;
    let var = values.iter().map(|v| (v - mean) * (v - mean)).sum::<f32>() / values.len() as f32;
    (mean, var.sqrt())
}

/// Median of a slice (copies; `values` must not be empty).
pub fn median(values: &[f32]) -> f32 {
    let mut v = values.to_vec();
    v.sort_by(f32::total_cmp);
    v[v.len() / 2]
}
