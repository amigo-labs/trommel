//! The audio-thread side: an engine fed by a lock-free command queue.

use std::sync::Arc;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};

use amigo_audio_core::{AudioEngine, CHANNELS};
use rtrb::{Consumer, Producer};

use crate::protocol::Command;

/// Levels shared with the control thread (written by the audio thread).
#[derive(Debug, Default)]
pub struct Meters {
    peak_left: AtomicU32,
    peak_right: AtomicU32,
    active: AtomicU32,
    frame: AtomicU64,
}

/// A meter reading.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeterReading {
    /// Peak of the left channel since the last reading.
    pub peak_left: f32,
    /// Peak of the right channel since the last reading.
    pub peak_right: f32,
    /// Sounding voice instances.
    pub active_instances: u32,
    /// Engine frames rendered so far (the engine clock).
    pub frame: u64,
}

impl Meters {
    fn add_peaks(&self, l: f32, r: f32) {
        // Bit patterns of non-negative floats order like the floats.
        self.peak_left.fetch_max(l.to_bits(), Ordering::Relaxed);
        self.peak_right.fetch_max(r.to_bits(), Ordering::Relaxed);
    }

    /// Reads and resets the peaks.
    pub fn read(&self) -> MeterReading {
        MeterReading {
            peak_left: f32::from_bits(self.peak_left.swap(0, Ordering::Relaxed)),
            peak_right: f32::from_bits(self.peak_right.swap(0, Ordering::Relaxed)),
            active_instances: self.active.load(Ordering::Relaxed),
            frame: self.frame.load(Ordering::Relaxed),
        }
    }
}

/// Everything the audio callback owns.
pub struct RtState {
    engine: AudioEngine,
    commands: Consumer<Command>,
    errors: Producer<String>,
    meters: Arc<Meters>,
}

impl RtState {
    /// A state around `engine`.
    pub fn new(
        engine: AudioEngine,
        commands: Consumer<Command>,
        errors: Producer<String>,
        meters: Arc<Meters>,
    ) -> Self {
        Self {
            engine,
            commands,
            errors,
            meters,
        }
    }

    /// The engine's sample rate.
    pub fn sample_rate(&self) -> u32 {
        self.engine.sample_rate()
    }

    /// Replaces the engine (sample-rate change); queued commands stay.
    pub fn replace_engine(&mut self, engine: AudioEngine) {
        self.engine = engine;
        self.meters.frame.store(0, Ordering::Relaxed);
    }

    fn apply(&mut self, cmd: Command) {
        let e = &mut self.engine;
        let result = match cmd {
            Command::LoadSample(key, sample) => {
                e.load_sample(key, sample);
                Ok(())
            }
            Command::LoadVoice(id, def) => e.load_voice(id, *def),
            Command::UnloadVoice(id) => {
                e.unload_voice(&id);
                Ok(())
            }
            Command::Trigger {
                voice,
                id,
                params,
                frame: None,
            } => e.trigger_with_id(&voice, params, id),
            Command::Trigger {
                voice,
                id,
                params,
                frame: Some(f),
            } => e.schedule_trigger_with_id(f, &voice, params, id),
            Command::Release { id, frame: None } => {
                e.release(id);
                Ok(())
            }
            Command::Release { id, frame: Some(f) } => {
                e.schedule_release(f, id);
                Ok(())
            }
            Command::Stop(id) => {
                e.stop(id);
                Ok(())
            }
            Command::StopAll => {
                e.stop_all();
                Ok(())
            }
            Command::SetParam { id, name, value } => {
                e.set_instance_param(id, &name, value);
                Ok(())
            }
            Command::SetTrack {
                track,
                gain,
                pan,
                mute,
                solo,
            } => {
                if let Some(g) = gain {
                    e.set_track_gain(&track, g);
                }
                if let Some(p) = pan {
                    e.set_track_pan(&track, p);
                }
                if let Some(m) = mute {
                    e.set_track_mute(&track, m);
                }
                if let Some(s) = solo {
                    e.set_track_solo(&track, s);
                }
                Ok(())
            }
            Command::SetMasterGain(g) => {
                e.set_master_gain(g);
                Ok(())
            }
            Command::ApplyMixer(config) => e.mixer_mut().apply_config(&config),
            Command::SetTempo(bpm) => {
                e.set_tempo(bpm);
                Ok(())
            }
            Command::SetInterpolation(q) => {
                e.set_interpolation(q);
                Ok(())
            }
        };
        if let Err(err) = result {
            // Errors are rare (unknown voice, bad mixer reference); the
            // allocation is acceptable there.
            let _ = self.errors.push(err.to_string());
        }
    }

    /// Applies queued commands and renders interleaved stereo into `out`.
    pub fn process(&mut self, out: &mut [f32]) {
        while let Ok(cmd) = self.commands.pop() {
            self.apply(cmd);
        }
        self.engine.process(out);
        let (mut l, mut r) = (0.0f32, 0.0f32);
        for f in out.as_chunks::<CHANNELS>().0 {
            l = l.max(f[0].abs());
            r = r.max(f[1].abs());
        }
        self.meters.add_peaks(l, r);
        self.meters.active.store(
            u32::try_from(self.engine.active_instances()).unwrap_or(u32::MAX),
            Ordering::Relaxed,
        );
        self.meters
            .frame
            .store(self.engine.current_frame(), Ordering::Relaxed);
    }
}
