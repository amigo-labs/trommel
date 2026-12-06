//! The central [`AudioEngine`].

use std::collections::HashMap;
use std::sync::Arc;

use crate::sample::{Interpolation, Sample, decode};
use crate::voice::{
    InstanceContext, InstanceId, ParamValue, VoiceDefinition, VoiceId, VoiceInstance, VoiceManager,
    VoiceParams,
};
use crate::{CHANNELS, EngineError, Mixer, Result};

/// Default render quantum (matches the Web Audio render quantum).
pub const DEFAULT_BLOCK_SIZE: usize = 128;
/// Default tempo in BPM.
pub const DEFAULT_TEMPO: f32 = 120.0;

#[derive(Debug, Clone)]
struct LoadedVoice {
    name: Arc<str>,
    definition: Arc<VoiceDefinition>,
    sample: Arc<Sample>,
    track: usize,
}

#[derive(Debug, Clone)]
enum Command {
    Trigger {
        voice: VoiceId,
        params: VoiceParams,
        id: InstanceId,
    },
    Release(InstanceId),
    Stop(InstanceId),
}

#[derive(Debug, Clone)]
struct Scheduled {
    frame: u64,
    seq: u64,
    command: Command,
}

/// Main entry point for hosts: loads samples and voices, triggers voices and
/// renders interleaved stereo audio.
///
/// Commands can be applied immediately ([`trigger`](Self::trigger)) or
/// scheduled sample-accurately on the engine timeline
/// ([`schedule_trigger`](Self::schedule_trigger)).
#[derive(Debug)]
pub struct AudioEngine {
    sample_rate: u32,
    block_size: usize,
    samples: HashMap<String, Arc<Sample>>,
    voices: HashMap<VoiceId, LoadedVoice>,
    voice_manager: VoiceManager,
    mixer: Mixer,
    frame: u64,
    /// Sorted by `(frame, seq)` descending, so `pop()` yields the next one.
    queue: Vec<Scheduled>,
    next_seq: u64,
    next_instance_id: InstanceId,
    tempo: f32,
    interpolation: Interpolation,
}

impl AudioEngine {
    /// Creates an engine rendering at `sample_rate` in blocks of at most
    /// `buffer_size` frames (larger `process` calls are split internally).
    pub fn new(sample_rate: u32, buffer_size: usize) -> Self {
        assert!(sample_rate > 0, "sample rate must be > 0");
        let block_size = buffer_size.max(1);
        Self {
            sample_rate,
            block_size,
            samples: HashMap::new(),
            voices: HashMap::new(),
            voice_manager: VoiceManager::new(),
            mixer: Mixer::new(block_size, sample_rate),
            frame: 0,
            queue: Vec::with_capacity(256),
            next_seq: 0,
            next_instance_id: 1,
            tempo: DEFAULT_TEMPO,
            interpolation: Interpolation::default(),
        }
    }

    /// Tempo in BPM (used by beat-synced delays and LFOs).
    pub fn tempo(&self) -> f32 {
        self.tempo
    }

    /// Sets the tempo in BPM.
    pub fn set_tempo(&mut self, bpm: f32) {
        if bpm.is_finite() && bpm > 0.0 {
            self.tempo = bpm;
            self.voice_manager.set_tempo(bpm);
            self.mixer.set_tempo(bpm);
        }
    }

    /// Resampling quality for new instances (`Sinc` for pre-rendering).
    pub fn set_interpolation(&mut self, interpolation: Interpolation) {
        self.interpolation = interpolation;
    }

    /// Current resampling quality.
    pub fn interpolation(&self) -> Interpolation {
        self.interpolation
    }

    /// Output sample rate in Hz.
    pub fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    /// Internal block size in frames.
    pub fn block_size(&self) -> usize {
        self.block_size
    }

    /// Number of frames rendered so far (the engine timeline).
    pub fn current_frame(&self) -> u64 {
        self.frame
    }

    // ---------------------------------------------------------------- samples

    /// Registers decoded sample data under `key` (the `file` of a sample
    /// source). Replacing a sample affects new triggers only.
    pub fn load_sample(&mut self, key: impl Into<String>, sample: Sample) {
        self.samples.insert(key.into(), Arc::new(sample));
    }

    /// Decodes an audio file and registers it under `key`.
    pub fn load_sample_bytes(&mut self, key: impl Into<String>, bytes: &[u8]) -> Result<()> {
        let key = key.into();
        let hint = key.rsplit_once('.').map(|(_, ext)| ext.to_owned());
        let sample = decode(bytes, hint.as_deref())?;
        self.load_sample(key, sample);
        Ok(())
    }

