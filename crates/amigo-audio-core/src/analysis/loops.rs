//! Loop-point suggestions: zero crossings, amplitude, spectral similarity
//! and (optionally) beat alignment.

use rustfft::FftPlannerScalar;
use rustfft::num_complex::Complex;
use serde::{Deserialize, Serialize};

use super::silence::analyze_silence;
use crate::math::cosf;

/// How a suggestion was found.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LoopMethod {
    /// Zero crossings only (sample too short for spectral comparison).
    ZeroCrossing,
    /// Matching level and slope.
    AmplitudeMatch,
    /// Matching spectra around the seam.
    SpectralMatch,
    /// Whole beats long (BPM known).
    BeatAligned,
}

/// A suggested loop region.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopPointPair {
    /// Loop start in seconds.
    pub start_seconds: f32,
    /// Loop end in seconds.
    pub end_seconds: f32,
    /// Estimated quality `0..=1`.
    pub quality: f32,
    /// Method.
    pub method: LoopMethod,
}

/// Result of [`suggest_loop_points`].
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopPointSuggestions {
    /// Best first (at most 5).
    pub suggestions: Vec<LoopPointPair>,
}

const MAX_SUGGESTIONS: usize = 5;
const SPECTRAL_WINDOW: usize = 2048;

fn rising_zero_crossing_near(x: &[f32], target: usize, radius: usize) -> Option<usize> {
    let lo = target.saturating_sub(radius).max(1);
    let hi = (target + radius).min(x.len().saturating_sub(1));
    (lo..hi)
        .filter(|&i| x[i - 1] < 0.0 && x[i] >= 0.0)
        .min_by_key(|&i| i.abs_diff(target))
}

fn rms(x: &[f32]) -> f32 {
    if x.is_empty() {
        return 0.0;
    }
    (x.iter().map(|s| s * s).sum::<f32>() / x.len() as f32).sqrt()
}

struct Spectra {
    fft: std::sync::Arc<dyn rustfft::Fft<f32>>,
    window: Vec<f32>,
}

impl Spectra {
    fn new() -> Self {
        let n = SPECTRAL_WINDOW;
        Self {
            fft: FftPlannerScalar::new().plan_fft_forward(n),
            window: (0..n)
                .map(|i| 0.5 - 0.5 * cosf(core::f32::consts::TAU * i as f32 / n as f32))
                .collect(),
        }
    }

    fn magnitudes(&self, x: &[f32]) -> Vec<f32> {
        let mut buf: Vec<Complex<f32>> = x
            .iter()
            .zip(&self.window)
            .map(|(s, w)| Complex::new(s * w, 0.0))
            .collect();
        buf.resize(SPECTRAL_WINDOW, Complex::new(0.0, 0.0));
        self.fft.process(&mut buf);
        buf[..SPECTRAL_WINDOW / 2]
            .iter()
            .map(|c| c.norm())
            .collect()
    }

    /// Cosine similarity of the spectra after `start` and before `end`.
    fn similarity(&self, x: &[f32], start: usize, end: usize) -> f32 {
        let a = self.magnitudes(&x[start..start + SPECTRAL_WINDOW]);
        let b = self.magnitudes(&x[end - SPECTRAL_WINDOW..end]);
        let dot: f32 = a.iter().zip(&b).map(|(p, q)| p * q).sum();
        let na = a.iter().map(|v| v * v).sum::<f32>().sqrt();
        let nb = b.iter().map(|v| v * v).sum::<f32>().sqrt();
        if na < 1e-9 || nb < 1e-9 {
            0.0
        } else {
            (dot / (na * nb)).clamp(0.0, 1.0)
        }
    }
}

