//! Mixer: tracks → (sends → busses) → master.
//!
//! Every loaded voice gets a track with the voice's name. Per block:
//! 1. voice instances render into their track buffers,
//! 2. track FX run,
//! 3. track gain/pan (post-fader) feed the master and the track's sends,
//! 4. busses run their FX and gain into the master,
//! 5. master gain, then master FX (e.g. a limiter).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::fx::{AudioEffect, FxConfig};
use crate::math::pan_gains;
use crate::{CHANNELS, EngineError, Result};

/// Identifier of a mixer track (by convention the voice name).
pub type TrackId = String;

/// Identifier of a bus.
pub type BusId = String;

/// A send from a track to a bus.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SendSlot {
    /// Bus index.
    pub bus: usize,
    /// Linear send level.
    pub amount: f32,
}

/// A mixer track.
#[derive(Debug)]
pub struct Track {
    /// Linear gain.
    pub gain: f32,
    /// Balance `-1..=1`.
    pub pan: f32,
    /// Track is silent.
    pub mute: bool,
    /// When any track is soloed, only soloed tracks are audible.
    pub solo: bool,
    fx: Vec<Box<dyn AudioEffect>>,
    sends: Vec<SendSlot>,
    buffer: Vec<f32>,
}

impl Track {
    fn new(block_size: usize) -> Self {
        Self {
            gain: 1.0,
            pan: 0.0,
            mute: false,
            solo: false,
            fx: Vec::new(),
            sends: Vec::new(),
            buffer: vec![0.0; block_size * CHANNELS],
        }
    }

    /// Sends of this track.
    pub fn sends(&self) -> &[SendSlot] {
        &self.sends
    }

    /// Number of track FX.
    pub fn fx_count(&self) -> usize {
        self.fx.len()
    }
}

/// An effect/send bus.
#[derive(Debug)]
pub struct Bus {
    /// Linear gain.
    pub gain: f32,
    fx: Vec<Box<dyn AudioEffect>>,
    buffer: Vec<f32>,
}

/// Declarative mixer setup, e.g. from `definePattern({ mixer })`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MixerConfig {
    /// Track settings by track id.
    #[serde(default)]
    pub tracks: BTreeMap<TrackId, TrackConfig>,
    /// Busses by id.
    #[serde(default)]
    pub busses: BTreeMap<BusId, BusConfig>,
    /// Master bus.
    #[serde(default)]
    pub master: Option<BusConfig>,
}

/// Settings of one track; unset fields keep their value.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackConfig {
    /// Linear gain.
    pub gain: Option<f32>,
    /// Balance.
    pub pan: Option<f32>,
    /// Mute.
    pub mute: Option<bool>,
    /// Solo.
    pub solo: Option<bool>,
    /// Track FX (replaces existing FX).
    pub fx: Option<Vec<FxConfig>>,
    /// Send levels by bus id (replaces existing sends).
    pub sends: Option<BTreeMap<BusId, f32>>,
}

/// Settings of a bus or the master.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BusConfig {
    /// Linear gain.
    pub gain: Option<f32>,
    /// FX (replaces existing FX).
    pub fx: Option<Vec<FxConfig>>,
}

/// Track/bus/master mixer. Processing order is deterministic (creation
/// order).
#[derive(Debug)]
pub struct Mixer {
    names: BTreeMap<TrackId, usize>,
    tracks: Vec<Track>,
    bus_names: BTreeMap<BusId, usize>,
    busses: Vec<Bus>,
    master_gain: f32,
    master_fx: Vec<Box<dyn AudioEffect>>,
    block_size: usize,
    sample_rate: u32,
    tempo: f32,
}

fn build_chain(
    configs: &[FxConfig],
    sample_rate: u32,
    bpm: f32,
) -> Result<Vec<Box<dyn AudioEffect>>> {
    configs.iter().map(|c| c.build(sample_rate, bpm)).collect()
}

impl Mixer {
    /// Creates a mixer whose buffers hold `block_size` frames.
    pub fn new(block_size: usize, sample_rate: u32) -> Self {
        Self {
            names: BTreeMap::new(),
            tracks: Vec::new(),
            bus_names: BTreeMap::new(),
            busses: Vec::new(),
            master_gain: 1.0,
            master_fx: Vec::new(),
            block_size,
            sample_rate,
            tempo: crate::engine::DEFAULT_TEMPO,
        }
    }