    /// Whether a sample is registered under `key`.
    pub fn has_sample(&self, key: &str) -> bool {
        self.samples.contains_key(key)
    }

    /// Removes a sample. Voices that use it must be reloaded afterwards.
    pub fn unload_sample(&mut self, key: &str) {
        self.samples.remove(key);
    }

    // ----------------------------------------------------------------- voices

    /// Loads (or replaces) a voice. Its sample must already be loaded.
    ///
    /// Replacing a voice keeps sounding instances on the old definition; the
    /// change becomes audible with the next trigger.
    pub fn load_voice(
        &mut self,
        id: impl Into<VoiceId>,
        definition: VoiceDefinition,
    ) -> Result<()> {
        let id = id.into();
        definition.validate()?;
        let key = definition.sample_key();
        let sample = self
            .samples
            .get(key)
            .cloned()
            .ok_or_else(|| EngineError::MissingSample(key.to_owned()))?;
        let track = self.mixer.ensure_track(&id);
        self.voices.insert(
            id.clone(),
            LoadedVoice {
                name: Arc::from(id.as_str()),
                definition: Arc::new(definition),
                sample,
                track,
            },
        );
        Ok(())
    }

    /// Loads a voice from its JSON definition.
    pub fn load_voice_json(&mut self, id: impl Into<VoiceId>, json: &str) -> Result<()> {
        self.load_voice(id, VoiceDefinition::from_json(json)?)
    }

    /// Unloads a voice and stops its instances.
    pub fn unload_voice(&mut self, id: &str) {
        self.voices.remove(id);
        self.voice_manager.stop_voice(id);
    }

    /// Definition of a loaded voice.
    pub fn voice(&self, id: &str) -> Option<&VoiceDefinition> {
        self.voices.get(id).map(|v| v.definition.as_ref())
    }

    /// Ids of all loaded voices (unordered).
    pub fn voice_ids(&self) -> impl Iterator<Item = &str> {
        self.voices.keys().map(String::as_str)
    }

    // ------------------------------------------------------------- triggering

    fn allocate_id(&mut self) -> InstanceId {
        let id = self.next_instance_id;
        self.next_instance_id += 1;
        id
    }

    /// Triggers a voice now and returns the new instance id.
    pub fn trigger(&mut self, voice_id: &str, params: VoiceParams) -> Result<InstanceId> {
        let id = self.allocate_id();
        self.trigger_with_id(voice_id, params, id)?;
        Ok(id)
    }

    /// Triggers a voice now using a caller-provided instance id (used by
    /// bridges that allocate ids on the control thread).
    pub fn trigger_with_id(
        &mut self,
        voice_id: &str,
        params: VoiceParams,
        id: InstanceId,
    ) -> Result<()> {
        let voice = self
            .voices
            .get(voice_id)
            .ok_or_else(|| EngineError::UnknownVoice(voice_id.to_owned()))?;
        let mut instance = VoiceInstance::new(
            id,
            voice.name.clone(),
            voice.definition.clone(),
            voice.sample.clone(),
            params,
            InstanceContext {
                sample_rate: self.sample_rate,
                bpm: self.tempo,
                interpolation: self.interpolation,
            },
        );
        instance.track = voice.track;
        let polyphony = voice.definition.polyphony;
        self.voice_manager.start(instance, polyphony);
        self.next_instance_id = self.next_instance_id.max(id + 1);
        Ok(())
    }

    /// Note-off for an instance.
    pub fn release(&mut self, instance_id: InstanceId) {
        self.voice_manager.release(instance_id);
    }

    /// Stops an instance (short declick fade).
    pub fn stop(&mut self, instance_id: InstanceId) {
        self.voice_manager.stop(instance_id);
    }

    /// Stops all instances and clears scheduled commands.
    pub fn stop_all(&mut self) {
        self.queue.clear();
        self.voice_manager.stop_all();
    }

    /// Changes a parameter of a sounding instance.
    pub fn set_instance_param(&mut self, instance_id: InstanceId, param: &str, value: ParamValue) {
        self.voice_manager.set_param(instance_id, param, value);
    }

    /// Schedules a trigger at an absolute frame of the engine timeline.
    /// Frames in the past are executed at the start of the next block.
    pub fn schedule_trigger(
        &mut self,
        frame: u64,
        voice_id: &str,
        params: VoiceParams,
    ) -> Result<InstanceId> {
        let id = self.allocate_id();
        self.schedule_trigger_with_id(frame, voice_id, params, id)?;
        Ok(id)
    }

