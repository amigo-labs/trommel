//! Regenerates the test fixtures in `tests/fixtures/`.
//!
//! `cargo run -p amigo-audio-core --example gen_fixtures`
//!
//! The fixtures are committed; this generator only documents how they were
//! made. It uses `libm` so the output is identical on every platform.

use amigo_audio_core::sample::{WavBitDepth, write_wav};

const RATE: u32 = 44_100;

/// A synthetic 808-style kick: decaying sine with a falling pitch.
fn kick() -> Vec<f32> {
    let frames = (RATE as f32 * 0.5) as usize;
    let mut phase = 0.0f32;
    (0..frames)
        .map(|i| {
            let t = i as f32 / RATE as f32;
            let freq = 50.0 + 120.0 * libm::expf(-t * 30.0);
            phase += freq / RATE as f32;
            let amp = libm::expf(-t * 7.0);
            libm::sinf(phase * core::f32::consts::TAU) * amp * 0.9
        })
        .collect()
}

/// A short noise burst snare (deterministic LCG noise), stereo.
fn snare() -> Vec<f32> {
    let frames = (RATE as f32 * 0.25) as usize;
    let mut seed: u32 = 0x1234_5678;
    let mut out = Vec::with_capacity(frames * 2);
    for i in 0..frames {
        let t = i as f32 / RATE as f32;
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let noise = (seed >> 9) as f32 / (1u32 << 23) as f32 * 2.0 - 1.0;
        let amp = libm::expf(-t * 18.0) * 0.6;
        out.push(noise * amp);
        out.push(noise * amp * 0.8);
    }
    out
}

fn main() {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures");
    write_wav(
        format!("{dir}/kick-808.wav"),
        &kick(),
        1,
        RATE,
        WavBitDepth::Int16,
    )
    .unwrap();
    write_wav(
        format!("{dir}/snare.wav"),
        &snare(),
        2,
        RATE,
        WavBitDepth::Int16,
    )
    .unwrap();
    println!("fixtures written to {dir}");
}
