//! Audio decoding via `symphonia`.

use std::io::Cursor;

use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{CODEC_TYPE_NULL, DecoderOptions};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

use super::Sample;
use crate::{EngineError, Result};

/// Decodes an in-memory audio file (WAV, FLAC, AIFF, OGG Vorbis, MP3).
///
/// `extension_hint` (e.g. `"wav"`) speeds up format detection but is
/// optional — the format is detected from the file header.
pub fn decode(bytes: &[u8], extension_hint: Option<&str>) -> Result<Sample> {
    let err = |e: SymphoniaError| EngineError::Decode(e.to_string());
    let source = MediaSourceStream::new(Box::new(Cursor::new(bytes.to_vec())), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = extension_hint {
        hint.with_extension(ext);
    }
    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            source,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(err)?;
    let mut format = probed.format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .ok_or_else(|| EngineError::Decode("no audio track".into()))?;
    let track_id = track.id;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(err)?;

    let mut interleaved: Vec<f32> = Vec::new();
    let mut channel_count = track.codec_params.channels.map(|c| c.count());
    let mut sample_rate = track.codec_params.sample_rate;

    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymphoniaError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                break;
            }
            Err(SymphoniaError::ResetRequired) => break,
            Err(e) => return Err(err(e)),
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            // Skip corrupt packets, as recommended by symphonia.
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(e) => return Err(err(e)),
        };
        let spec = *decoded.spec();
        channel_count.get_or_insert(spec.channels.count());
        sample_rate.get_or_insert(spec.rate);
        let mut buf = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
        buf.copy_interleaved_ref(decoded);
        interleaved.extend_from_slice(buf.samples());
    }

    let channel_count =
        channel_count.ok_or_else(|| EngineError::Decode("unknown channel count".into()))?;
    let sample_rate =
        sample_rate.ok_or_else(|| EngineError::Decode("unknown sample rate".into()))?;
    Sample::from_interleaved(&interleaved, channel_count, sample_rate)
}

/// Decodes an audio file from disk.
pub fn decode_file(path: impl AsRef<std::path::Path>) -> Result<Sample> {
    let path = path.as_ref();
    let bytes = std::fs::read(path)?;
    decode(&bytes, path.extension().and_then(|e| e.to_str()))
}
