//! Integration tests of modulation, filter, FX and parameter bindings.

use amigo_audio_core::filter::{FilterConfig, FilterType};
use amigo_audio_core::fx::{DelayTime, FxConfig};
use amigo_audio_core::modulation::{
    EnvelopeConfig, EnvelopeCurve, LfoConfig, LfoSync, LfoWaveform, ModulationSlot,
};
use amigo_audio_core::{
    AudioEngine, MixerConfig, ParamValue, Sample, VoiceDefinition, VoiceParams,
};

const RATE: u32 = 48_000;

fn constant(secs: f32) -> Sample {
    Sample::mono(vec![0.5; (secs * RATE as f32) as usize], RATE).unwrap()
}

fn engine(def: VoiceDefinition) -> AudioEngine {
    let mut e = AudioEngine::new(RATE, 128);
    e.load_sample(def.sample_key().to_owned(), constant(1.0));
    e.load_voice("v", def).unwrap();
    e
}

fn render(e: &mut AudioEngine, secs: f32) -> Vec<f32> {
    let mut out = vec![0.0; (secs * RATE as f32) as usize * 2];
    e.process(&mut out);
    out
}

fn left(buf: &[f32], at_secs: f32) -> f32 {
    buf[(at_secs * RATE as f32) as usize * 2]
}

fn env(target: &str, a: f32, d: f32, s: f32, r: f32, amount: f32) -> ModulationSlot {
    ModulationSlot::Envelope(EnvelopeConfig {
        target: target.into(),
        attack: a,
        decay: d,
        sustain: s,
        release: r,
        amount,
        curve: EnvelopeCurve::Linear,
    })
}

#[test]
fn amp_envelope_shapes_and_ends_the_voice() {
    let mut def = VoiceDefinition::from_sample("s.wav");
    def.modulation = vec![env("amp", 0.1, 0.1, 0.5, 0.1, 1.0)];
    let mut e = engine(def);
    let id = e.trigger("v", VoiceParams::default()).unwrap();
    let out = render(&mut e, 0.4);
    let centre = core::f32::consts::FRAC_1_SQRT_2 * 0.5;
    assert!((left(&out, 0.05) / centre - 0.5).abs() < 0.02);
    assert!((left(&out, 0.1) / centre - 1.0).abs() < 0.02);
    assert!((left(&out, 0.3) / centre - 0.5).abs() < 0.02);
    e.release(id);
    let out = render(&mut e, 0.2);
    assert!((left(&out, 0.05) / centre - 0.25).abs() < 0.02);
    assert_eq!(e.active_instances(), 0);
}

#[test]
fn decaying_amp_envelope_with_zero_sustain_finishes_early() {
    let mut def = VoiceDefinition::from_sample("s.wav");
    def.modulation = vec![env("amp", 0.0, 0.05, 0.0, 0.1, 1.0)];
    let mut e = engine(def);
    e.trigger("v", VoiceParams::default()).unwrap();
    render(&mut e, 0.1);
    assert_eq!(e.active_instances(), 0);
}

#[test]
fn pitch_envelope_changes_playback_speed() {
    // A ramp sample reveals the read position.
    let ramp: Vec<f32> = (0..RATE).map(|i| i as f32 / RATE as f32).collect();
    let mut def = VoiceDefinition::from_sample("ramp.wav");
    // +1 octave held (sustain 1, amount 1 octave).
    def.modulation = vec![env("pitch", 0.0, 0.0, 1.0, 0.0, 1.0)];
    let mut e = AudioEngine::new(RATE, 128);
    e.load_sample("ramp.wav", Sample::mono(ramp, RATE).unwrap());
    e.load_voice("v", def).unwrap();
    e.trigger("v", VoiceParams::default()).unwrap();
    let out = render(&mut e, 0.25);
    let pos = left(&out, 0.2) / core::f32::consts::FRAC_1_SQRT_2;
    assert!((pos - 0.4).abs() < 0.01, "{pos}");
}

