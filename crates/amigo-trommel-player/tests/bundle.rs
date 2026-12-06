//! Plays a freshly built demo bundle.

use std::path::{Path, PathBuf};

use amigo_trommel_build::bundle::{BuildOptions, build};
use amigo_trommel_build::project::{Project, StrategyOverride};
use amigo_trommel_player::{AudioBundle, PatternKind};

const SR: u32 = 48_000;

fn demo_bundle(name: &str) -> PathBuf {
    let out = std::env::temp_dir().join(format!("trommel-player-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&out);
    let demo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples/demo.trommel");
    let project = Project::load(&demo, StrategyOverride::default(), None).unwrap();
    build(
        &project,
        &BuildOptions {
            output: out.clone(),
            sample_rate: SR,
            verbose: false,
        },
    )
    .unwrap()
    .bundle
}

fn render(audio: &mut AudioBundle, secs: f64) -> Vec<f32> {
    let mut all = Vec::new();
    let mut block = vec![0.0f32; 256 * 2];
    for _ in 0..((secs * f64::from(SR)) as usize / 256) {
        audio.process(&mut block).unwrap();
        all.extend_from_slice(&block);
    }
    all
}

fn peak(buf: &[f32]) -> f32 {
    buf.iter().fold(0.0f32, |m, s| m.max(s.abs()))
}

#[test]
fn loads_manifest_and_plays_voices() {
    let mut audio = AudioBundle::load(demo_bundle("voices"), SR, 256).unwrap();
    assert_eq!(audio.bundle().name, "demo");
    assert!(audio.bundle().voices.contains_key("kick"));
    assert!(matches!(
        audio.bundle().patterns["intro"].kind,
        PatternKind::Static { .. }
    ));
    assert!(matches!(
        audio.bundle().patterns["combat-beat"].kind,
        PatternKind::Dynamic { .. }
    ));
    audio.play("kick").unwrap();
    audio
        .play_with("snare", &[("velocity", 0.5.into()), ("pan", (-1.0).into())])
        .unwrap();
    assert!(peak(&render(&mut audio, 0.1)) > 0.1);
    assert!(audio.play("nope").is_err());
}

#[test]
fn static_pattern_loops() {
    let mut audio = AudioBundle::load(demo_bundle("static"), SR, 256).unwrap();
    let PatternKind::Static { duration, .. } = audio.bundle().patterns["intro"].kind.clone() else {
        panic!()
    };
    audio.start_pattern("intro").unwrap();
    let out = render(&mut audio, duration + 0.5);
    // The loop restarts: the first beat appears again after `duration`.
    let at = |t: f64| {
        peak(&out[(t * f64::from(SR)) as usize * 2..((t + 0.05) * f64::from(SR)) as usize * 2])
    };
    assert!(at(0.0) > 0.1);
    assert!(at(duration) > 0.1);
    audio.stop_pattern("intro");
    assert!(!audio.is_playing("intro"));
    let tail = render(&mut audio, 0.1);
    assert!(peak(&tail[2_000..]) < 1e-6);
}

#[test]
fn dynamic_pattern_is_scheduled_from_quickjs() {
    let mut audio = AudioBundle::load(demo_bundle("dynamic"), SR, 256).unwrap();
    audio.start_pattern("combat-beat").unwrap();
    let out = render(&mut audio, 2.0);
    // combat-beat: kick on every quarter at 128 BPM (0.46875 s).
    let quarter = 60.0 / 128.0;
    for k in 0..4 {
        let t = k as f64 * quarter;
        let i = (t * f64::from(SR)) as usize * 2;
        assert!(peak(&out[i..i + 2_000]) > 0.05, "no kick at {t}");
    }
    audio.stop_pattern("combat-beat");
}

#[test]
fn native_bridge_drives_the_engine_from_js() {
    let mut audio = AudioBundle::load(demo_bundle("bridge"), SR, 256).unwrap();
    let out = audio
        .eval_js(
            "import { NativeAudioEngine } from '@amigo/trommel';\n\
             const engine = new NativeAudioEngine();\n\
             engine.setTempo(100);\n\
             const id = engine.trigger('snare', { velocity: 0.9 });\n\
             engine.release(id);\n\
             export const out = JSON.stringify({ id, rate: engine.sampleRate, t: engine.currentTime });",
        )
        .unwrap();
    let v: serde_json::Value = serde_json::from_str(&out).unwrap();
    assert_eq!(v["rate"], SR);
    assert!(v["id"].as_f64().unwrap() >= 1.0);
    assert!(peak(&render(&mut audio, 0.1)) > 0.1);
    assert_eq!(audio.engine().tempo(), 100.0);
    let err = audio.eval_js("export const out = String(__trommel_native__.loadVoice('x', '{}'));");
    assert!(err.is_err());
}
