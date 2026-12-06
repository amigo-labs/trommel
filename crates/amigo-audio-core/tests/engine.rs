//! Behavioural tests of the public engine API.

use amigo_audio_core::{
    AudioEngine, EngineError, PolyphonyConfig, Sample, StealingStrategy, VoiceDefinition,
    VoiceParams, VoiceSource,
};

const RATE: u32 = 1_000;
const CENTRE: f32 = core::f32::consts::FRAC_1_SQRT_2;

fn constant(len: usize) -> Sample {
    Sample::mono(vec![1.0; len], RATE).unwrap()
}

fn engine_with(voice: &str, sample: Sample, def: VoiceDefinition) -> AudioEngine {
    let mut e = AudioEngine::new(RATE, 16);
    e.load_sample(def.sample_key().to_owned(), sample);
    e.load_voice(voice, def).unwrap();
    e
}

fn render(e: &mut AudioEngine, frames: usize) -> Vec<f32> {
    let mut out = vec![0.0; frames * 2];
    e.process(&mut out);
    out
}

#[test]
fn trigger_renders_sample_with_velocity_and_pan() {
    let mut e = engine_with("one", constant(8), VoiceDefinition::from_sample("one.wav"));
    e.trigger("one", VoiceParams::default().with_velocity(0.5))
        .unwrap();
    let out = render(&mut e, 10);
    for frame in out.chunks(2).take(8) {
        assert!((frame[0] - 0.5 * CENTRE).abs() < 1e-6);
        assert!((frame[1] - 0.5 * CENTRE).abs() < 1e-6);
    }
    assert_eq!(&out[16..], &[0.0; 4]);
    assert_eq!(e.active_instances(), 0);

    e.trigger("one", VoiceParams::default().with_pan(1.0))
        .unwrap();
    let out = render(&mut e, 1);
    assert!(out[0].abs() < 1e-6);
    assert!((out[1] - 1.0).abs() < 1e-6);
}

#[test]
fn unknown_voice_and_missing_sample() {
    let mut e = AudioEngine::new(RATE, 16);
    assert_eq!(
        e.trigger("nope", VoiceParams::default()),
        Err(EngineError::UnknownVoice("nope".into()))
    );
    assert_eq!(
        e.load_voice("v", VoiceDefinition::from_sample("missing.wav")),
        Err(EngineError::MissingSample("missing.wav".into()))
    );
}

#[test]
fn mono_retrigger_cuts_previous_instance() {
    let mut e = engine_with("m", constant(1_000), VoiceDefinition::from_sample("m.wav"));
    let first = e.trigger("m", VoiceParams::default()).unwrap();
    render(&mut e, 5);
    let second = e.trigger("m", VoiceParams::default()).unwrap();
    assert_ne!(first, second);
    // Stop fade is 2 ms = 2 frames at 1 kHz.
    render(&mut e, 5);
    assert_eq!(e.active_instances(), 1);
    assert_eq!(e.voice_manager().iter().next().unwrap().id(), second);
}

#[test]
fn poly_limit_steals_oldest() {
    let mut def = VoiceDefinition::from_sample("p.wav");
    def.polyphony = PolyphonyConfig::Poly {
        voices: 2,
        stealing: StealingStrategy::Oldest,
    };
    let mut e = engine_with("p", constant(1_000), def);
    let a = e.trigger("p", VoiceParams::default()).unwrap();
    let b = e.trigger("p", VoiceParams::default()).unwrap();
    let c = e.trigger("p", VoiceParams::default()).unwrap();
    render(&mut e, 10);
    let alive: Vec<_> = e.voice_manager().iter().map(|i| i.id()).collect();
    assert_eq!(alive, vec![b, c]);
    assert!(!alive.contains(&a));
}

#[test]
fn poly_similar_steals_closest_pitch() {
    let mut def = VoiceDefinition::from_sample("p.wav");
    def.polyphony = PolyphonyConfig::Poly {
        voices: 2,
        stealing: StealingStrategy::Similar,
    };
    let mut e = engine_with("p", constant(1_000), def);
    let low = e
        .trigger("p", VoiceParams::default().with_pitch(-12.0))
        .unwrap();
    let high = e
        .trigger("p", VoiceParams::default().with_pitch(12.0))
        .unwrap();
    e.trigger("p", VoiceParams::default().with_pitch(10.0))
        .unwrap();
    render(&mut e, 10);
    let alive: Vec<_> = e.voice_manager().iter().map(|i| i.id()).collect();
    assert!(alive.contains(&low));
    assert!(!alive.contains(&high));
}

