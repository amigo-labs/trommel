//! Bindings for external consumers.
//!
//! * Native consumers (amigo-engine, Tauri, `amigo-trommel-build`) use the
//!   Rust API re-exported at the crate root directly — no JSON roundtrip.
//! * The browser uses the `wasm` feature (`wasm-bindgen`).

#[cfg(feature = "wasm")]
pub mod wasm;
