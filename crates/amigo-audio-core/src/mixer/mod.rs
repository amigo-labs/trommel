//! Mixer: tracks → master.
//!
//! Every loaded voice gets a track with the voice's name. Tracks have gain,
//! pan, mute and solo; the master bus has a gain.

use std::collections::BTreeMap;

use crate::math::pan_gains;

/// Identifier of a mixer track (by convention the voice name).
pub type TrackId = String;

/// A mixer track.
#[derive(Debug, Clone)]
pub struct Track {
    /// Linear gain.
    pub gain: f32,
    /// Balance `-1..=1` (constant power).
    pub pan: f32,
    /// Track is silent.
    pub mute: bool,
    /// When any track is soloed, only soloed tracks are audible.
    pub solo: bool,
    buffer: Vec<f32>,
}

impl Track {
    fn new(block_size: usize) -> Self {
        Self {
            gain: 1.0,
            pan: 0.0,
            mute: false,
            solo: false,
            buffer: vec![0.0; block_size * crate::CHANNELS],
        }
    }
}

/// Track/master mixer. Processing order is deterministic (track creation
/// order).
#[derive(Debug, Clone)]
pub struct Mixer {
    names: BTreeMap<TrackId, usize>,
    tracks: Vec<Track>,
    master_gain: f32,
    block_size: usize,
}

impl Mixer {
    /// Creates a mixer whose buffers hold `block_size` frames.
    pub fn new(block_size: usize) -> Self {
        Self {
            names: BTreeMap::new(),
            tracks: Vec::new(),
            master_gain: 1.0,
            block_size,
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

    /// Input buffer of a track for the current block (interleaved stereo).
    pub(crate) fn track_input(&mut self, index: usize, frames: usize) -> &mut [f32] {
        &mut self.tracks[index].buffer[..frames * crate::CHANNELS]
    }

    /// Clears the first `frames` frames of every track buffer.
    pub(crate) fn begin_block(&mut self, frames: usize) {
        for t in &mut self.tracks {
            t.buffer[..frames * crate::CHANNELS].fill(0.0);
        }
    }

    /// Sums all tracks into `output` (interleaved stereo, overwritten).
    pub(crate) fn mix_into(&mut self, output: &mut [f32]) {
        output.fill(0.0);
        let frames = output.len() / crate::CHANNELS;
        let any_solo = self.tracks.iter().any(|t| t.solo);
        for t in &self.tracks {
            if t.mute || (any_solo && !t.solo) {
                continue;
            }
            let (pl, pr) = balance_gains(t.pan);
            let (gl, gr) = (t.gain * pl, t.gain * pr);
            let input = t.buffer[..frames * crate::CHANNELS].as_chunks::<2>().0;
            for (out, input) in output.as_chunks_mut::<2>().0.iter_mut().zip(input) {
                out[0] += input[0] * gl;
                out[1] += input[1] * gr;
            }
        }
        let master = self.master_gain;
        if master != 1.0 {
            for s in output.iter_mut() {
                *s *= master;
            }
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
        let mut m = Mixer::new(4);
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
    fn balance_hard_left() {
        let (l, r) = balance_gains(-1.0);
        assert_eq!(l, 1.0);
        assert!(r.abs() < 1e-6);
        assert_eq!(balance_gains(0.0), (1.0, 1.0));
    }
}