#[test]
fn scheduled_trigger_is_sample_accurate_across_blocks() {
    let impulse = Sample::mono(vec![1.0], RATE).unwrap();
    let mut e = engine_with("i", impulse, VoiceDefinition::from_sample("i.wav"));
    e.schedule_trigger(37, "i", VoiceParams::default()).unwrap();
    e.schedule_trigger(5, "i", VoiceParams::default()).unwrap();
    let out = render(&mut e, 64);
    let hits: Vec<usize> = out
        .chunks(2)
        .enumerate()
        .filter(|(_, f)| f[0] != 0.0)
        .map(|(i, _)| i)
        .collect();
    assert_eq!(hits, vec![5, 37]);
    assert_eq!(e.current_frame(), 64);
}

#[test]
fn release_fades_loops_but_not_one_shots() {
    let mut looped = VoiceDefinition::from_sample("l.wav");
    let VoiceSource::Sample(src) = &mut looped.source;
    src.looping = true;
    let mut e = engine_with("l", constant(10), looped);
    e.load_voice("o", VoiceDefinition::from_sample("l.wav"))
        .unwrap();
    let mut poly = VoiceDefinition::from_sample("l.wav");
    poly.polyphony = PolyphonyConfig::Poly {
        voices: 4,
        stealing: StealingStrategy::Oldest,
    };
    let l = e.trigger("l", VoiceParams::default()).unwrap();
    let o = e.trigger("o", VoiceParams::default()).unwrap();
    render(&mut e, 3);
    e.release(l);
    e.release(o);
    render(&mut e, 6);
    let alive: Vec<_> = e.voice_manager().iter().map(|i| i.id()).collect();
    assert_eq!(alive, vec![o]);
    // The loop never ends on its own.
    let l2 = e.trigger("l", VoiceParams::default()).unwrap();
    render(&mut e, 100);
    assert!(e.voice_manager().get(l2).is_some());
}

#[test]
fn mute_and_solo_tracks() {
    let mut e = engine_with("a", constant(100), VoiceDefinition::from_sample("a.wav"));
    e.load_voice("b", VoiceDefinition::from_sample("a.wav"))
        .unwrap();
    e.trigger("a", VoiceParams::default()).unwrap();
    e.trigger("b", VoiceParams::default()).unwrap();
    let both = render(&mut e, 1)[0];
    assert!((both - 2.0 * CENTRE).abs() < 1e-6);
    e.set_track_mute("a", true);
    assert!((render(&mut e, 1)[0] - CENTRE).abs() < 1e-6);
    e.set_track_mute("a", false);
    e.set_track_solo("a", true);
    e.set_track_gain("a", 0.5);
    assert!((render(&mut e, 1)[0] - 0.5 * CENTRE).abs() < 1e-6);
}

#[test]
fn reloading_voice_keeps_sounding_instances() {
    let mut e = engine_with("v", constant(100), VoiceDefinition::from_sample("v.wav"));
    e.trigger("v", VoiceParams::default()).unwrap();
    e.load_sample("quiet.wav", Sample::mono(vec![0.25; 100], RATE).unwrap());
    e.load_voice("v", VoiceDefinition::from_sample("quiet.wav"))
        .unwrap();
    assert!((render(&mut e, 1)[0] - CENTRE).abs() < 1e-6);
}

#[test]
fn large_buffers_are_split_into_blocks() {
    let mut e = engine_with("v", constant(1_000), VoiceDefinition::from_sample("v.wav"));
    e.trigger("v", VoiceParams::default()).unwrap();
    let out = render(&mut e, 1_000);
    assert!(out.iter().all(|s| (s - CENTRE).abs() < 1e-6));
}

#[test]
fn caller_ids_and_set_param() {
    let mut e = engine_with("v", constant(100), VoiceDefinition::from_sample("v.wav"));
    e.trigger_with_id("v", VoiceParams::default(), 42).unwrap();
    e.set_instance_param(42, "velocity", 0.5.into());
    assert!((render(&mut e, 1)[0] - 0.5 * CENTRE).abs() < 1e-6);
    // Internally allocated ids never collide with caller ids.
    assert!(e.trigger("v", VoiceParams::default()).unwrap() > 42);
}

#[test]
fn json_entry_points() {
    let mut e = AudioEngine::new(RATE, 16);
    let wav = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/kick-808.wav"
    ))
    .unwrap();
    e.load_sample_bytes("kick-808.wav", &wav).unwrap();
    e.load_voice_json(
        "kick",
        r#"{"source":{"kind":"sample","file":"kick-808.wav"},"polyphony":"mono"}"#,
    )
    .unwrap();
    e.trigger(
        "kick",
        VoiceParams::from_json(r#"{"velocity":0.8}"#).unwrap(),
    )
    .unwrap();
    let out = render(&mut e, 200);
    assert!(out.iter().any(|s| s.abs() > 0.01));
}
