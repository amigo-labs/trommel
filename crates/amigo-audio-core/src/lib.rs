//! `amigo-audio-core` — DSP and voice runtime for amigo-trommel.
//!
//! The crate is a pure audio engine: it knows nothing about Strudel,
//! TypeScript or UI. Hosts (the JS runtime via WASM, the Tauri app, the
//! amigo-engine and `amigo-trommel-build`) load samples and voice
//! definitions, trigger voices and pull interleaved stereo audio out of
//! [`AudioEngine::process`].
//!
//! All transcendental math goes through [`math`] (backed by the pure-Rust
//! `libm` crate) so that [`render::render_deterministic`] produces
//! bit-identical output on every platform.

pub mod api;
mod engine;
mod error;
pub mod math;
pub mod mixer;
pub mod note;
pub mod render;
pub mod sample;
pub mod voice;

pub use engine::{AudioEngine, DEFAULT_BLOCK_SIZE};
pub use error::{EngineError, Result};
pub use mixer::{Mixer, TrackId};
pub use note::NoteName;
pub use sample::Sample;
pub use voice::{
    InstanceId, ParamValue, PolyphonyConfig, SampleSource, StealingStrategy, VoiceDefinition,
    VoiceId, VoiceParams, VoiceSource,
};

/// Number of output channels. The engine always renders interleaved stereo.
pub const CHANNELS: usize = 2;