    /// Returns the index of a track, creating it if necessary.
    pub fn ensure_track(&mut self, id: &str) -> usize {
        if let Some(&index) = self.names.get(id) {
            return index;
        }
        let index = self.tracks.len();
        self.tracks.push(Track::new(self.block_size));
        self.names.insert(id.to_owned(), index);
        index
    }

    /// Returns the index of a bus, creating it if necessary.
    pub fn ensure_bus(&mut self, id: &str) -> usize {
        if let Some(&index) = self.bus_names.get(id) {
            return index;
        }
        let index = self.busses.len();
        self.busses.push(Bus {
            gain: 1.0,
            fx: Vec::new(),
            buffer: vec![0.0; self.block_size * CHANNELS],
        });
        self.bus_names.insert(id.to_owned(), index);
        index
    }

    /// Index of an existing track.
    pub fn track_index(&self, id: &str) -> Option<usize> {
        self.names.get(id).copied()
    }

    /// Track by name.
    pub fn track(&self, id: &str) -> Option<&Track> {
        self.track_index(id).map(|i| &self.tracks[i])
    }

    /// Mutable track by name.
    pub fn track_mut(&mut self, id: &str) -> Option<&mut Track> {
        self.track_index(id).map(|i| &mut self.tracks[i])
    }

    /// Bus by name.
    pub fn bus(&self, id: &str) -> Option<&Bus> {
        self.bus_names.get(id).map(|&i| &self.busses[i])
    }

    /// Mutable bus by name.
    pub fn bus_mut(&mut self, id: &str) -> Option<&mut Bus> {
        self.bus_names.get(id).map(|&i| &mut self.busses[i])
    }

    /// Names of all tracks.
    pub fn track_names(&self) -> impl Iterator<Item = &str> {
        self.names.keys().map(String::as_str)
    }

    /// Master gain.
    pub fn master_gain(&self) -> f32 {
        self.master_gain
    }

    /// Sets the master gain.
    pub fn set_master_gain(&mut self, gain: f32) {
        self.master_gain = gain;
    }

    /// Sets (or with `amount <= 0` removes) a send from a track to a bus.
    /// Both are created if missing.
    pub fn set_send(&mut self, track: &str, bus: &str, amount: f32) {
        let bus = self.ensure_bus(bus);
        let t = self.ensure_track(track);
        let sends = &mut self.tracks[t].sends;
        sends.retain(|s| s.bus != bus);
        if amount > 0.0 {
            sends.push(SendSlot { bus, amount });
        }
    }

    /// Replaces the FX chain of a track.
    pub fn set_track_fx(&mut self, track: &str, fx: &[FxConfig]) -> Result<()> {
        let chain = build_chain(fx, self.sample_rate, self.tempo)?;
        let t = self.ensure_track(track);
        self.tracks[t].fx = chain;
        Ok(())
    }

    /// Replaces the FX chain of a bus (created if missing).
    pub fn set_bus_fx(&mut self, bus: &str, fx: &[FxConfig]) -> Result<()> {
        let chain = build_chain(fx, self.sample_rate, self.tempo)?;
        let b = self.ensure_bus(bus);
        self.busses[b].fx = chain;
        Ok(())
    }

    /// Replaces the master FX chain.
    pub fn set_master_fx(&mut self, fx: &[FxConfig]) -> Result<()> {
        self.master_fx = build_chain(fx, self.sample_rate, self.tempo)?;
        Ok(())
    }

    /// Propagates a tempo change to all mixer FX.
    pub fn set_tempo(&mut self, bpm: f32) {
        self.tempo = bpm;
        let chains = self
            .tracks
            .iter_mut()
            .map(|t| &mut t.fx)
            .chain(self.busses.iter_mut().map(|b| &mut b.fx))
            .chain(std::iter::once(&mut self.master_fx));
        for chain in chains {
            for fx in chain.iter_mut() {
                fx.set_tempo(bpm);
            }
        }
    }