/// Suggests loop regions for a mono signal.
pub fn suggest_loop_points(
    samples: &[f32],
    sample_rate: u32,
    bpm: Option<f32>,
) -> LoopPointSuggestions {
    let x = samples;
    let sr = sample_rate as f32;
    if x.len() < (0.05 * sr) as usize {
        return LoopPointSuggestions::default();
    }
    let silence = analyze_silence(x, sample_rate);
    let content_start = (silence.leading_silence * sr) as usize;
    let content_end = x.len() - ((silence.trailing_silence * sr) as usize).min(x.len());
    if content_end <= content_start + (0.05 * sr) as usize {
        return LoopPointSuggestions::default();
    }
    let radius = (0.01 * sr) as usize;
    let Some(start) =
        rising_zero_crossing_near(x, content_start, radius * 5).or(Some(content_start))
    else {
        return LoopPointSuggestions::default();
    };

    // Candidate ends.
    let mut candidates: Vec<(usize, bool)> = Vec::new();
    if let Some(bpm) = bpm.filter(|b| b.is_finite() && *b > 0.0) {
        let beat = 60.0 / bpm * sr;
        let mut k = 1.0;
        while start as f32 + k * beat <= content_end as f32 + radius as f32 {
            let target = (start as f32 + k * beat) as usize;
            if let Some(e) = rising_zero_crossing_near(x, target.min(x.len() - 1), radius / 5) {
                candidates.push((e, true));
            }
            k += 1.0;
        }
    }
    let span = content_end - start;
    for i in 0..40 {
        let target = start + span / 2 + span * i / 80;
        if let Some(e) = rising_zero_crossing_near(x, target, radius) {
            candidates.push((e, false));
        }
    }
    if let Some(e) = rising_zero_crossing_near(x, content_end.saturating_sub(1), radius * 5) {
        candidates.push((e, false));
    }
    candidates.sort_unstable();
    candidates.dedup_by_key(|c| c.0);

    // Amplitude/slope match around the seam.
    let w = (0.005 * sr) as usize;
    let start_rms = rms(&x[start..(start + w).min(x.len())]);
    let start_slope = x.get(start + 1).copied().unwrap_or(0.0) - x[start];
    let scale = start_rms.max(1e-4);
    let spectra = (x.len() >= SPECTRAL_WINDOW * 2).then(Spectra::new);
    let mut scored: Vec<LoopPointPair> = candidates
        .into_iter()
        .filter(|(e, _)| *e > start + (0.05 * sr) as usize)
        .map(|(e, beat)| {
            let end_rms = rms(&x[e.saturating_sub(w)..e]);
            let level = 1.0 - ((end_rms - start_rms).abs() / scale).min(1.0);
            let slope = x.get(e + 1).copied().unwrap_or(0.0) - x[e];
            let slope_score = 1.0
                - ((slope - start_slope).abs() / (start_slope.abs() + slope.abs() + 1e-6)).min(1.0);
            let amplitude = 0.7 * level + 0.3 * slope_score;
            let spectral = match &spectra {
                Some(s) if e >= start + SPECTRAL_WINDOW && start + SPECTRAL_WINDOW <= x.len() => {
                    Some(s.similarity(x, start, e))
                }
                _ => None,
            };
            let (quality, method) = match spectral {
                Some(sim) => {
                    let q = 0.5 * amplitude + 0.5 * sim;
                    let m = if beat {
                        LoopMethod::BeatAligned
                    } else if sim >= amplitude {
                        LoopMethod::SpectralMatch
                    } else {
                        LoopMethod::AmplitudeMatch
                    };
                    (q, m)
                }
                None => (
                    amplitude,
                    if beat {
                        LoopMethod::BeatAligned
                    } else {
                        LoopMethod::ZeroCrossing
                    },
                ),
            };
            // Beat-aligned loops are preferred when the BPM is known.
            let quality = if beat {
                (quality + 0.1).min(1.0)
            } else {
                quality
            };
            LoopPointPair {
                start_seconds: start as f32 / sr,
                end_seconds: e as f32 / sr,
                quality,
                method,
            }
        })
        .collect();
    scored.sort_by(|a, b| {
        b.quality
            .total_cmp(&a.quality)
            .then(b.end_seconds.total_cmp(&a.end_seconds))
    });
    let mut suggestions: Vec<LoopPointPair> = Vec::new();
    for s in scored {
        if suggestions
            .iter()
            .all(|t| (t.end_seconds - s.end_seconds).abs() > 0.01)
        {
            suggestions.push(s);
        }
        if suggestions.len() == MAX_SUGGESTIONS {
            break;
        }
    }
    LoopPointSuggestions { suggestions }
}
