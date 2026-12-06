//! Cross-platform determinism: rendering known voices and events must
//! produce bit-identical output on every platform. CI runs this on Linux,
//! Windows and macOS. A hash mismatch fails the build.
//!
//! To update the reference after an intentional DSP change, run
//! `TROMMEL_BLESS=1 cargo test -p amigo-audio-core --test determinism`
//! and commit the new `tests/fixtures/expected_*_hash.txt`.

use amigo_audio_core::MixerConfig;
use amigo_audio_core::render::{RenderEvent, render_deterministic};
use amigo_audio_core::sample::{Interpolation, decode_file};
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

/// Every DSP building block in one render: envelopes, LFOs (incl. random),
/// filter with drive, all voice FX, bindings, busses, sends, master
/// limiter and sinc resampling.
#[test]
fn render_full_chain() {
    let mut e = engine(48_000);
    e.set_interpolation(Interpolation::Sinc);
    e.set_tempo(132.0);
    let lead = VoiceDefinition::from_json(
        r#"{
        "source": {"kind":"sample","file":"kick-808.wav","loop":true,"loopStart":0.05,"loopEnd":0.3,"detune":-7},
        "modulation": [
            {"kind":"envelope","target":"amp","attack":0.01,"decay":0.2,"sustain":0.6,"release":0.3,"curve":"exp"},
            {"kind":"envelope","target":"pitch","attack":0,"decay":0.08,"sustain":0,"release":0,"amount":0.5,"curve":"log"},
            {"kind":"lfo","target":"filter.cutoff","waveform":"triangle","rate":0.5,"amount":2,"sync":"tempo"},
            {"kind":"lfo","target":"pan","waveform":"random","rate":6,"amount":0.5},
            {"kind":"lfo","target":"fx.delay.mix","waveform":"sine","rate":3,"amount":0.1}
        ],
        "filter": {"type":"lowpass","cutoff":1200,"resonance":0.6,"drive":0.4},
        "fx": [
            {"kind":"distortion","type":"foldback","drive":0.3,"mix":0.5},
            {"kind":"eq3","low":4,"mid":-2,"high":3},
            {"kind":"chorus","rate":0.8,"depth":0.6,"mix":0.4},
            {"kind":"bitcrusher","bits":10,"sampleRate":22050,"mix":0.3},
            {"kind":"delay","time":"3/16","feedback":0.4,"mix":0.25,"pingPong":true},
            {"kind":"reverb","type":"spring","size":0.4,"decay":0.8,"mix":0.2}
        ],
        "externalParams": ["intensity"],
        "paramBindings": {"intensity": {"type":"continuous","range":[0,1],
            "bindings":[{"target":"filter.cutoff","map":{"from":[0,1],"to":[400,3000]}}]}},
        "polyphony": {"poly": 3, "stealing": "quietest"}
    }"#,
    )
    .unwrap();
    e.load_voice("lead", lead).unwrap();
    let mixer: MixerConfig = serde_json::from_str(
        r#"{"tracks":{"lead":{"gain":0.8,"sends":{"verb":0.3}},
                      "kick":{"fx":[{"kind":"compressor","threshold":-24,"ratio":6}]}},
            "busses":{"verb":{"fx":[{"kind":"reverb","type":"hall","mix":1}]}},
            "master":{"gain":1.5,"fx":[{"kind":"limiter","ceiling":-0.5}]}}"#,
    )
    .unwrap();
    e.mixer_mut().apply_config(&mixer).unwrap();
    let mut events = Vec::new();
    for (i, pitch) in [0.0f32, 3.0, 7.0, 12.0, 5.0].iter().enumerate() {
        let mut params = VoiceParams::default().with_pitch(*pitch).with_velocity(0.8);
        params
            .external
            .insert("intensity".into(), (i as f32 / 4.0).into());
        events.push(RenderEvent {
            time: i as f64 * 0.3,
            voice: "lead".into(),
            params,
            duration: Some(0.45),
        });
        events.push(event(i as f64 * 0.3, "kick", VoiceParams::default()));
    }
    let out = render_deterministic(&mut e, &events, 2.5).unwrap();
    assert!(out.iter().all(|s| s.is_finite()));
    check("full_chain", &out);
}

/// Analysis results (serialized) must match bit for bit as well.
#[test]
fn analyze_sample() {
    let mut e = engine(44_100);
    let events: Vec<RenderEvent> = (0..16)
        .map(|i| {
            event(
                f64::from(i) * 0.25,
                if i % 2 == 0 { "kick" } else { "snare" },
                VoiceParams::default(),
            )
        })
        .collect();
    let out = render_deterministic(&mut e, &events, 4.0).unwrap();
    let mono: Vec<f32> = out.chunks(2).map(|f| (f[0] + f[1]) * 0.5).collect();
    let analysis = amigo_audio_core::analysis::analyze_all(&mono, 44_100);
    assert!((analysis.beats.bpm - 240.0).abs() < 2.0 || (analysis.beats.bpm - 120.0).abs() < 2.0);
    let json = serde_json::to_string(&analysis).unwrap();
    let bytes: Vec<f32> = json.bytes().map(f32::from).collect();
    check("analysis", &bytes);
}

#[test]
fn render_twice_is_identical() {
    let events = [event(0.01, "kick", VoiceParams::default())];
    let a = render_deterministic(&mut engine(48_000), &events, 0.2).unwrap();
    let b = render_deterministic(&mut engine(48_000), &events, 0.2).unwrap();
    assert_eq!(hash(&a), hash(&b));
}
