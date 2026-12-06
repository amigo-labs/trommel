//! Audio analysis (beat, onset, loop, silence) and visualisation helpers.
//!
//! FFTs use rustfft's *scalar* planner so results are identical on every
//! platform.

mod spectrogram;

pub use spectrogram::{Spectrogram, spectrogram};
