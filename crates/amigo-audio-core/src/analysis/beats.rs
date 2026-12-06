//! Tempo estimation (autocorrelation of the onset envelope) and beat
//! tracking (dynamic programming after Ellis 2007).

use serde::{Deserialize, Serialize};

use super::flux::{mean_std, spectral_flux};
use crate::math::log10f;

/// A beat.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BeatMarker {
    /// Time in seconds.
    pub time_seconds: f32,
    /// Relative strength `0..=1`.
    pub strength: f32,
}

/// Result of [`analyze_beats`].
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BeatAnalysis {
    /// Estimated tempo (0 when none was found).
    pub bpm: f32,
    /// Confidence `0..=1`.
    pub confidence: f32,
    /// Beat positions.
    pub beats: Vec<BeatMarker>,
    /// Indices into `beats` that are downbeats (empty when unsure).
    pub downbeats: Vec<usize>,
}

/// Tempo search range.
pub const MIN_BPM: f32 = 60.0;
/// Tempo search range.
pub const MAX_BPM: f32 = 200.0;

/// Estimates tempo and beat positions of a mono signal.
pub fn analyze_beats(samples: &[f32], sample_rate: u32) -> BeatAnalysis {
    let hop = ((sample_rate as f32 * 0.0116) as usize).max(32);
    let frames = spectral_flux(samples, sample_rate, hop * 4, hop);
    let fr = frames.frame_rate;
    // Smoothed, mean-removed onset envelope.
    let raw = &frames.flux;
    if raw.len() < 8 {
        return BeatAnalysis::default();
    }
    let mut env: Vec<f32> = (0..raw.len())
        .map(|i| {
            let lo = i.saturating_sub(1);
            let hi = (i + 2).min(raw.len());
            raw[lo..hi].iter().sum::<f32>() / (hi - lo) as f32
        })
        .collect();
    let (mean, std) = mean_std(&env);
    if std <= 1e-9 {
        return BeatAnalysis::default();
    }
    for v in &mut env {
        *v = (*v - mean) / std;
    }

    // Autocorrelation over the tempo range.
    let min_lag = (60.0 / MAX_BPM * fr).floor().max(1.0) as usize;
    let max_lag = ((60.0 / MIN_BPM * fr).ceil() as usize).min(env.len() - 1);
    if min_lag >= max_lag {
        return BeatAnalysis::default();
    }
    let ac = |lag: usize| -> f32 {
        let n = env.len() - lag;
        env[..n]
            .iter()
            .zip(&env[lag..])
            .map(|(a, b)| a * b)
            .sum::<f32>()
            / n as f32
    };
    let acs: Vec<f32> = (min_lag..=max_lag).map(ac).collect();
    // Mild preference for tempi around 120 BPM (log-Gaussian weighting).
    let weighted: Vec<f32> = acs
        .iter()
        .enumerate()
        .map(|(k, &v)| {
            let bpm = 60.0 * fr / (min_lag + k) as f32;
            let octave = log10f(bpm / 120.0) / log10f(2.0);
            v * (1.0 - 0.3 * octave * octave)
        })
        .collect();
    let (best_k, _) =
        weighted.iter().enumerate().fold(
            (0, f32::MIN),
            |acc, (k, &v)| if v > acc.1 { (k, v) } else { acc },
        );
    // Parabolic interpolation for sub-frame lag precision.
    let lag = {
        let k = best_k;
        let (a, b, c) = (
            acs.get(k.wrapping_sub(1)).copied().unwrap_or(acs[k]),
            acs[k],
            acs.get(k + 1).copied().unwrap_or(acs[k]),
        );
        let denom = a - 2.0 * b + c;
        let offset = if denom.abs() > 1e-9 {
            0.5 * (a - c) / denom
        } else {
            0.0
        };
        (min_lag + k) as f32 + offset.clamp(-0.5, 0.5)
    };
    let bpm = 60.0 * fr / lag;
    let peak = acs[best_k];
    let (ac_mean, ac_std) = mean_std(&acs);
    let confidence = if peak <= 0.0 {
        0.0
    } else {
        ((peak - ac_mean) / (ac_std * 4.0 + 1e-9)).clamp(0.0, 1.0)
            * (peak / ac(0).max(1e-9)).clamp(0.0, 1.0).sqrt()
    };

    // Dynamic-programming beat tracking.
    let period = lag;
    let n = env.len();
    let mut score = vec![0.0f32; n];
    let mut back = vec![usize::MAX; n];
    let tightness = 100.0f32;
    for t in 0..n {
        let lo = (t as f32 - 2.0 * period).max(0.0) as usize;
        let hi = (t as f32 - 0.5 * period) as isize;
        let mut best = 0.0f32;
        let mut arg = usize::MAX;
        if hi >= 0 {
            let hi = (hi as usize).min(n - 1);
            for (p, &prev) in score.iter().enumerate().take(hi + 1).skip(lo) {
                let ratio = (t - p) as f32 / period;
                let penalty = log10f(ratio) / log10f(core::f32::consts::E);
                let s = prev - tightness * penalty * penalty * 0.01;
                if arg == usize::MAX || s > best {
                    best = s;
                    arg = p;
                }
            }
        }
        score[t] = env[t] + if arg == usize::MAX { 0.0 } else { best };
        back[t] = arg;
    }
    // Backtrack from the best score in the last period.
    let tail_start = n.saturating_sub(period.ceil() as usize + 1);
    let mut t = (tail_start..n).fold(
        tail_start,
        |acc, i| if score[i] > score[acc] { i } else { acc },
    );
    let mut idx = Vec::new();
    loop {
        idx.push(t);
        match back[t] {
            usize::MAX => break,
            p => t = p,
        }
    }
    idx.reverse();
    let env_max = idx
        .iter()
        .map(|&i| env[i])
        .fold(f32::MIN, f32::max)
        .max(1e-9);
    let beats: Vec<BeatMarker> = idx
        .iter()
        .map(|&i| BeatMarker {
            time_seconds: (i * frames.hop) as f32 / sample_rate as f32,
            strength: (env[i] / env_max).clamp(0.0, 1.0),
        })
        .collect();

    // Downbeats: the phase (of 4) with clearly the highest mean strength.
    let mut downbeats = Vec::new();
    if beats.len() >= 8 && confidence >= 0.5 {
        let phase_strength: Vec<f32> = (0..4)
            .map(|ph| {
                let s: Vec<f32> = beats
                    .iter()
                    .skip(ph)
                    .step_by(4)
                    .map(|b| b.strength)
                    .collect();
                s.iter().sum::<f32>() / s.len().max(1) as f32
            })
            .collect();
        let (best, best_v) =
            phase_strength
                .iter()
                .enumerate()
                .fold(
                    (0, f32::MIN),
                    |acc, (i, &v)| if v > acc.1 { (i, v) } else { acc },
                );
        let others = (phase_strength.iter().sum::<f32>() - best_v) / 3.0;
        if best_v > others * 1.2 {
            downbeats = (best..beats.len()).step_by(4).collect();
        }
    }

    BeatAnalysis {
        bpm,
        confidence,
        beats,
        downbeats,
    }
}
