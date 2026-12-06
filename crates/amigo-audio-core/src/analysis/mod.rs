//! Audio analysis (beat, onset, loop, silence) and visualisation helpers.
//!
//! Classic DSP only (no ML). FFTs use rustfft's *scalar* planner and all
//! computation is single-threaded, so results are identical on every
//! platform (hash-tested in `tests/determinism.rs`).

mod beats;
mod flux;
mod levels;
mod loops;
mod onsets;
mod silence;
mod spectrogram;

pub use beats::{BeatAnalysis, BeatMarker, MAX_BPM, MIN_BPM, analyze_beats};
pub use levels::{BANDS, BandEnergies, LevelAnalysis, LevelWindow, analyze_levels, band_energies};
pub use loops::{LoopMethod, LoopPointPair, LoopPointSuggestions, suggest_loop_points};
pub use onsets::{MIN_ONSET_DISTANCE_SECS, OnsetAnalysis, OnsetMarker, analyze_onsets};
pub use silence::{
    MIN_INTERNAL_SILENCE_SECS, SILENCE_THRESHOLD_DB, SilenceAnalysis, SilenceRegion,
    analyze_silence,
};
pub use spectrogram::{Spectrogram, spectrogram};

use serde::{Deserialize, Serialize};

/// All four analyses at once (as run on sample import).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FullAnalysis {
    /// Tempo and beats.
    pub beats: BeatAnalysis,
    /// Onsets.
    pub onsets: OnsetAnalysis,
    /// Loop suggestions (beat-aligned when the tempo is confident).
    pub loops: LoopPointSuggestions,
    /// Silence.
    pub silence: SilenceAnalysis,
}

/// Runs every analysis on a mono signal.
pub fn analyze_all(samples: &[f32], sample_rate: u32) -> FullAnalysis {
    let beats = analyze_beats(samples, sample_rate);
    let bpm = (beats.confidence >= 0.5).then_some(beats.bpm);
    FullAnalysis {
        onsets: analyze_onsets(samples, sample_rate),
        loops: suggest_loop_points(samples, sample_rate, bpm),
        silence: analyze_silence(samples, sample_rate),
        beats,
    }
}

/// Slice boundaries (seconds) for "slice at onsets/beats": each slice runs
/// from one point to the next (or the end).
pub fn slice_ranges(points: &[f32], duration: f32) -> Vec<(f32, f32)> {
    let mut sorted: Vec<f32> = points
        .iter()
        .copied()
        .filter(|t| *t >= 0.0 && *t < duration)
        .collect();
    sorted.sort_by(f32::total_cmp);
    sorted.dedup();
    sorted
        .iter()
        .enumerate()
        .map(|(i, &t)| (t, sorted.get(i + 1).copied().unwrap_or(duration)))
        .filter(|(a, b)| b - a > 0.005)
        .collect()
}
