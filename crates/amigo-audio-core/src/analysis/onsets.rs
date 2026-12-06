//! Onset detection: spectral flux, adaptive threshold, peak picking.

use serde::{Deserialize, Serialize};

use super::flux::{mean_std, median, spectral_flux};

/// A detected onset.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OnsetMarker {
    /// Time in seconds.
    pub time_seconds: f32,
    /// Relative strength `0..=1`.
    pub strength: f32,
    /// Spectral centroid in Hz ("brightness"; rough instrument hint).
    pub spectral_centroid: f32,
}

/// Result of [`analyze_onsets`].
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OnsetAnalysis {
    /// Onsets in time order.
    pub onsets: Vec<OnsetMarker>,
}

/// Minimum distance between onsets.
pub const MIN_ONSET_DISTANCE_SECS: f32 = 0.03;

/// Hop of the onset analysis (≈ 5.8 ms at 44.1 kHz).
pub(crate) fn onset_hop(sample_rate: u32) -> usize {
    ((sample_rate as f32 * 0.0058) as usize).max(16)
}

/// Detects percussive onsets in a mono signal.
pub fn analyze_onsets(samples: &[f32], sample_rate: u32) -> OnsetAnalysis {
    let hop = onset_hop(sample_rate);
    let frames = spectral_flux(samples, sample_rate, hop * 4, hop);
    let flux = &frames.flux;
    if flux.len() < 3 {
        return OnsetAnalysis::default();
    }
    let max = flux.iter().fold(0.0f32, |m, v| m.max(*v));
    if max <= 1e-6 {
        return OnsetAnalysis::default();
    }
    let (_, global_std) = mean_std(flux);
    // Adaptive threshold: local median + standard deviation (±50 ms window).
    let half = ((0.05 * frames.frame_rate) as usize).max(2);
    let min_gap = (MIN_ONSET_DISTANCE_SECS * frames.frame_rate).ceil() as usize;
    let mut onsets: Vec<OnsetMarker> = Vec::new();
    let mut last: Option<usize> = None;
    for i in 0..flux.len() - 1 {
        let v = flux[i];
        let prev = if i == 0 { 0.0 } else { flux[i - 1] };
        if !(v > prev && v >= flux[i + 1]) {
            continue;
        }
        let lo = i.saturating_sub(half);
        let hi = (i + half + 1).min(flux.len());
        let window = &flux[lo..hi];
        let (_, local_std) = mean_std(window);
        let threshold = median(window) + local_std.max(global_std * 0.5) + max * 0.02;
        if v <= threshold {
            continue;
        }
        let marker = OnsetMarker {
            time_seconds: (i * frames.hop) as f32 / sample_rate as f32,
            strength: (v / max).clamp(0.0, 1.0),
            spectral_centroid: frames.centroid[i],
        };
        match last {
            Some(l) if i - l < min_gap => {
                // Keep the stronger of two close peaks.
                if let Some(prev) = onsets.last_mut()
                    && marker.strength > prev.strength
                {
                    *prev = marker;
                    last = Some(i);
                }
            }
            _ => {
                onsets.push(marker);
                last = Some(i);
            }
        }
    }
    OnsetAnalysis { onsets }
}