#[test]
fn filter_with_cutoff_lfo_stays_finite_and_attenuates() {
    let noise: Vec<f32> = {
        let mut x: u32 = 1;
        (0..RATE)
            .map(|_| {
                x ^= x << 13;
                x ^= x >> 17;
                x ^= x << 5;
                (x >> 8) as f32 / (1u32 << 24) as f32 - 0.5
            })
            .collect()
    };
    let energy = |filter: Option<FilterConfig>, modulation: Vec<ModulationSlot>| {
        let mut def = VoiceDefinition::from_sample("n.wav");
        def.filter = filter;
        def.modulation = modulation;
        let mut e = AudioEngine::new(RATE, 128);
        e.load_sample("n.wav", Sample::mono(noise.clone(), RATE).unwrap());
        e.load_voice("v", def).unwrap();
        e.trigger("v", VoiceParams::default()).unwrap();
        let out = render(&mut e, 0.5);
        assert!(out.iter().all(|s| s.is_finite()));
        out.iter().map(|s| s * s).sum::<f32>()
    };
    let lowpass = FilterConfig {
        filter_type: FilterType::Lowpass,
        cutoff: 500.0,
        resonance: 0.9,
        drive: 0.3,
    };
    let lfo = ModulationSlot::Lfo(LfoConfig {
        target: "filter.cutoff".into(),
        waveform: LfoWaveform::Sine,
        rate: 8.0,
        amount: 3.0,
        phase: 0.0,
        sync: LfoSync::Free,
    });
    let dry = energy(None, vec![]);
    // Extreme settings must stay finite (checked inside `energy`).
    energy(Some(lowpass), vec![lfo.clone()]);
    let gentle = FilterConfig {
        resonance: 0.2,
        drive: 0.0,
        ..lowpass
    };
    let filtered = energy(Some(gentle), vec![lfo]);
    assert!(filtered < dry * 0.2, "{filtered} vs {dry}");
}

#[test]
fn fx_tail_outlives_the_sample() {
    let mut def = VoiceDefinition::from_sample("click.wav");
    def.fx = vec![
        FxConfig::Delay {
            time: DelayTime::Seconds(0.1),
            feedback: 0.5,
            mix: 0.5,
            ping_pong: false,
        }
        .into(),
    ];
    let mut e = AudioEngine::new(RATE, 128);
    e.load_sample("click.wav", Sample::mono(vec![1.0; 48], RATE).unwrap());
    e.load_voice("v", def).unwrap();
    e.trigger("v", VoiceParams::default()).unwrap();
    let out = render(&mut e, 0.35);
    assert!(left(&out, 0.1) > 0.1);
    assert!(left(&out, 0.2) > 0.05);
    assert_eq!(e.active_instances(), 1);
    render(&mut e, 3.0);
    assert_eq!(e.active_instances(), 0, "tail must end once silent");
}

#[test]
fn param_bindings_map_external_params() {
    let mut def = VoiceDefinition::from_json(
        r#"{
        "source": {"kind":"sample","file":"s.wav"},
        "externalParams": ["intensity", "surface"],
        "paramBindings": {
            "intensity": {"type":"continuous","range":[0,1],"bindings":[{"target":"amp","map":"linear"}]},
            "surface": {"type":"enum","values":["soft","loud"],"bindings":[{"when":"loud","set":{"pan":1}}]}
        }
    }"#,
    )
    .unwrap();
    def.polyphony = amigo_audio_core::PolyphonyConfig::Poly {
        voices: 4,
        stealing: Default::default(),
    };
    let mut e = engine(def);
    let mut params = VoiceParams::default();
    params
        .external
        .insert("intensity".into(), ParamValue::Number(0.5));
    let id = e.trigger("v", params).unwrap();
    let out = render(&mut e, 0.01);
    let centre = core::f32::consts::FRAC_1_SQRT_2 * 0.5;
    assert!((left(&out, 0.005) - 0.5 * centre).abs() < 1e-4);

    e.set_instance_param(id, "surface", "loud".into());
    let out = render(&mut e, 0.01);
    assert!(left(&out, 0.005).abs() < 1e-4, "hard right after binding");
    assert!(out[(0.005 * RATE as f32) as usize * 2 + 1] > 0.2);
}

#[test]
fn mixer_config_busses_and_tempo() {
    let mut def = VoiceDefinition::from_sample("s.wav");
    def.fx = vec![
        FxConfig::Delay {
            time: DelayTime::Beats("1/4".into()),
            feedback: 0.0,
            mix: 1.0,
            ping_pong: false,
        }
        .into(),
    ];
    let mut e = engine(def);
    let cfg: MixerConfig = serde_json::from_str(
        r#"{"tracks":{"v":{"gain":0.5,"sends":{"verb":0.5}}},
            "busses":{"verb":{"fx":[{"kind":"reverb","mix":1}]}},
            "master":{"fx":[{"kind":"limiter","ceiling":-1}]}}"#,
    )
    .unwrap();
    e.mixer_mut().apply_config(&cfg).unwrap();
    e.set_tempo(240.0); // quarter note = 0.25 s
    e.trigger("v", VoiceParams::default()).unwrap();
    let out = render(&mut e, 0.3);
    assert!(left(&out, 0.2).abs() < 0.01, "delay not reached yet");
    assert!(left(&out, 0.27).abs() > 0.05);
    assert!(
        out.iter()
            .all(|s| s.abs() <= amigo_audio_core::math::db_to_gain(-1.0) + 1e-6)
    );
}
