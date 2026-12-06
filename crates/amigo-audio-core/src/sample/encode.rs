//! Audio encoding. WAV via `hound` (pure Rust, deterministic).

use std::io::Cursor;

use crate::{EngineError, Result};

/// PCM bit depth for WAV export.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WavBitDepth {
    /// 16-bit integer PCM.
    Int16,
    /// 24-bit integer PCM.
    Int24,
    /// 32-bit float PCM.
    Float32,
}

/// Encodes interleaved `f32` audio as a WAV file in memory.
pub fn encode_wav(
    interleaved: &[f32],
    channels: u16,
    sample_rate: u32,
    depth: WavBitDepth,
) -> Result<Vec<u8>> {
    let err = |e: hound::Error| EngineError::Encode(e.to_string());
    let (bits_per_sample, sample_format) = match depth {
        WavBitDepth::Int16 => (16, hound::SampleFormat::Int),
        WavBitDepth::Int24 => (24, hound::SampleFormat::Int),
        WavBitDepth::Float32 => (32, hound::SampleFormat::Float),
    };
    let spec = hound::WavSpec {
        channels,
        sample_rate,
        bits_per_sample,
        sample_format,
    };
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut writer = hound::WavWriter::new(&mut cursor, spec).map_err(err)?;
        for &s in interleaved {
            let s = s.clamp(-1.0, 1.0);
            match depth {
                WavBitDepth::Int16 => writer.write_sample(quantize(s, 32_767.0) as i16),
                WavBitDepth::Int24 => writer.write_sample(quantize(s, 8_388_607.0)),
                WavBitDepth::Float32 => writer.write_sample(s),
            }
            .map_err(err)?;
        }
        writer.finalize().map_err(err)?;
    }
    Ok(cursor.into_inner())
}

/// Encodes and writes a WAV file to disk.
pub fn write_wav(
    path: impl AsRef<std::path::Path>,
    interleaved: &[f32],
    channels: u16,
    sample_rate: u32,
    depth: WavBitDepth,
) -> Result<()> {
    let bytes = encode_wav(interleaved, channels, sample_rate, depth)?;
    std::fs::write(path, bytes)?;
    Ok(())
}

/// Round-half-away-from-zero quantisation; deterministic on all platforms.
fn quantize(s: f32, scale: f32) -> i32 {
    (s * scale).round() as i32
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sample::decode;

    #[test]
    fn wav_roundtrip_float() {
        let data: Vec<f32> = (0..64).map(|i| (i as f32 / 64.0) - 0.5).collect();
        let bytes = encode_wav(&data, 2, 44_100, WavBitDepth::Float32).unwrap();
        let s = decode(&bytes, Some("wav")).unwrap();
        assert_eq!(s.channel_count(), 2);
        assert_eq!(s.sample_rate(), 44_100);
        assert_eq!(s.to_interleaved(), data);
    }

    #[test]
    fn wav_roundtrip_int16() {
        let data: Vec<f32> = (0..100).map(|i| ((i as f32) * 0.37).sin() * 0.8).collect();
        let bytes = encode_wav(&data, 1, 22_050, WavBitDepth::Int16).unwrap();
        let s = decode(&bytes, None).unwrap();
        assert_eq!(s.frames(), 100);
        for (a, b) in s.channel(0).iter().zip(&data) {
            assert!((a - b).abs() < 1.0 / 16_000.0);
        }
    }

    #[test]
    fn wav_roundtrip_int24() {
        let data = [0.0, 0.5, -0.5, 0.999];
        let bytes = encode_wav(&data, 1, 48_000, WavBitDepth::Int24).unwrap();
        let s = decode(&bytes, Some("wav")).unwrap();
        for (a, b) in s.channel(0).iter().zip(&data) {
            assert!((a - b).abs() < 1e-6);
        }
    }

    #[test]
    fn decode_garbage_fails() {
        assert!(decode(b"definitely not audio", None).is_err());
    }
}
