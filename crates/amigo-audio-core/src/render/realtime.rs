//! Realtime rendering.

use crate::AudioEngine;

/// Renders one realtime block (interleaved stereo) — called per render
/// quantum by the AudioWorklet / cpal callback.
///
/// Phase 1 uses the same scalar DSP as the deterministic path; platform
/// optimisations (SIMD, parallel FX) are allowed here later.
#[inline]
pub fn render_realtime(engine: &mut AudioEngine, output: &mut [f32]) {
    engine.process(output);
}
