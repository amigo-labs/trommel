//! Pre-rendering static patterns with `render_deterministic`.

use amigo_audio_core::render::{RenderEvent, render_deterministic};
use amigo_audio_core::sample::{Interpolation, decode_file};
use amigo_audio_core::{AudioEngine, MixerConfig, VoiceParams};

use crate::error::{BuildError, Result};
use crate::project::{PatternInfo, Project};

/// Default output sample rate.
pub const DEFAULT_SAMPLE_RATE: u32 = 48_000;

/// Renders one loop of a pattern (interleaved stereo).
///
/// The pattern is rendered twice and the second pass is returned, so FX
/// tails of the end wrap into the start and the loop is seamless.
pub fn render_pattern(
    project: &Project,
    pattern: &PatternInfo,
    sample_rate: u32,
) -> Result<Vec<f32>> {
    let mut engine = AudioEngine::new(sample_rate, 128);
    engine.set_interpolation(Interpolation::Sinc);
    engine.set_tempo(pattern.tempo as f32);
    let used = pattern.referenced_voices();
    for voice in project.voices.iter().filter(|v| used.contains(&v.id)) {
        if !engine.has_sample(&voice.sample_path) {
            engine.load_sample(
                voice.sample_path.clone(),
                decode_file(project.root.join(&voice.sample_path))?,
            );
        }
        engine.load_voice(voice.id.clone(), voice.definition.clone())?;
    }
    if let Some(mixer) = &pattern.mixer {
        let config: MixerConfig = serde_json::from_value(mixer.clone())
            .map_err(|e| BuildError::Invalid(format!("{}: mixer: {e}", pattern.file)))?;
        engine.mixer_mut().apply_config(&config)?;
    }
    let mut events = Vec::with_capacity(pattern.events.len() * 2);
    for pass in 0..2 {
        for e in &pattern.events {
            let params: VoiceParams = serde_json::from_value(e.params.clone())
                .map_err(|err| BuildError::Invalid(format!("{}: {err}", pattern.file)))?;
            events.push(RenderEvent {
                time: e.time + f64::from(pass) * pattern.duration,
                voice: e.voice.clone(),
                params,
                duration: Some(e.duration),
            });
        }
    }
    let both = render_deterministic(&mut engine, &events, pattern.duration * 2.0)?;
    let half = both.len() / 4 * 2;
    Ok(both[half..].to_vec())
}
