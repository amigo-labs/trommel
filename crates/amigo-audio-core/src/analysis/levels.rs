//! Level and spectral-balance measurements: what an agent (or a test) can
//! read about a signal without listening to it (docs/specs/audio/mcp.md).

use serde::{Deserialize, Serialize};

use super::spectrogram::spectrogram;
use crate::math::{gain_to_db, powf};

/// Frequency bands for [`BandEnergies`] (Hz, upper edges exclusive).
pub const BANDS: [(&str, f32, f32); 4] = [
    ("low", 20.0, 250.0),
    ("lowMid", 250.0, 2000.0),
    ("highMid", 2000.0, 6000.0),
    ("high", 6000.0, 20000.0),
];

/// Share of the signal's spectral energy per band (sums to ≈ 1 for any
/// non-silent signal) plus the energy-weighted mean frequency.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BandEnergies {
    /// 20–250 Hz.
    pub low: f32,
    /// 250–2000 Hz.
    pub low_mid: f32,
    /// 2–6 kHz.
    pub high_mid: f32,
    /// 6–20 kHz.
    pub high: f32,
    /// Spectral centroid in Hz (0 for silence).
    pub centroid_hz: f32,
}

/// Measurements of one time window.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LevelWindow {
    /// Window start in seconds.
    pub start: f32,
    /// Window end in seconds.
    pub end: f32,
    /// Peak in dBFS.
    pub peak_db: f32,
    /// RMS in dBFS.
    pub rms_db: f32,
    /// Spectral balance.
    pub bands: BandEnergies,
}

/// Level measurements of a whole signal.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LevelAnalysis {
    /// Length in seconds.
    pub duration: f32,
    /// Sample peak in dBFS.
    pub peak_db: f32,
    /// Time of the peak in seconds.
    pub peak_time: f32,
    /// RMS in dBFS.
    pub rms_db: f32,
    /// Peak minus RMS in dB (transient-ness; a sine has ≈ 3 dB).
    pub crest_db: f32,
    /// Number of samples at or above full scale (|x| ≥ 1).
    pub clipped_samples: usize,
    /// DC offset (mean sample value).
    pub dc_offset: f32,
    /// Spectral balance of the whole signal.
    pub bands: BandEnergies,
    /// The same measurements per window (empty when `windows` was 0).
    pub windows: Vec<LevelWindow>,
}

fn peak_rms(samples: &[f32]) -> (f32, usize, f32) {
    let mut peak = 0.0f32;
    let mut at = 0;
    let mut sum = 0.0f64;
    for (i, &s) in samples.iter().enumerate() {
        let a = s.abs();
        if a > peak {
            peak = a;
            at = i;
        }
        sum += f64::from(s) * f64::from(s);
    }
    let rms = if samples.is_empty() {
        0.0
    } else {
        ((sum / samples.len() as f64) as f32).sqrt()
    };
    (peak, at, rms)
}

/// Spectral balance of a mono signal (Hann STFT, 2048-point FFT).
pub fn band_energies(samples: &[f32], sample_rate: u32) -> BandEnergies {
    let spec = spectrogram(samples, sample_rate, 2048, 1024);
    let mut energy = [0.0f64; 4];
    let mut total = 0.0f64;
    let mut weighted = 0.0f64;
    for frame in spec.data.chunks(spec.bins.max(1)) {
        for (bin, &db) in frame.iter().enumerate() {
            let p = f64::from(powf(10.0, db / 10.0));
            let f = spec.bin_frequency(bin);
            if let Some(b) = BANDS.iter().position(|(_, lo, hi)| f >= *lo && f < *hi) {
                energy[b] += p;
                total += p;
                weighted += p * f64::from(f);
            }
        }
    }
    // Below ≈ -120 dBFS everything is numerical noise: report silence.
    if total < 1e-12 * spec.frames.max(1) as f64 {
        return BandEnergies {
            low: 0.0,
            low_mid: 0.0,
            high_mid: 0.0,
            high: 0.0,
            centroid_hz: 0.0,
        };
    }
    let share = |i: usize| (energy[i] / total) as f32;
    BandEnergies {
        low: share(0),
        low_mid: share(1),
        high_mid: share(2),
        high: share(3),
        centroid_hz: (weighted / total) as f32,
    }
}

