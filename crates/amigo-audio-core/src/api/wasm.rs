//! `wasm-bindgen` bindings used by the AudioWorklet processor.
//!
//! Instance ids and frame positions cross the boundary as `f64` (exact up
//! to 2^53) so JavaScript can use plain numbers instead of `BigInt`.

use wasm_bindgen::prelude::*;

use crate::{AudioEngine, CHANNELS, ParamValue, Sample, VoiceParams};

fn js_err(err: impl std::fmt::Display) -> JsValue {
    JsValue::from_str(&err.to_string())
}

fn id_from_js(id: f64) -> u64 {
    if id.is_finite() && id >= 0.0 {
        id as u64
    } else {
        0
    }
}

/// Browser-facing wrapper around [`AudioEngine`].
#[wasm_bindgen]
pub struct WebAudioEngine {
    inner: AudioEngine,
    scratch: Vec<f32>,
}

#[wasm_bindgen]
impl WebAudioEngine {
    /// Creates an engine.
    #[wasm_bindgen(constructor)]
    pub fn new(sample_rate: u32, buffer_size: usize) -> WebAudioEngine {
        WebAudioEngine {
            inner: AudioEngine::new(sample_rate, buffer_size),
            scratch: vec![0.0; buffer_size.max(1) * CHANNELS],
        }
    }

    /// Output sample rate.
    pub fn sample_rate(&self) -> u32 {
        self.inner.sample_rate()
    }

    /// Frames rendered so far.
    pub fn current_frame(&self) -> f64 {
        self.inner.current_frame() as f64
    }

    /// Number of sounding instances.
    pub fn active_instances(&self) -> u32 {
        self.inner.active_instances() as u32
    }

    /// Decodes an encoded audio file and registers it under `key`.
    pub fn load_sample(&mut self, key: &str, bytes: &[u8]) -> Result<(), JsValue> {
        self.inner.load_sample_bytes(key, bytes).map_err(js_err)
    }

    /// Registers already decoded interleaved PCM under `key`.
    pub fn load_sample_pcm(
        &mut self,
        key: &str,
        interleaved: &[f32],
        channels: usize,
        sample_rate: u32,
    ) -> Result<(), JsValue> {
        let sample =
            Sample::from_interleaved(interleaved, channels, sample_rate).map_err(js_err)?;
        self.inner.load_sample(key, sample);
        Ok(())
    }

    /// Whether a sample is registered.
    pub fn has_sample(&self, key: &str) -> bool {
        self.inner.has_sample(key)
    }

    /// Loads a voice from its JSON definition.
    pub fn load_voice_json(&mut self, id: &str, json: &str) -> Result<(), JsValue> {
        self.inner.load_voice_json(id, json).map_err(js_err)
    }

    /// Unloads a voice.
    pub fn unload_voice(&mut self, id: &str) {
        self.inner.unload_voice(id);
    }

    /// Triggers a voice now; returns the instance id.
    pub fn trigger(&mut self, voice_id: &str, params_json: &str) -> Result<f64, JsValue> {
        let params = VoiceParams::from_json(params_json).map_err(js_err)?;
        self.inner
            .trigger(voice_id, params)
            .map(|id| id as f64)
            .map_err(js_err)
    }

    /// Triggers a voice now with a caller-provided instance id.
    pub fn trigger_with_id(
        &mut self,
        voice_id: &str,
        params_json: &str,
        instance_id: f64,
    ) -> Result<(), JsValue> {
        let params = VoiceParams::from_json(params_json).map_err(js_err)?;
        self.inner
            .trigger_with_id(voice_id, params, id_from_js(instance_id))
            .map_err(js_err)
    }

    /// Schedules a trigger at an absolute engine frame.
    pub fn schedule_trigger(
        &mut self,
        frame: f64,
        voice_id: &str,
        params_json: &str,
        instance_id: f64,
    ) -> Result<(), JsValue> {
        let params = VoiceParams::from_json(params_json).map_err(js_err)?;
        self.inner
            .schedule_trigger_with_id(id_from_js(frame), voice_id, params, id_from_js(instance_id))
            .map_err(js_err)
    }

