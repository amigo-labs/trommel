//! Performance targets from CLAUDE.md, measured with `std::time` (no extra
//! dependencies): `cargo bench -p amigo-audio-core`.
//!
//! * voice trigger latency < 1 ms
//! * 256 voices in realtime (44.1 kHz, buffer 128) without dropouts
//! * analysis of a 30 s sample < 1 s
//!
//! Exits non-zero when a target is missed.

use std::time::Instant;

use amigo_audio_core::analysis::analyze_all;
use amigo_audio_core::{
    AudioEngine, PolyphonyConfig, Sample, StealingStrategy, VoiceDefinition, VoiceParams,
};

const SR: u32 = 44_100;
const BLOCK: usize = 128;

fn tone(secs: f32) -> Sample {
    let n = (secs * SR as f32) as usize;
    Sample::mono(
        (0..n).map(|i| ((i as f32) * 0.05).sin() * 0.3).collect(),
        SR,
    )
    .unwrap()
}

fn voice(fx: bool) -> VoiceDefinition {
    let mut json = String::from(
        r#"{"source":{"kind":"sample","file":"tone.wav","loop":true},
            "modulation":[{"kind":"envelope","target":"amp","attack":0.01,"decay":0.2,"sustain":0.7,"release":0.3},
                          {"kind":"lfo","target":"filter.cutoff","waveform":"sine","rate":3,"amount":1}],
            "filter":{"type":"lowpass","cutoff":2000,"resonance":0.3}"#,
    );
    if fx {
        json.push_str(
            r#","fx":[{"kind":"distortion","drive":0.2},{"kind":"eq3","low":2,"mid":0,"high":-2}]"#,
        );
    }
    json.push('}');
    let mut def = VoiceDefinition::from_json(&json).unwrap();
    def.polyphony = PolyphonyConfig::Poly {
        voices: 256,
        stealing: StealingStrategy::Oldest,
    };
    def
}

fn engine(fx: bool) -> AudioEngine {
    let mut e = AudioEngine::new(SR, BLOCK);
    e.load_sample("tone.wav", tone(2.0));
    e.load_voice("v", voice(fx)).unwrap();
    e
}

fn main() {
    let mut failed = false;
    let mut check = |name: &str, ok: bool, detail: String| {
        println!("{} {name}: {detail}", if ok { "ok  " } else { "FAIL" });
        failed |= !ok;
    };

    // 1. Trigger latency (time spent in `trigger`).
    let mut e = engine(true);
    let n = 2_000;
    let t = Instant::now();
    for i in 0..n {
        let id = e
            .trigger("v", VoiceParams::default().with_pitch((i % 24) as f32))
            .unwrap();
        e.stop(id);
        if i % 200 == 0 {
            let mut buf = [0.0f32; BLOCK * 2];
            e.process(&mut buf);
        }
    }
    let per = t.elapsed().as_secs_f64() / f64::from(n) * 1e3;
    check(
        "voice trigger latency",
        per < 1.0,
        format!("{per:.4} ms per trigger"),
    );

    // 2. 256 simultaneous voices, realtime budget per 128-frame block.
    for (label, fx) in [
        ("256 voices (filter + mod)", false),
        ("256 voices (filter + mod + 2 fx)", true),
    ] {
        let mut e = engine(fx);
        for i in 0..256 {
            e.trigger(
                "v",
                VoiceParams::default()
                    .with_pitch((i % 24) as f32 - 12.0)
                    .with_velocity(0.1),
            )
            .unwrap();
        }
        let blocks = 1_000;
        let mut buf = [0.0f32; BLOCK * 2];
        let t = Instant::now();
        for _ in 0..blocks {
            e.process(&mut buf);
        }
        let spent = t.elapsed().as_secs_f64() / f64::from(blocks);
        let budget = BLOCK as f64 / f64::from(SR);
        let load = spent / budget * 100.0;
        check(
            label,
            e.active_instances() == 256 && load < 100.0,
            format!(
                "{:.3} ms per block, {load:.1} % of the {:.3} ms budget, {} voices",
                spent * 1e3,
                budget * 1e3,
                e.active_instances()
            ),
        );
    }

    // 3. Analysis of 30 s.
    let mut seed = 1u32;
    let x: Vec<f32> = (0..30 * SR as usize)
        .map(|i| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let beat = i % (SR as usize / 2) < 800;
            if beat {
                (seed >> 9) as f32 / (1u32 << 23) as f32 - 1.0
            } else {
                0.0
            }
        })
        .collect();
    let t = Instant::now();
    let a = analyze_all(&x, SR);
    let secs = t.elapsed().as_secs_f64();
    check(
        "analysis of 30 s",
        secs < 1.0,
        format!("{secs:.3} s (bpm {:.1})", a.beats.bpm),
    );

    if failed {
        std::process::exit(1);
    }
}
