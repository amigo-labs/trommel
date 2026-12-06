//! Deterministic offline rendering.

use serde::{Deserialize, Serialize};

use crate::{AudioEngine, CHANNELS, EngineError, Result, VoiceParams};

/// A timed voice trigger, as found in JSON event streams.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RenderEvent {
    /// Time in seconds, relative to the render start.
    pub time: f64,
    /// Voice id.
    pub voice: String,
    /// Trigger parameters.
    #[serde(default)]
    pub params: VoiceParams,
    /// Optional note length in seconds; a release is scheduled after it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration: Option<f64>,
}

/// Converts seconds to a frame index (round half away from zero; negative
/// times map to frame 0). Deterministic on all platforms.
pub fn time_to_frame(time: f64, sample_rate: u32) -> u64 {
    if !time.is_finite() || time <= 0.0 {
        return 0;
    }
    (time * f64::from(sample_rate)).round() as u64
}

/// Renders `events` for `duration` seconds into interleaved stereo.
///
/// Events are placed relative to the engine's current frame. All voices and
/// samples must already be loaded; an unknown voice is an error.
pub fn render_deterministic(
    engine: &mut AudioEngine,
    events: &[RenderEvent],
    duration: f64,
) -> Result<Vec<f32>> {
    let sr = engine.sample_rate();
    let start = engine.current_frame();
    for event in events {
        if engine.voice(&event.voice).is_none() {
            return Err(EngineError::UnknownVoice(event.voice.clone()));
        }
    }
    for event in events {
        let frame = start + time_to_frame(event.time, sr);
        let id = engine.schedule_trigger(frame, &event.voice, event.params.clone())?;
        if let Some(len) = event.duration {
            engine.schedule_release(frame + time_to_frame(len, sr), id);
        }
    }
    let frames = usize::try_from(time_to_frame(duration, sr))
        .map_err(|_| EngineError::InvalidDefinition("render duration too long".into()))?;
    let mut output = vec![0.0f32; frames * CHANNELS];
    engine.process(&mut output);
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_round() {
        assert_eq!(time_to_frame(0.5, 48_000), 24_000);
        assert_eq!(time_to_frame(-1.0, 48_000), 0);
        assert_eq!(time_to_frame(f64::NAN, 48_000), 0);
        assert_eq!(time_to_frame(1.0 / 3.0, 3), 1);
    }

    #[test]
    fn event_json() {
        let e: RenderEvent =
            serde_json::from_str(r#"{"time":0.5,"voice":"snare","params":{"velocity":0.9}}"#)
                .unwrap();
        assert_eq!(e.params.velocity, 0.9);
        assert_eq!(e.duration, None);
    }
}
