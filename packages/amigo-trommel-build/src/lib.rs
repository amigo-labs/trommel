//! `amigo-trommel-build`: builds amigo-trommel projects into `.trommel`
//! bundles for the Amigo Engine.
//!
//! Pipeline: TypeScript (swc_core) → evaluation in embedded QuickJS-NG
//! (rquickjs) → voice JSON, sample copies, static patterns pre-rendered with
//! `amigo-audio-core::render_deterministic`, dynamic patterns as JS →
//! `manifest.json`.

pub mod bundle;
pub mod compile;
pub mod error;
pub mod marker;
pub mod project;
pub mod render;
pub mod watch;

pub use error::{BuildError, Result};