    /// Schedules a note-off at an absolute engine frame.
    pub fn schedule_release(&mut self, frame: f64, instance_id: f64) {
        self.inner
            .schedule_release(id_from_js(frame), id_from_js(instance_id));
    }

    /// Note-off.
    pub fn release(&mut self, instance_id: f64) {
        self.inner.release(id_from_js(instance_id));
    }

    /// Stops an instance.
    pub fn stop(&mut self, instance_id: f64) {
        self.inner.stop(id_from_js(instance_id));
    }

    /// Stops everything and clears scheduled events.
    pub fn stop_all(&mut self) {
        self.inner.stop_all();
    }

    /// Sets a parameter (`value_json`: number, bool or string as JSON).
    pub fn set_instance_param(
        &mut self,
        instance_id: f64,
        param: &str,
        value_json: &str,
    ) -> Result<(), JsValue> {
        let value: ParamValue = serde_json::from_str(value_json).map_err(js_err)?;
        self.inner
            .set_instance_param(id_from_js(instance_id), param, value);
        Ok(())
    }

    /// Track gain.
    pub fn set_track_gain(&mut self, track_id: &str, gain: f32) {
        self.inner.set_track_gain(track_id, gain);
    }

    /// Track pan.
    pub fn set_track_pan(&mut self, track_id: &str, pan: f32) {
        self.inner.set_track_pan(track_id, pan);
    }

    /// Track mute.
    pub fn set_track_mute(&mut self, track_id: &str, mute: bool) {
        self.inner.set_track_mute(track_id, mute);
    }

    /// Track solo.
    pub fn set_track_solo(&mut self, track_id: &str, solo: bool) {
        self.inner.set_track_solo(track_id, solo);
    }

    /// Master gain.
    pub fn set_master_gain(&mut self, gain: f32) {
        self.inner.set_master_gain(gain);
    }

    /// Tempo in BPM.
    pub fn set_tempo(&mut self, bpm: f32) {
        self.inner.set_tempo(bpm);
    }

    /// Resampling quality: `"linear"`, `"hermite"` or `"sinc"`.
    pub fn set_interpolation(&mut self, quality: &str) -> Result<(), JsValue> {
        let q: crate::sample::Interpolation =
            serde_json::from_str(&format!("\"{quality}\"")).map_err(js_err)?;
        self.inner.set_interpolation(q);
        Ok(())
    }

    /// Applies a mixer configuration (tracks, busses, sends, master FX).
    pub fn apply_mixer_json(&mut self, json: &str) -> Result<(), JsValue> {
        let config: crate::MixerConfig = serde_json::from_str(json).map_err(js_err)?;
        self.inner.mixer_mut().apply_config(&config).map_err(js_err)
    }

    /// Renders interleaved stereo into `output`.
    pub fn process(&mut self, output: &mut [f32]) {
        self.inner.process(output);
    }

    /// Renders into two planar channel buffers of equal length (the layout
    /// of AudioWorklet outputs).
    pub fn process_planar(&mut self, left: &mut [f32], right: &mut [f32]) {
        let frames = left.len().min(right.len());
        if self.scratch.len() < frames * CHANNELS {
            self.scratch.resize(frames * CHANNELS, 0.0);
        }
        let buf = &mut self.scratch[..frames * CHANNELS];
        self.inner.process(buf);
        for (i, frame) in buf.as_chunks::<CHANNELS>().0.iter().enumerate() {
            left[i] = frame[0];
            right[i] = frame[1];
        }
    }
}

/// Decoded audio returned by [`decode_audio`].
#[wasm_bindgen]
pub struct DecodedAudio {
    sample_rate: u32,
    channels: usize,
    interleaved: Vec<f32>,
}

