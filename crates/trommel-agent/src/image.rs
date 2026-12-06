//! Waveform and spectrogram images for multimodal agents (PNG, RGB).
//! Colours match the editor's sample view.

use amigo_audio_core::analysis::spectrogram;

use crate::AgentError;

const BG: [u8; 3] = [0x0b, 0x0b, 0x10];
const WAVE: [u8; 3] = [0x4d, 0xd4, 0xac];
const AXIS: [u8; 3] = [0x33, 0x33, 0x40];
const MARKER: [u8; 3] = [0xf9, 0xe2, 0xaf];
/// Lowest frequency drawn on the log axis.
pub const SPECTROGRAM_MIN_HZ: f32 = 30.0;

/// An RGB canvas.
pub struct Canvas {
    width: usize,
    height: usize,
    data: Vec<u8>,
}

impl Canvas {
    fn new(width: usize, height: usize) -> Self {
        let mut data = Vec::with_capacity(width * height * 3);
        for _ in 0..width * height {
            data.extend_from_slice(&BG);
        }
        Self {
            width,
            height,
            data,
        }
    }

    fn set(&mut self, x: usize, y: usize, c: [u8; 3]) {
        if x < self.width && y < self.height {
            let o = (y * self.width + x) * 3;
            self.data[o..o + 3].copy_from_slice(&c);
        }
    }

    fn vline(&mut self, x: usize, c: [u8; 3]) {
        for y in 0..self.height {
            self.set(x, y, c);
        }
    }

    /// Encodes as PNG.
    pub fn png(&self) -> Result<Vec<u8>, AgentError> {
        let mut out = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut out, self.width as u32, self.height as u32);
            enc.set_color(png::ColorType::Rgb);
            enc.set_depth(png::BitDepth::Eight);
            let mut w = enc
                .write_header()
                .map_err(|e| AgentError::new(format!("png: {e}")))?;
            w.write_image_data(&self.data)
                .map_err(|e| AgentError::new(format!("png: {e}")))?;
        }
        Ok(out)
    }
}

fn clamp_size(width: usize, height: usize) -> (usize, usize) {
    (width.clamp(64, 2048), height.clamp(32, 1024))
}

/// Draws a mono signal's min/max envelope between `from` and `to`
/// seconds, with vertical markers at `markers` (seconds).
pub fn waveform(
    samples: &[f32],
    sample_rate: u32,
    from: f64,
    to: f64,
    width: usize,
    height: usize,
    markers: &[f64],
) -> Canvas {
    let (w, h) = clamp_size(width, height);
    let mut c = Canvas::new(w, h);
    let mid = h / 2;
    for x in 0..w {
        c.set(x, mid, AXIS);
    }
    let sr = f64::from(sample_rate);
    let span = (to - from).max(1e-6);
    for x in 0..w {
        let a = ((from + span * x as f64 / w as f64) * sr).max(0.0) as usize;
        let b = (((from + span * (x + 1) as f64 / w as f64) * sr) as usize).max(a + 1);
        let slice = &samples[a.min(samples.len())..b.min(samples.len())];
        if slice.is_empty() {
            continue;
        }
        let (mut lo, mut hi) = (f32::MAX, f32::MIN);
        for &s in slice {
            lo = lo.min(s);
            hi = hi.max(s);
        }
        let to_y = |v: f32| {
            let v = v.clamp(-1.0, 1.0);
            ((1.0 - v) * 0.5 * (h - 1) as f32).round() as usize
        };
        for y in to_y(hi)..=to_y(lo) {
            c.set(x, y, WAVE);
        }
    }
    for &m in markers {
        if m >= from && m < to {
            c.vline(((m - from) / span * w as f64) as usize, MARKER);
        }
    }
    c
}

/// Draws a log-frequency spectrogram (30 Hz … Nyquist, −100 … 0 dB).
pub fn spectrogram_image(
    samples: &[f32],
    sample_rate: u32,
    from: f64,
    to: f64,
    width: usize,
    height: usize,
) -> Canvas {
    let (w, h) = clamp_size(width, height);
    let mut c = Canvas::new(w, h);
    let sr = f64::from(sample_rate);
    let a = ((from * sr).max(0.0) as usize).min(samples.len());
    let b = ((to * sr).max(0.0) as usize).clamp(a, samples.len());
    let part = &samples[a..b];
    if part.is_empty() {
        return c;
    }
    // Aim for about one STFT frame per pixel column.
    let hop = (part.len() / w).clamp(32, 2048);
    let spec = spectrogram(part, sample_rate, 2048, hop);
    if spec.frames == 0 {
        return c;
    }
    let nyquist = sample_rate as f32 / 2.0;
    for y in 0..h {
        let freq = SPECTROGRAM_MIN_HZ
            * (nyquist / SPECTROGRAM_MIN_HZ).powf(1.0 - y as f32 / (h - 1) as f32);
        let bin = ((freq / nyquist) * (spec.bins - 1) as f32).round() as usize;
        let bin = bin.min(spec.bins - 1);
        for x in 0..w {
            let frame = (x * spec.frames / w).min(spec.frames - 1);
            let db = spec.data[frame * spec.bins + bin];
            let v = ((db + 100.0) / 100.0).clamp(0.0, 1.0);
            c.set(
                x,
                y,
                [
                    (255.0 * (v * 1.6).min(1.0)) as u8,
                    (255.0 * (v * 1.4 - 0.5).clamp(0.0, 1.0)) as u8,
                    (255.0 * ((0.6 - (v - 0.35).abs()).max(0.0) * 1.2).min(1.0)) as u8,
                ],
            );
        }
    }
    c
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn png_signature_and_size() {
        let s: Vec<f32> = (0..4800).map(|i| (i as f32 * 0.05).sin()).collect();
        let png = waveform(&s, 48_000, 0.0, 0.1, 200, 100, &[0.05])
            .png()
            .unwrap();
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
        // IHDR width/height (big endian) at bytes 16..24.
        assert_eq!(u32::from_be_bytes(png[16..20].try_into().unwrap()), 200);
        assert_eq!(u32::from_be_bytes(png[20..24].try_into().unwrap()), 100);
        let spec = spectrogram_image(&s, 48_000, 0.0, 0.1, 10, 10)
            .png()
            .unwrap();
        assert_eq!(u32::from_be_bytes(spec[16..20].try_into().unwrap()), 64);
    }
}
