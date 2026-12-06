//! Cross-platform determinism: rendering known voices and events must
//! produce bit-identical output on every platform. CI runs this on Linux,
//! Windows and macOS. A hash mismatch fails the build.
//!
//! To update the reference after an intentional DSP change, run
//! `TROMMEL_BLESS=1 cargo test -p amigo-audio-core --test determinism`
//! and commit the new `tests/fixtures/expected_*_hash.txt`.

use amigo_audio_core::render::{RenderEvent, render_deterministic};
use amigo_audio_core::sample::decode_file;
use amigo_audio_core::{
    AudioEngine, PolyphonyConfig, StealingStrategy, VoiceDefinition, VoiceParams,
};
use sha2::{Digest, Sha256};

const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures");

fn hash(samples: &[f32]) -> String {
    let mut hasher = Sha256::new();
    for s in samples {
        hasher.update(s.to_le_bytes());
    }
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn check(name: &str, samples: &[f32]) {
    let path = format!("{FIXTURES}/expected_{name}_hash.txt");
    let actual = hash(samples);
    if std::env::var_os("TROMMEL_BLESS").is_some() {
        std::fs::write(&path, format!("{actual}\n")).unwrap();
        return;
    }
    let expected = std::fs::read_to_string(&path)
        .unwrap_or_else(|_| panic!("missing {path}; run with TROMMEL_BLESS=1"));
    assert_eq!(actual, expected.trim(), "render hash mismatch for `{name}`");
}

fn engine(sample_rate: u32) -> AudioEngine {
    let mut e = AudioEngine::new(sample_rate, 128);
    e.load_sample(
        "kick-808.wav",
        decode_file(format!("{FIXTURES}/kick-808.wav")).unwrap(),
    );
    e.load_sample(
        "snare.wav",
        decode_file(format!("{FIXTURES}/snare.wav")).unwrap(),
    );
    e.load_voice("kick", VoiceDefinition::from_sample("kick-808.wav"))
        .unwrap();
    let mut snare = VoiceDefinition::from_sample("snare.wav");
    snare.polyphony = PolyphonyConfig::Poly {
        voices: 4,
        stealing: StealingStrategy::Oldest,
    };
    e.load_voice("snare", snare).unwrap();
    e
}

fn event(time: f64, voice: &str, params: VoiceParams) -> RenderEvent {
    RenderEvent {
        time,
        voice: voice.into(),
        params,
        duration: None,
    }
}

#[test]
fn render_voice_kick() {
    let mut e = engine(48_000);
    let out = render_deterministic(
        &mut e,
        &[event(
            0.0,
            "kick",
            VoiceParams::default().with_velocity(0.9),
        )],
        0.6,
    )
    .unwrap();
    check("kick", &out);
}

#[test]
fn render_pattern() {
    let mut e = engine(44_100);
    let mut events = Vec::new();
    for beat in 0..8 {
        let t = f64::from(beat) * 0.25;
        events.push(event(t, "kick", VoiceParams::default().with_pitch(-2.0)));
        if beat % 2 == 1 {
            events.push(event(
                t,
                "snare",
                VoiceParams::default().with_velocity(0.7).with_pan(0.3),
            ));
        }
        events.push(event(
            t + 0.125,
            "snare",
            VoiceParams::default()
                .with_velocity(0.2)
                .with_pan(-0.6)
                .with_pitch(7.0),
        ));
    }
    let out = render_deterministic(&mut e, &events, 2.5).unwrap();
    check("pattern", &out);
}

#[test]
fn render_twice_is_identical() {
    let events = [event(0.01, "kick", VoiceParams::default())];
    let a = render_deterministic(&mut engine(48_000), &events, 0.2).unwrap();
    let b = render_deterministic(&mut engine(48_000), &events, 0.2).unwrap();
    assert_eq!(hash(&a), hash(&b));
}
