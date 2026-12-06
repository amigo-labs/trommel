//! The native engine without a device (desktop-native.md AC-02 … AC-05).

use std::path::Path;
use std::time::{Duration, Instant};

use amigo_audio_core::render::{RenderEvent, render_deterministic};
use amigo_audio_core::sample::decode;
use amigo_audio_core::{AudioEngine, VoiceDefinition, VoiceParams};
use amigo_trommel_native_audio::{BLOCK_SIZE, NativeAudio};
use serde_json::json;

const SR: u32 = 48_000;

fn kick_bytes() -> Vec<u8> {
    std::fs::read(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../examples/demo.trommel/samples/drums/kick-808.wav"),
    )
    .unwrap()
}

fn voice_json() -> String {
    json!({ "kind": "sample", "source": { "kind": "sample", "file": "kick.wav" } }).to_string()
}

fn loaded() -> NativeAudio {
    let audio = NativeAudio::without_device(SR);
    audio
        .load_sample("kick.wav", &kick_bytes(), Some("wav"))
        .unwrap();
    audio
        .message(&json!({ "type": "load_voice", "requestId": 1, "id": "kick", "definition": voice_json() }).to_string())
        .unwrap();
    audio
}

fn trigger(audio: &NativeAudio, id: u64, time: Option<f64>) {
    let mut m = json!({ "type": "trigger", "voiceId": "kick", "instanceId": id, "params": "{}" });
    if let Some(t) = time {
        m["time"] = json!(t);
    }
    audio.message(&m.to_string()).unwrap();
}

#[test]
fn trigger_sounds_in_the_next_block() {
    let audio = loaded();
    let mut buf = vec![0.0f32; BLOCK_SIZE * 2];
    audio.render(&mut buf);
    assert!(buf.iter().all(|s| *s == 0.0));
    let t = Instant::now();
    trigger(&audio, 1, None);
    audio.render(&mut buf);
    // AC-02: command → audio in the very next block, and the control path
    // is far below 1 ms.
    assert!(t.elapsed() < Duration::from_millis(50));
    assert!(buf.iter().any(|s| s.abs() > 0.01));
    let m = audio.meter();
    assert!(m.peak_left > 0.01);
    assert_eq!(m.active_instances, 1);
    assert_eq!(m.frame, 2 * BLOCK_SIZE as u64);
    assert_eq!(audio.meter().peak_left, 0.0, "peaks reset on read");
}

#[test]
fn scheduled_triggers_match_render_deterministic() {
    // AC-03: events scheduled by time land on the same frames as in the
    // offline renderer, whatever the callback sizes.
    let audio = loaded();
    let times = [0.0, 0.25, 0.5, 1.125];
    for (i, t) in times.iter().enumerate() {
        trigger(&audio, i as u64 + 1, Some(*t));
    }
    let total = (1.5 * f64::from(SR)) as usize;
    let mut live = Vec::with_capacity(total * 2);
    let mut chunk = 0;
    while live.len() < total * 2 {
        let n = [441, 512, 128, 1024][chunk % 4].min(total - live.len() / 2);
        let mut buf = vec![0.0f32; n * 2];
        audio.render(&mut buf);
        live.extend_from_slice(&buf);
        chunk += 1;
    }

    let mut engine = AudioEngine::new(SR, BLOCK_SIZE);
    engine.load_sample("kick.wav", decode(&kick_bytes(), Some("wav")).unwrap());
    engine
        .load_voice("kick", VoiceDefinition::from_json(&voice_json()).unwrap())
        .unwrap();
    let events: Vec<RenderEvent> = times
        .iter()
        .map(|t| RenderEvent {
            time: *t,
            voice: "kick".into(),
            params: VoiceParams::default(),
            duration: None,
        })
        .collect();
    let offline = render_deterministic(&mut engine, &events, 1.5).unwrap();
    assert_eq!(live.len(), offline.len());
    assert!(
        live == offline,
        "live rendering drifted from the offline render"
    );
}

#[test]
fn errors_are_reported_not_fatal() {
    let audio = loaded();
    assert!(audio.message("{\"type\":\"bogus\"}").is_err());
    assert!(audio.load_sample("x", b"not audio", None).is_err());
    audio
        .message(
            &json!({ "type": "trigger", "voiceId": "nope", "instanceId": 9, "params": "{}" })
                .to_string(),
        )
        .unwrap();
    let mut buf = vec![0.0f32; 256];
    audio.render(&mut buf);
    let errors = audio.take_errors();
    assert_eq!(errors.len(), 1, "{errors:?}");
    assert!(errors[0].contains("nope"));
}

#[test]
fn starts_without_panicking_even_without_a_device() {
    // AC-05: CI machines have no sound card; the handle still works.
    let audio = NativeAudio::start();
    audio
        .load_sample("kick.wav", &kick_bytes(), Some("wav"))
        .unwrap();
    std::thread::sleep(Duration::from_millis(100));
    let status = audio.status();
    assert!(status.sample_rate > 0);
    drop(audio);
}
