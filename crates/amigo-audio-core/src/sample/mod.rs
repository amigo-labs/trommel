//! Sample data: decoding, encoding and playback.

mod decode;
mod encode;
mod player;

pub use decode::{decode, decode_file};
pub use encode::{WavBitDepth, encode_wav, write_wav};
pub use player::{Interpolation, PlayerConfig, SamplePlayer};

use crate::{EngineError, Result};

/// Decoded audio in planar `f32` representation (`-1..=1`).
#[derive(Debug, Clone, PartialEq)]
pub struct Sample {
    channels: Vec<Vec<f32>>,
    sample_rate: u32,
}

impl Sample {
    /// Builds a sample from planar channel data. All channels must have the
    /// same length and there must be at least one channel.
    pub fn from_planar(channels: Vec<Vec<f32>>, sample_rate: u32) -> Result<Self> {
        if channels.is_empty() {
            return Err(EngineError::Decode("sample has no channels".into()));
        }
        if sample_rate == 0 {
            return Err(EngineError::Decode("sample rate must be > 0".into()));
        }
        let len = channels[0].len();
        if channels.iter().any(|c| c.len() != len) {
            return Err(EngineError::Decode("channel lengths differ".into()));
        }
        Ok(Self {
            channels,
            sample_rate,
        })
    }

    /// Builds a mono sample.
    pub fn mono(data: Vec<f32>, sample_rate: u32) -> Result<Self> {
        Self::from_planar(vec![data], sample_rate)
    }

    /// Builds a sample from interleaved data.
    pub fn from_interleaved(data: &[f32], channel_count: usize, sample_rate: u32) -> Result<Self> {
        if channel_count == 0 || !data.len().is_multiple_of(channel_count) {
            return Err(EngineError::Decode("invalid interleaved layout".into()));
        }
        let frames = data.len() / channel_count;
        let mut channels = vec![Vec::with_capacity(frames); channel_count];
        for frame in data.chunks_exact(channel_count) {
            for (c, &s) in frame.iter().enumerate() {
                channels[c].push(s);
            }
        }
        Self::from_planar(channels, sample_rate)
    }

    /// Number of frames.
    pub fn frames(&self) -> usize {
        self.channels[0].len()
    }

    /// Number of channels.
    pub fn channel_count(&self) -> usize {
        self.channels.len()
    }

    /// Sample rate in Hz.
    pub fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    /// Data of one channel.
    pub fn channel(&self, index: usize) -> &[f32] {
        &self.channels[index]
    }

    /// Duration in seconds.
    pub fn duration_secs(&self) -> f64 {
        self.frames() as f64 / f64::from(self.sample_rate)
    }

    /// Mono mixdown (average of all channels).
    pub fn to_mono(&self) -> Vec<f32> {
        if self.channels.len() == 1 {
            return self.channels[0].clone();
        }
        let scale = 1.0 / self.channels.len() as f32;
        (0..self.frames())
            .map(|i| self.channels.iter().map(|c| c[i]).sum::<f32>() * scale)
            .collect()
    }

    /// Interleaved copy of the data.
    pub fn to_interleaved(&self) -> Vec<f32> {
        let mut out = Vec::with_capacity(self.frames() * self.channel_count());
        for i in 0..self.frames() {
            for c in &self.channels {
                out.push(c[i]);
            }
        }
        out
    }

    /// Left/right frame at an integer index. Mono samples are duplicated,
    /// channels beyond the second are ignored.
    #[inline]
    pub(crate) fn stereo_at(&self, index: usize) -> (f32, f32) {
        let l = self.channels[0][index];
        let r = self.channels.get(1).map_or(l, |c| c[index]);
        (l, r)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interleaved_roundtrip() {
        let data = [0.1, -0.1, 0.2, -0.2, 0.3, -0.3];
        let s = Sample::from_interleaved(&data, 2, 48_000).unwrap();
        assert_eq!(s.frames(), 3);
        assert_eq!(s.channel(1), &[-0.1, -0.2, -0.3]);
        assert_eq!(s.to_interleaved(), data);
        assert_eq!(s.to_mono(), vec![0.0, 0.0, 0.0]);
    }

    #[test]
    fn rejects_bad_layouts() {
        assert!(Sample::from_planar(vec![], 44_100).is_err());
        assert!(Sample::from_planar(vec![vec![0.0], vec![]], 44_100).is_err());
        assert!(Sample::mono(vec![0.0], 0).is_err());
        assert!(Sample::from_interleaved(&[0.0; 3], 2, 44_100).is_err());
    }
}
