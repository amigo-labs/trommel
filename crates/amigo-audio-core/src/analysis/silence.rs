//! RMS-based silence detection.

use serde::{Deserialize, Serialize};

use crate::math::db_to_gain;

/// A silent region.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SilenceRegion {
    /// Start in seconds.
    pub start_seconds: f32,
    /// End in seconds.
    pub end_seconds: f32,
}

/// Result of [`analyze_silence`].
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SilenceAnalysis {
    /// Seconds of silence at the start.
    pub leading_silence: f32,
    /// Seconds of silence at the end.
    pub trailing_silence: f32,
    /// Silent regions inside the sample (≥ 100 ms).
    pub internal_silence: Vec<SilenceRegion>,
}

/// RMS threshold below which audio counts as silent.
pub const SILENCE_THRESHOLD_DB: f32 = -60.0;
/// Window length of the RMS measurement.
pub const SILENCE_WINDOW_SECS: f32 = 0.01;
/// Minimum length of internal silent regions.
pub const MIN_INTERNAL_SILENCE_SECS: f32 = 0.1;

/// Finds leading, trailing and internal silence.
pub fn analyze_silence(samples: &[f32], sample_rate: u32) -> SilenceAnalysis {
    let win = ((SILENCE_WINDOW_SECS * sample_rate as f32) as usize).max(1);
    let threshold = db_to_gain(SILENCE_THRESHOLD_DB);
    let silent: Vec<bool> = samples
        .chunks(win)
        .map(|c| (c.iter().map(|s| s * s).sum::<f32>() / c.len() as f32).sqrt() < threshold)
        .collect();
    let secs = |windows: usize| ((windows * win).min(samples.len())) as f32 / sample_rate as f32;
    let total = samples.len() as f32 / sample_rate as f32;
    let lead = silent.iter().take_while(|s| **s).count();
    if lead == silent.len() {
        return SilenceAnalysis {
            leading_silence: total,
            trailing_silence: total,
            internal_silence: Vec::new(),
        };
    }
    let trail = silent.iter().rev().take_while(|s| **s).count();
    let mut internal = Vec::new();
    let mut i = lead;
    let end = silent.len() - trail;
    while i < end {
        if silent[i] {
            let start = i;
            while i < end && silent[i] {
                i += 1;
            }
            if secs(i) - secs(start) >= MIN_INTERNAL_SILENCE_SECS {
                internal.push(SilenceRegion {
                    start_seconds: secs(start),
                    end_seconds: secs(i),
                });
            }
        } else {
            i += 1;
        }
    }
    SilenceAnalysis {
        leading_silence: secs(lead),
        trailing_silence: total - secs(end),
        internal_silence: internal,
    }
}