    /// Applies a declarative configuration. Validation happens before any
    /// change, so a failing config leaves the mixer untouched.
    pub fn apply_config(&mut self, config: &MixerConfig) -> Result<()> {
        let all_fx = config
            .tracks
            .values()
            .filter_map(|t| t.fx.as_ref())
            .chain(config.busses.values().filter_map(|b| b.fx.as_ref()))
            .chain(config.master.iter().filter_map(|m| m.fx.as_ref()));
        for chain in all_fx {
            for fx in chain {
                fx.validate()?;
            }
        }
        for (id, value) in config
            .tracks
            .values()
            .flat_map(|t| t.sends.iter().flatten())
        {
            if !value.is_finite() || *value < 0.0 {
                return Err(EngineError::InvalidDefinition(format!(
                    "send to `{id}` must be >= 0"
                )));
            }
        }
        for (id, bus) in &config.busses {
            self.ensure_bus(id);
            if let Some(gain) = bus.gain {
                self.busses[self.bus_names[id]].gain = gain;
            }
            if let Some(fx) = &bus.fx {
                self.set_bus_fx(id, fx)?;
            }
        }
        for (id, track) in &config.tracks {
            let t = self.ensure_track(id);
            let tr = &mut self.tracks[t];
            if let Some(v) = track.gain {
                tr.gain = v;
            }
            if let Some(v) = track.pan {
                tr.pan = v;
            }
            if let Some(v) = track.mute {
                tr.mute = v;
            }
            if let Some(v) = track.solo {
                tr.solo = v;
            }
            if let Some(fx) = &track.fx {
                self.set_track_fx(id, fx)?;
            }
            if let Some(sends) = &track.sends {
                self.tracks[t].sends.clear();
                for (bus, amount) in sends {
                    self.set_send(id, bus, *amount);
                }
            }
        }
        if let Some(master) = &config.master {
            if let Some(gain) = master.gain {
                self.master_gain = gain;
            }
            if let Some(fx) = &master.fx {
                self.set_master_fx(fx)?;
            }
        }
        Ok(())
    }

    /// Input buffer of a track for the current block (interleaved stereo).
    pub(crate) fn track_input(&mut self, index: usize, frames: usize) -> &mut [f32] {
        &mut self.tracks[index].buffer[..frames * CHANNELS]
    }

    /// Clears the first `frames` frames of every track and bus buffer.
    pub(crate) fn begin_block(&mut self, frames: usize) {
        for t in &mut self.tracks {
            t.buffer[..frames * CHANNELS].fill(0.0);
        }
        for b in &mut self.busses {
            b.buffer[..frames * CHANNELS].fill(0.0);
        }
    }

    /// Mixes the current block into `output` (interleaved stereo,
    /// overwritten).
    pub(crate) fn mix_into(&mut self, output: &mut [f32]) {
        output.fill(0.0);
        let len = output.len();
        let sr = self.sample_rate;
        let any_solo = self.tracks.iter().any(|t| t.solo);
        for t in &mut self.tracks {
            if t.mute || (any_solo && !t.solo) {
                continue;
            }
            let buffer = &mut t.buffer[..len];
            for fx in &mut t.fx {
                fx.process(buffer, sr);
            }
            let (pl, pr) = balance_gains(t.pan);
            let (gl, gr) = (t.gain * pl, t.gain * pr);
            let input = buffer.as_chunks::<2>().0;
            for (out, frame) in output.as_chunks_mut::<2>().0.iter_mut().zip(input) {
                out[0] += frame[0] * gl;
                out[1] += frame[1] * gr;
            }
            for send in &t.sends {
                let bus = &mut self.busses[send.bus].buffer[..len];
                let (sl, sr_) = (gl * send.amount, gr * send.amount);
                for (b, frame) in bus.as_chunks_mut::<2>().0.iter_mut().zip(input) {
                    b[0] += frame[0] * sl;
                    b[1] += frame[1] * sr_;
                }
            }
        }
        for b in &mut self.busses {
            let buffer = &mut b.buffer[..len];
            for fx in &mut b.fx {
                fx.process(buffer, sr);
            }
            for (out, s) in output.iter_mut().zip(buffer.iter()) {
                *out += s * b.gain;
            }
        }
        let master = self.master_gain;
        if master != 1.0 {
            for s in output.iter_mut() {
                *s *= master;
            }
        }
        for fx in &mut self.master_fx {
            fx.process(output, sr);
        }
    }
}

