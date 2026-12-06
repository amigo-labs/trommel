//! The two render paths.
//!
//! * [`render_deterministic`] — CI / pre-render. Single-threaded, all events
//!   sample-accurate, bit-identical on every platform (verified by the hash
//!   tests in `tests/determinism.rs`).
//! * [`render_realtime`] — runtime path used by the AudioWorklet, the Tauri
//!   app and the engine. It may use platform-specific optimisations.
//!
//! Both paths share the same DSP building blocks.

mod deterministic;
mod realtime;

pub use deterministic::{RenderEvent, render_deterministic, time_to_frame};
pub use realtime::render_realtime;