/// Measures a mono signal; `windows > 0` also splits it into that many
/// equal windows (for "where does it get loud/bright").
pub fn analyze_levels(samples: &[f32], sample_rate: u32, windows: usize) -> LevelAnalysis {
    let sr = sample_rate.max(1) as f32;
    let (peak, at, rms) = peak_rms(samples);
    let dc = if samples.is_empty() {
        0.0
    } else {
        (samples.iter().map(|&s| f64::from(s)).sum::<f64>() / samples.len() as f64) as f32
    };
    let mut out = Vec::new();
    if windows > 0 && !samples.is_empty() {
        let len = samples.len().div_ceil(windows);
        for (i, chunk) in samples.chunks(len).enumerate() {
            let (p, _, r) = peak_rms(chunk);
            out.push(LevelWindow {
                start: (i * len) as f32 / sr,
                end: (i * len + chunk.len()) as f32 / sr,
                peak_db: gain_to_db(p),
                rms_db: gain_to_db(r),
                bands: band_energies(chunk, sample_rate),
            });
        }
    }
    LevelAnalysis {
        duration: samples.len() as f32 / sr,
        peak_db: gain_to_db(peak),
        peak_time: at as f32 / sr,
        rms_db: gain_to_db(rms),
        crest_db: if rms > 0.0 {
            gain_to_db(peak) - gain_to_db(rms)
        } else {
            0.0
        },
        clipped_samples: samples.iter().filter(|s| s.abs() >= 1.0).count(),
        dc_offset: dc,
        bands: band_energies(samples, sample_rate),
        windows: out,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::math::sinf;

    fn sine(freq: f32, amp: f32, secs: f32) -> Vec<f32> {
        let sr = 48_000.0;
        (0..(sr * secs) as usize)
            .map(|i| amp * sinf(core::f32::consts::TAU * freq * i as f32 / sr))
            .collect()
    }

    #[test]
    fn sine_levels() {
        let a = analyze_levels(&sine(1000.0, 0.5, 1.0), 48_000, 0);
        assert!((a.peak_db - -6.02).abs() < 0.05, "{}", a.peak_db);
        assert!((a.rms_db - -9.03).abs() < 0.05, "{}", a.rms_db);
        assert!((a.crest_db - 3.01).abs() < 0.05);
        assert_eq!(a.clipped_samples, 0);
        assert!(a.dc_offset.abs() < 1e-3);
        assert!((a.duration - 1.0).abs() < 1e-6);
    }

    #[test]
    fn bands_follow_frequency() {
        let low = band_energies(&sine(80.0, 0.5, 1.0), 48_000);
        assert!(low.low > 0.95, "{low:?}");
        assert!((low.centroid_hz - 80.0).abs() < 20.0);
        let high = band_energies(&sine(10_000.0, 0.5, 1.0), 48_000);
        assert!(high.high > 0.95, "{high:?}");
        assert!((high.centroid_hz - 10_000.0).abs() < 200.0);
    }

    #[test]
    fn silence_is_zero() {
        let a = analyze_levels(&[0.0; 4800], 48_000, 2);
        assert_eq!(a.bands.centroid_hz, 0.0);
        assert_eq!(a.crest_db, 0.0);
        assert_eq!(a.windows.len(), 2);
    }

    #[test]
    fn windows_locate_loud_part() {
        let mut s = vec![0.0; 48_000];
        s.extend(sine(440.0, 0.9, 1.0));
        let a = analyze_levels(&s, 48_000, 2);
        assert!(a.windows[0].rms_db < -100.0);
        assert!(a.windows[1].rms_db > -5.0);
        assert!(a.peak_time >= 1.0);
    }

    #[test]
    fn clipping_counted() {
        let a = analyze_levels(&[1.0, -1.2, 0.5], 48_000, 0);
        assert_eq!(a.clipped_samples, 2);
    }
}
