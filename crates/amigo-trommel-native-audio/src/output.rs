//! The cpal output stream and its device manager thread (default device,
//! reconnects after errors and device changes — desktop-native.md AC-05,
//! AC-06).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use amigo_audio_core::{AudioEngine, CHANNELS};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample, StreamConfig};

use crate::rt::RtState;
use crate::{BLOCK_SIZE, Shared};

/// How often the manager checks the default device while a stream runs.
const POLL: Duration = Duration::from_millis(500);
/// Retry interval while no stream could be opened.
const RETRY: Duration = Duration::from_secs(3);

fn pick_config(device: &cpal::Device, rate: u32) -> Option<(StreamConfig, SampleFormat)> {
    let rank = |f: SampleFormat| match f {
        SampleFormat::F32 => 0,
        SampleFormat::I32 => 1,
        SampleFormat::I16 => 2,
        SampleFormat::U16 => 3,
        _ => 9,
    };
    let mut best: Option<cpal::SupportedStreamConfig> = None;
    if let Ok(ranges) = device.supported_output_configs() {
        for r in ranges {
            if rank(r.sample_format()) == 9 || r.channels() == 0 {
                continue;
            }
            if let Some(c) = r.try_with_sample_rate(rate) {
                let better = best.as_ref().is_none_or(|b| {
                    (rank(c.sample_format()), c.channels() != 2)
                        < (rank(b.sample_format()), b.channels() != 2)
                });
                if better {
                    best = Some(c);
                }
            }
        }
    }
    let c = best.or_else(|| device.default_output_config().ok())?;
    if rank(c.sample_format()) == 9 {
        return None;
    }
    Some((c.config(), c.sample_format()))
}

fn build<T>(
    device: &cpal::Device,
    config: StreamConfig,
    state: Arc<Mutex<RtState>>,
    failed: Arc<AtomicBool>,
) -> Result<cpal::Stream, String>
where
    T: SizedSample + FromSample<f32>,
{
    let channels = usize::from(config.channels).max(1);
    let mut scratch = vec![0.0f32; 8192 * CHANNELS];
    device
        .build_output_stream::<T, _, _>(
            config,
            move |data: &mut [T], _| {
                let frames = data.len() / channels;
                if scratch.len() < frames * CHANNELS {
                    scratch.resize(frames * CHANNELS, 0.0);
                }
                let buf = &mut scratch[..frames * CHANNELS];
                match state.try_lock() {
                    Ok(mut st) => st.process(buf),
                    // Only the manager locks, and only while it swaps
                    // engines: output silence meanwhile.
                    Err(_) => buf.fill(0.0),
                }
                for (frame, src) in data.chunks_mut(channels).zip(buf.as_chunks::<CHANNELS>().0) {
                    if channels == 1 {
                        frame[0] = T::from_sample((src[0] + src[1]) * 0.5);
                    } else {
                        for (i, out) in frame.iter_mut().enumerate() {
                            *out = T::from_sample(src.get(i).copied().unwrap_or(0.0));
                        }
                    }
                }
            },
            move |_err| failed.store(true, Ordering::Relaxed),
            None,
        )
        .map_err(|e| e.to_string())
}

fn open(
    device: &cpal::Device,
    state: &Arc<Mutex<RtState>>,
    shared: &Shared,
    failed: &Arc<AtomicBool>,
) -> Result<cpal::Stream, String> {
    let rate = state
        .lock()
        .map_err(|_| "audio state poisoned")?
        .sample_rate();
    let (config, format) = pick_config(device, rate).ok_or("no usable output format")?;
    if config.sample_rate != rate {
        // The device cannot run at the engine's rate: start a fresh engine
        // at the device rate; the editor reloads voices (generation).
        let mut st = state.lock().map_err(|_| "audio state poisoned")?;
        st.replace_engine(AudioEngine::new(config.sample_rate, BLOCK_SIZE));
        shared.engine_reset(config.sample_rate);
    }
    failed.store(false, Ordering::Relaxed);
    let (s, f) = (state.clone(), failed.clone());
    let stream = match format {
        SampleFormat::F32 => build::<f32>(device, config, s, f),
        SampleFormat::I32 => build::<i32>(device, config, s, f),
        SampleFormat::I16 => build::<i16>(device, config, s, f),
        SampleFormat::U16 => build::<u16>(device, config, s, f),
        other => Err(format!("unsupported sample format {other}")),
    }?;
    stream.play().map_err(|e| e.to_string())?;
    Ok(stream)
}

/// Runs until `shared.shutdown`: keeps a stream open on the default
/// output device.
pub fn manage(state: Arc<Mutex<RtState>>, shared: Arc<Shared>) {
    let host = cpal::default_host();
    let failed = Arc::new(AtomicBool::new(false));
    let mut current: Option<(cpal::Stream, String)> = None;
    while !shared.shutdown.load(Ordering::Relaxed) {
        let device = host.default_output_device();
        let id = device
            .as_ref()
            .and_then(|d| d.id().ok())
            .map(|i| i.to_string());
        let stale = match &current {
            None => true,
            Some((_, cur)) => failed.load(Ordering::Relaxed) || id.as_deref() != Some(cur.as_str()),
        };
        if stale {
            current = None;
            match (device, id) {
                (Some(dev), Some(id)) => {
                    let name = dev
                        .description()
                        .map(|d| d.name().to_owned())
                        .unwrap_or_else(|_| id.clone());
                    match open(&dev, &state, &shared, &failed) {
                        Ok(stream) => {
                            shared.set_status(Some(name), true, None);
                            current = Some((stream, id));
                        }
                        Err(e) => shared.set_status(Some(name), false, Some(e)),
                    }
                }
                _ => shared.set_status(None, false, Some("no audio output device".into())),
            }
        }
        let wait = if current.is_some() { POLL } else { RETRY };
        let mut waited = Duration::ZERO;
        while waited < wait && !shared.shutdown.load(Ordering::Relaxed) {
            thread::sleep(Duration::from_millis(50));
            waited += Duration::from_millis(50);
        }
    }
}
