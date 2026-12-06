//! A single sounding instance of a voice.

use std::sync::Arc;

use super::{InstanceId, ParamValue, VoiceDefinition, VoiceParams, VoiceSource};
use crate::Sample;
use crate::math::pan_gains;
use crate::sample::{PlayerConfig, SamplePlayer};

/// Fade used by [`VoiceInstance::stop`] and voice stealing (seconds).
pub const STOP_FADE_SECS: f32 = 0.002;
/// Fade used by [`VoiceInstance::release`] while no amp envelope exists.
pub const RELEASE_FADE_SECS: f32 = 0.005;

/// Lifecycle state of an instance.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstanceState {
    /// Sounding normally.
    Playing,
    /// Fading out after `release`/`stop`/stealing.
    Stopping,
    /// Silent; removed by the voice manager.
    Finished,
}

/// One triggered voice.
#[derive(Debug, Clone)]
pub struct VoiceInstance {
    id: InstanceId,
    voice: Arc<str>,
    definition: Arc<VoiceDefinition>,
    player: SamplePlayer,
    params: VoiceParams,
    gains: (f32, f32),
    state: InstanceState,
    fade_gain: f32,
    fade_step: f32,
    level: f32,
    pub(crate) track: usize,
    pub(crate) order: u64,
}

impl VoiceInstance {
    /// Creates an instance. `sample` must be the sample referenced by the
    /// definition's source.
    pub(crate) fn new(
        id: InstanceId,
        voice: Arc<str>,
        definition: Arc<VoiceDefinition>,
        sample: Arc<Sample>,
        params: VoiceParams,
        output_rate: u32,
    ) -> Self {
        let VoiceSource::Sample(src) = &definition.source;
        let loop_region = src.looping.then(|| {
            (
                src.loop_start.unwrap_or(0.0),
                src.loop_end.unwrap_or_else(|| sample.duration_secs()),
            )
        });
        let config = PlayerConfig {
            start_offset: src.start_offset,
            loop_region,
            reverse: src.reverse,
            semitones: 0.0,
            interpolation: Default::default(),
        };
        let mut instance = Self {
            id,
            voice,
            player: SamplePlayer::new(sample, output_rate, config),
            definition,
            params,
            gains: (0.0, 0.0),
            state: InstanceState::Playing,
            fade_gain: 1.0,
            fade_step: 0.0,
            level: 0.0,
            track: 0,
            order: 0,
        };
        instance.apply_params();
        instance
    }

    /// Instance id.
    pub fn id(&self) -> InstanceId {
        self.id
    }

    /// Name of the voice this instance plays.
    pub fn voice(&self) -> &str {
        &self.voice
    }

    /// Current lifecycle state.
    pub fn state(&self) -> InstanceState {
        self.state
    }

    /// Current trigger parameters.
    pub fn params(&self) -> &VoiceParams {
        &self.params
    }

    /// Smoothed peak level, used for "quietest" voice stealing.
    pub fn level(&self) -> f32 {
        self.level
    }

    /// Whether the instance is still counted against the polyphony limit.
    pub fn is_active(&self) -> bool {
        self.state == InstanceState::Playing
    }

    /// Note-off. Looping samples fade out; one-shot samples play to the end
    /// (until amp envelopes provide a proper release stage).
    pub fn release(&mut self, output_rate: u32) {
        let VoiceSource::Sample(src) = &self.definition.source;
        if src.looping {
            self.fade_out(RELEASE_FADE_SECS, output_rate);
        }
    }

    /// Stops the instance with a short declicking fade.
    pub fn stop(&mut self, output_rate: u32) {
        self.fade_out(STOP_FADE_SECS, output_rate);
    }

    /// Updates a parameter while the instance sounds.
    pub fn set_param(&mut self, name: &str, value: ParamValue) {
        match (name, value.as_number()) {
            ("pitch", Some(v)) => self.params.pitch = v,
            ("velocity", Some(v)) => self.params.velocity = v,
            ("pan", Some(v)) => self.params.pan = v,
            _ => {
                self.params.external.insert(name.to_owned(), value);
            }
        }
        self.apply_params();
    }

    fn apply_params(&mut self) {
        let VoiceSource::Sample(src) = &self.definition.source;
        let semitones = f64::from(self.params.safe_pitch()) + src.detune / 100.0;
        self.player.set_semitones(semitones);
        let velocity = self.params.safe_velocity();
        let (l, r) = pan_gains(self.params.safe_pan());
        self.gains = (l * velocity, r * velocity);
    }

    fn fade_out(&mut self, secs: f32, output_rate: u32) {
        if self.state != InstanceState::Playing {
            return;
        }
        self.state = InstanceState::Stopping;
        let frames = (secs * output_rate as f32).max(1.0);
        self.fade_step = self.fade_gain / frames;
    }

    /// Adds the next `output.len() / 2` frames into an interleaved stereo
    /// buffer.
    pub fn render(&mut self, output: &mut [f32]) {
        for out in output.as_chunks_mut::<2>().0 {
            if self.state == InstanceState::Finished {
                return;
            }
            let Some((l, r)) = self.player.next_frame() else {
                self.state = InstanceState::Finished;
                return;
            };
            let gain = self.fade_gain;
            let l = l * self.gains.0 * gain;
            let r = r * self.gains.1 * gain;
            out[0] += l;
            out[1] += r;
            let peak = l.abs().max(r.abs());
            self.level = if peak > self.level {
                peak
            } else {
                self.level * 0.9995
            };
            if self.state == InstanceState::Stopping {
                self.fade_gain -= self.fade_step;
                if self.fade_gain <= 0.0 {
                    self.fade_gain = 0.0;
                    self.state = InstanceState::Finished;
                }
            }
        }
    }
}