#[wasm_bindgen]
impl DecodedAudio {
    /// Sample rate in Hz.
    #[wasm_bindgen(getter)]
    pub fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    /// Number of channels.
    #[wasm_bindgen(getter)]
    pub fn channels(&self) -> usize {
        self.channels
    }

    /// Number of frames.
    #[wasm_bindgen(getter)]
    pub fn frames(&self) -> usize {
        self.interleaved.len() / self.channels.max(1)
    }

    /// Interleaved samples (copied into a `Float32Array`).
    pub fn interleaved(&self) -> Vec<f32> {
        self.interleaved.clone()
    }

    /// Mono mixdown (copied into a `Float32Array`).
    pub fn mono(&self) -> Vec<f32> {
        let channels = self.channels.max(1);
        let scale = 1.0 / channels as f32;
        self.interleaved
            .chunks(channels)
            .map(|frame| frame.iter().sum::<f32>() * scale)
            .collect()
    }
}

/// Decodes an encoded audio file (WAV/FLAC/AIFF/OGG/MP3) on the main
/// thread, e.g. for waveform display.
#[wasm_bindgen]
pub fn decode_audio(bytes: &[u8]) -> Result<DecodedAudio, JsValue> {
    let sample = crate::sample::decode(bytes, None).map_err(js_err)?;
    Ok(DecodedAudio {
        sample_rate: sample.sample_rate(),
        channels: sample.channel_count(),
        interleaved: sample.to_interleaved(),
    })
}

/// Hann-windowed STFT in dB (`frames × bins`, row-major) for spectrogram
/// views. Returns `[frames, bins, ...data]` to avoid a wrapper object.
#[wasm_bindgen]
pub fn spectrogram_db(samples: &[f32], sample_rate: u32, fft_size: usize, hop: usize) -> Vec<f32> {
    let s = crate::analysis::spectrogram(samples, sample_rate, fft_size, hop);
    let mut out = Vec::with_capacity(2 + s.data.len());
    out.push(s.frames as f32);
    out.push(s.bins as f32);
    out.extend_from_slice(&s.data);
    out
}

/// Magnitude response (linear) of a filter config (JSON) at `freqs` Hz.
#[wasm_bindgen]
pub fn filter_response(
    config_json: &str,
    sample_rate: u32,
    freqs: &[f32],
) -> Result<Vec<f32>, JsValue> {
    let config: crate::filter::FilterConfig = serde_json::from_str(config_json).map_err(js_err)?;
    Ok(freqs
        .iter()
        .map(|&f| config.magnitude(f, sample_rate))
        .collect())
}

/// Runs beat, onset, loop and silence analysis on mono samples; returns
/// the `FullAnalysis` as JSON (camelCase).
#[wasm_bindgen]
pub fn analyze_audio(samples: &[f32], sample_rate: u32) -> String {
    serde_json::to_string(&crate::analysis::analyze_all(samples, sample_rate))
        .expect("analysis serializes")
}

/// Loop suggestions with a known BPM (`bpm <= 0` = unknown), as JSON.
#[wasm_bindgen]
pub fn suggest_loops(samples: &[f32], sample_rate: u32, bpm: f32) -> String {
    let bpm = (bpm > 0.0).then_some(bpm);
    serde_json::to_string(&crate::analysis::suggest_loop_points(
        samples,
        sample_rate,
        bpm,
    ))
    .expect("loop suggestions serialize")
}

/// Encodes interleaved samples as a 16-bit WAV file (e.g. for slices).
#[wasm_bindgen]
pub fn encode_wav16(
    interleaved: &[f32],
    channels: u16,
    sample_rate: u32,
) -> Result<Vec<u8>, JsValue> {
    crate::sample::encode_wav(
        interleaved,
        channels,
        sample_rate,
        crate::sample::WavBitDepth::Int16,
    )
    .map_err(js_err)
}
