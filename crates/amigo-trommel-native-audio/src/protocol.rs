//! The editor's engine messages (the AudioWorklet protocol, see
//! `packages/amigo-trommel-runtime/src/engine-bridge/protocol.ts`) parsed
//! into realtime commands. Parsing, validation and decoding happen here, on
//! the control thread, so the audio thread only applies finished values.

use amigo_audio_core::sample::Interpolation;
use amigo_audio_core::{InstanceId, ParamValue};
use amigo_audio_core::{MixerConfig, Sample, VoiceDefinition, VoiceParams};
use serde::Deserialize;

/// A command for the audio thread.
#[derive(Debug)]
pub enum Command {
    /// Registers a decoded sample.
    LoadSample(String, Sample),
    /// Loads (or replaces) a voice.
    LoadVoice(String, Box<VoiceDefinition>),
    /// Unloads a voice.
    UnloadVoice(String),
    /// Triggers a voice now (`frame: None`) or at an engine frame.
    Trigger {
        voice: String,
        id: InstanceId,
        params: VoiceParams,
        frame: Option<u64>,
    },
    /// Releases an instance.
    Release { id: InstanceId, frame: Option<u64> },
    /// Stops an instance at once.
    Stop(InstanceId),
    /// Stops everything.
    StopAll,
    /// Sets an instance parameter.
    SetParam {
        id: InstanceId,
        name: String,
        value: ParamValue,
    },
    /// Track strip settings.
    SetTrack {
        track: String,
        gain: Option<f32>,
        pan: Option<f32>,
        mute: Option<bool>,
        solo: Option<bool>,
    },
    /// Master gain.
    SetMasterGain(f32),
    /// Applies a mixer configuration.
    ApplyMixer(Box<MixerConfig>),
    /// Tempo in BPM.
    SetTempo(f32),
    /// Sample interpolation quality.
    SetInterpolation(Interpolation),
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
enum Message {
    LoadVoice {
        id: String,
        definition: String,
    },
    UnloadVoice {
        id: String,
    },
    Trigger {
        voice_id: String,
        instance_id: f64,
        params: String,
        time: Option<f64>,
    },
    Release {
        instance_id: f64,
        time: Option<f64>,
    },
    Stop {
        instance_id: f64,
    },
    StopAll,
    SetParam {
        instance_id: f64,
        name: String,
        value: ParamValue,
    },
    SetTrack {
        track_id: String,
        gain: Option<f32>,
        pan: Option<f32>,
        mute: Option<bool>,
        solo: Option<bool>,
    },
    SetMasterGain {
        gain: f32,
    },
    ApplyMixer {
        config: String,
    },
    SetTempo {
        bpm: f32,
    },
    SetInterpolation {
        quality: Interpolation,
    },
}

fn id(v: f64) -> InstanceId {
    if v.is_finite() && v >= 0.0 {
        v as u64
    } else {
        0
    }
}

/// Engine frame of an engine-clock time in seconds.
pub fn frame_of(time: f64, sample_rate: u32) -> u64 {
    if time.is_finite() && time > 0.0 {
        (time * f64::from(sample_rate)).round() as u64
    } else {
        0
    }
}

/// Parses one protocol message (everything but `load_sample`, whose bytes
/// travel separately).
pub fn parse(json: &str, sample_rate: u32) -> Result<Command, String> {
    let msg: Message =
        serde_json::from_str(json).map_err(|e| format!("bad engine message: {e}"))?;
    let frame = |t: Option<f64>| t.map(|t| frame_of(t, sample_rate));
    Ok(match msg {
        Message::LoadVoice { id, definition } => {
            let def = VoiceDefinition::from_json(&definition).map_err(|e| e.to_string())?;
            Command::LoadVoice(id, Box::new(def))
        }
        Message::UnloadVoice { id } => Command::UnloadVoice(id),
        Message::Trigger {
            voice_id,
            instance_id,
            params,
            time,
        } => Command::Trigger {
            voice: voice_id,
            id: id(instance_id),
            params: VoiceParams::from_json(&params).map_err(|e| e.to_string())?,
            frame: frame(time),
        },
        Message::Release { instance_id, time } => Command::Release {
            id: id(instance_id),
            frame: frame(time),
        },
        Message::Stop { instance_id } => Command::Stop(id(instance_id)),
        Message::StopAll => Command::StopAll,
        Message::SetParam {
            instance_id,
            name,
            value,
        } => Command::SetParam {
            id: id(instance_id),
            name,
            value,
        },
        Message::SetTrack {
            track_id,
            gain,
            pan,
            mute,
            solo,
        } => Command::SetTrack {
            track: track_id,
            gain,
            pan,
            mute,
            solo,
        },
        Message::SetMasterGain { gain } => Command::SetMasterGain(gain),
        Message::ApplyMixer { config } => Command::ApplyMixer(Box::new(
            serde_json::from_str(&config).map_err(|e| format!("invalid mixer: {e}"))?,
        )),
        Message::SetTempo { bpm } => Command::SetTempo(bpm),
        Message::SetInterpolation { quality } => Command::SetInterpolation(quality),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_worklet_messages() {
        let c = parse(
            r#"{"type":"trigger","voiceId":"kick","instanceId":7,"params":"{\"velocity\":0.5}","time":0.5}"#,
            48_000,
        )
        .unwrap();
        match c {
            Command::Trigger {
                voice,
                id,
                params,
                frame,
            } => {
                assert_eq!(voice, "kick");
                assert_eq!(id, 7);
                assert_eq!(params.velocity, 0.5);
                assert_eq!(frame, Some(24_000));
            }
            other => panic!("{other:?}"),
        }
        assert!(matches!(
            parse(r#"{"type":"set_track","trackId":"kick","gain":0.5}"#, 48_000).unwrap(),
            Command::SetTrack { gain: Some(g), pan: None, .. } if g == 0.5
        ));
        assert!(matches!(
            parse(r#"{"type":"set_interpolation","quality":"sinc"}"#, 48_000).unwrap(),
            Command::SetInterpolation(Interpolation::Sinc)
        ));
        assert!(matches!(
            parse(r#"{"type":"stop_all"}"#, 48_000).unwrap(),
            Command::StopAll
        ));
    }

    #[test]
    fn rejects_invalid_input_on_the_control_thread() {
        assert!(parse(r#"{"type":"nope"}"#, 48_000).is_err());
        assert!(
            parse(
                r#"{"type":"load_voice","id":"x","definition":"{}"}"#,
                48_000
            )
            .is_err()
        );
        assert!(parse(r#"{"type":"apply_mixer","config":"[1]"}"#, 48_000).is_err());
    }
}