    /// Like [`schedule_trigger`](Self::schedule_trigger) with a caller id.
    pub fn schedule_trigger_with_id(
        &mut self,
        frame: u64,
        voice_id: &str,
        params: VoiceParams,
        id: InstanceId,
    ) -> Result<()> {
        if !self.voices.contains_key(voice_id) {
            return Err(EngineError::UnknownVoice(voice_id.to_owned()));
        }
        self.next_instance_id = self.next_instance_id.max(id + 1);
        self.schedule(
            frame,
            Command::Trigger {
                voice: voice_id.to_owned(),
                params,
                id,
            },
        );
        Ok(())
    }

    /// Schedules a note-off at an absolute frame.
    pub fn schedule_release(&mut self, frame: u64, instance_id: InstanceId) {
        self.schedule(frame, Command::Release(instance_id));
    }

    /// Schedules a stop at an absolute frame.
    pub fn schedule_stop(&mut self, frame: u64, instance_id: InstanceId) {
        self.schedule(frame, Command::Stop(instance_id));
    }

    fn schedule(&mut self, frame: u64, command: Command) {
        let seq = self.next_seq;
        self.next_seq += 1;
        // Descending order: insert before the first element that is smaller.
        let pos = self
            .queue
            .partition_point(|s| (s.frame, s.seq) > (frame, seq));
        self.queue.insert(
            pos,
            Scheduled {
                frame,
                seq,
                command,
            },
        );
    }

    fn apply_due_commands(&mut self) {
        while self.queue.last().is_some_and(|s| s.frame <= self.frame) {
            let Some(scheduled) = self.queue.pop() else {
                break;
            };
            match scheduled.command {
                Command::Trigger { voice, params, id } => {
                    // The voice may have been unloaded meanwhile: skip.
                    let _ = self.trigger_with_id(&voice, params, id);
                }
                Command::Release(id) => self.release(id),
                Command::Stop(id) => self.stop(id),
            }
        }
    }

    /// Number of sounding instances.
    pub fn active_instances(&self) -> usize {
        self.voice_manager.len()
    }

    /// The voice manager (read-only).
    pub fn voice_manager(&self) -> &VoiceManager {
        &self.voice_manager
    }

    // ------------------------------------------------------------------ mixer

    /// The mixer.
    pub fn mixer(&self) -> &Mixer {
        &self.mixer
    }

    /// The mixer (mutable), e.g. to create tracks up front.
    pub fn mixer_mut(&mut self) -> &mut Mixer {
        &mut self.mixer
    }

    /// Sets the gain of a track (created if missing).
    pub fn set_track_gain(&mut self, track_id: &str, gain: f32) {
        self.mixer.ensure_track(track_id);
        if let Some(t) = self.mixer.track_mut(track_id) {
            t.gain = gain;
        }
    }

    /// Sets the pan of a track (created if missing).
    pub fn set_track_pan(&mut self, track_id: &str, pan: f32) {
        self.mixer.ensure_track(track_id);
        if let Some(t) = self.mixer.track_mut(track_id) {
            t.pan = pan;
        }
    }

    /// Mutes or unmutes a track (created if missing).
    pub fn set_track_mute(&mut self, track_id: &str, mute: bool) {
        self.mixer.ensure_track(track_id);
        if let Some(t) = self.mixer.track_mut(track_id) {
            t.mute = mute;
        }
    }

    /// Solos or unsolos a track (created if missing).
    pub fn set_track_solo(&mut self, track_id: &str, solo: bool) {
        self.mixer.ensure_track(track_id);
        if let Some(t) = self.mixer.track_mut(track_id) {
            t.solo = solo;
        }
    }

    /// Sets the master gain.
    pub fn set_master_gain(&mut self, gain: f32) {
        self.mixer.set_master_gain(gain);
    }

    // ---------------------------------------------------------------- process

    /// Renders `output.len() / 2` frames of interleaved stereo audio,
    /// overwriting `output`. Scheduled commands are applied at their exact
    /// frame.
    pub fn process(&mut self, output: &mut [f32]) {
        let total = output.len() / CHANNELS;
        let mut done = 0usize;
        while done < total {
            self.apply_due_commands();
            let mut frames = (total - done).min(self.block_size);
            if let Some(next) = self.queue.last()
                && next.frame > self.frame
            {
                let until = usize::try_from(next.frame - self.frame).unwrap_or(usize::MAX);
                frames = frames.min(until);
            }
            let block = &mut output[done * CHANNELS..(done + frames) * CHANNELS];
            self.mixer.begin_block(frames);
            self.voice_manager.render_into(&mut self.mixer, frames);
            self.mixer.mix_into(block);
            self.frame += frames as u64;
            done += frames;
        }
        // A trailing odd sample cannot form a frame.
        if let Some(rest) = output.get_mut(total * CHANNELS..) {
            rest.fill(0.0);
        }
    }
}
