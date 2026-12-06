//! Native audio for the editor (docs/specs/audio/desktop-native.md): the
//! webview's `IpcAudioEngine` sends AudioWorklet-protocol messages here;
//! `amigo-trommel-native-audio` plays them through cpal. Meters, the
//! engine clock and audio-thread errors go back as `trommel://audio`
//! events (30 per second).

use std::time::Duration;

use amigo_trommel_native_audio::{MeterReading, NativeAudio, Status};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

/// Event name of [`AudioUpdate`].
pub const AUDIO_EVENT: &str = "trommel://audio";

/// The app's audio engine.
pub struct AudioState(pub NativeAudio);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct AudioUpdate {
    #[serde(flatten)]
    meter: MeterReading,
    #[serde(flatten)]
    status: Status,
    errors: Vec<String>,
}

/// Starts the engine and the meter/clock event loop.
pub fn setup(app: &AppHandle) {
    app.manage(AudioState(NativeAudio::start()));
    let handle = app.clone();
    std::thread::Builder::new()
        .name("trommel-audio-events".into())
        .spawn(move || {
            loop {
                std::thread::sleep(Duration::from_millis(33));
                let state = handle.state::<AudioState>();
                let update = AudioUpdate {
                    meter: state.0.meter(),
                    status: state.0.status(),
                    errors: state.0.take_errors(),
                };
                if handle.emit(AUDIO_EVENT, update).is_err() {
                    break;
                }
            }
        })
        .expect("audio event thread starts");
}

/// One engine protocol message (JSON, without `load_sample`).
#[tauri::command]
pub fn audio_message(message: String, state: State<'_, AudioState>) -> Result<(), String> {
    state.0.message(&message)
}

/// Encoded audio in the raw body; the key comes in `x-trommel-key`.
#[tauri::command]
pub fn audio_load_sample(
    request: tauri::ipc::Request<'_>,
    state: State<'_, AudioState>,
) -> Result<(), String> {
    let key = request
        .headers()
        .get("x-trommel-key")
        .and_then(|v| v.to_str().ok())
        .ok_or("missing x-trommel-key header")?
        .to_owned();
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected a raw body".into());
    };
    let hint = key.rsplit_once('.').map(|(_, ext)| ext.to_lowercase());
    state.0.load_sample(&key, bytes, hint.as_deref())
}

/// Device, sample rate and engine generation.
#[tauri::command]
pub fn audio_status(state: State<'_, AudioState>) -> Status {
    state.0.status()
}