/// Stereo balance: centre is unity on both sides, hard left/right silences
/// the opposite side (constant power normalised to the centre).
fn balance_gains(pan: f32) -> (f32, f32) {
    if pan == 0.0 {
        return (1.0, 1.0);
    }
    let (l, r) = pan_gains(pan);
    let norm = core::f32::consts::SQRT_2;
    ((l * norm).min(1.0), (r * norm).min(1.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sums_tracks_with_mute_and_solo() {
        let mut m = Mixer::new(4, 48_000);
        let a = m.ensure_track("a");
        let b = m.ensure_track("b");
        assert_eq!(m.ensure_track("a"), a);
        m.begin_block(2);
        m.track_input(a, 2).fill(0.25);
        m.track_input(b, 2).fill(0.5);
        let mut out = [9.0; 4];
        m.mix_into(&mut out);
        assert_eq!(out, [0.75; 4]);

        m.track_mut("b").unwrap().mute = true;
        m.mix_into(&mut out);
        assert_eq!(out, [0.25; 4]);

        m.track_mut("b").unwrap().mute = false;
        m.track_mut("b").unwrap().solo = true;
        m.set_master_gain(2.0);
        m.mix_into(&mut out);
        assert_eq!(out, [1.0; 4]);
    }

    #[test]
    fn sends_feed_busses_post_fader() {
        let mut m = Mixer::new(4, 48_000);
        let a = m.ensure_track("a");
        m.track_mut("a").unwrap().gain = 0.5;
        m.set_send("a", "fx", 0.5);
        m.bus_mut("fx").unwrap().gain = 2.0;
        m.begin_block(2);
        m.track_input(a, 2).fill(1.0);
        let mut out = [0.0; 4];
        m.mix_into(&mut out);
        // direct 0.5 + bus (0.5 * 0.5 * 2.0) = 1.0
        assert_eq!(out, [1.0; 4]);
        m.set_send("a", "fx", 0.0);
        assert!(m.track("a").unwrap().sends().is_empty());
    }

    #[test]
    fn config_applies_and_validates_atomically() {
        let mut m = Mixer::new(4, 48_000);
        let cfg: MixerConfig = serde_json::from_str(
            r#"{
                "tracks": {"kick": {"gain": 0.8, "pan": -0.2, "sends": {"verb": 0.3},
                                    "fx": [{"kind":"eq3","low":3,"mid":0,"high":0}]}},
                "busses": {"verb": {"gain": 0.7, "fx": [{"kind":"reverb"}]}},
                "master": {"gain": 0.9, "fx": [{"kind":"limiter"}]}
            }"#,
        )
        .unwrap();
        m.apply_config(&cfg).unwrap();
        let kick = m.track("kick").unwrap();
        assert_eq!((kick.gain, kick.pan, kick.fx_count()), (0.8, -0.2, 1));
        assert_eq!(kick.sends()[0].amount, 0.3);
        assert_eq!(m.bus("verb").unwrap().gain, 0.7);
        assert_eq!(m.master_gain(), 0.9);

        let bad: MixerConfig = serde_json::from_str(
            r#"{"tracks": {"snare": {"gain": 0.1}}, "master": {"fx": [{"kind":"limiter","ceiling":5}]}}"#,
        )
        .unwrap();
        assert!(m.apply_config(&bad).is_err());
        assert!(m.track("snare").is_none());
    }

    #[test]
    fn master_limiter_runs_last() {
        let mut m = Mixer::new(4, 48_000);
        let a = m.ensure_track("a");
        m.set_master_fx(&[FxConfig::Limiter {
            ceiling: -6.0,
            release: 0.05,
        }])
        .unwrap();
        m.set_master_gain(4.0);
        m.begin_block(2);
        m.track_input(a, 2).fill(1.0);
        let mut out = [0.0; 4];
        m.mix_into(&mut out);
        assert!(
            out.iter()
                .all(|s| *s <= crate::math::db_to_gain(-6.0) + 1e-6)
        );
    }

    #[test]
    fn balance_hard_left() {
        let (l, r) = balance_gains(-1.0);
        assert_eq!(l, 1.0);
        assert!(r.abs() < 1e-6);
        assert_eq!(balance_gains(0.0), (1.0, 1.0));
    }
}
