//! Native audio output for amigo-trommel (docs/specs/audio/desktop-native.md).
//!
//! `amigo-audio-core` runs in a cpal output callback. The control side
//! (Tauri commands) parses the editor's engine messages — the same protocol
//! as the AudioWorklet — validates and decodes them, and hands finished
//! [`Command`]s to the audio thread through a lock-free SPSC queue. Meters
//! flow back through atomics, errors through a second queue. A manager
//! thread keeps a stream open on the default output device and reopens it
//! after errors or device changes; without a device everything else keeps
//! working.

mod output;
pub mod protocol;
mod rt;

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

use amigo_audio_core::sample::decode;
use amigo_audio_core::{AudioEngine, DEFAULT_BLOCK_SIZE};
use rtrb::{Consumer, Producer, RingBuffer};
use serde::Serialize;

pub use protocol::Command;
pub use rt::{MeterReading, Meters, RtState};

/// Engine block size.
pub const BLOCK_SIZE: usize = DEFAULT_BLOCK_SIZE;
/// Preferred output sample rate.
pub const PREFERRED_SAMPLE_RATE: u32 = 48_000;
const QUEUE: usize = 4096;

/// Output status for the UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// Name of the output device in use (or that failed).
    pub device: Option<String>,
    /// Whether a stream is running.
    pub running: bool,
    /// Why there is no running stream.
    pub error: Option<String>,
    /// Engine sample rate.
    pub sample_rate: u32,
    /// Bumped whenever the engine was recreated (all voices, samples and
    /// mixer settings must be loaded again).
    pub generation: u32,
}

/// State shared between the handle and the manager thread.
pub struct Shared {
    shutdown: AtomicBool,
    sample_rate: AtomicU32,
    generation: AtomicU32,
    status: Mutex<Status>,
}

impl Shared {
    fn set_status(&self, device: Option<String>, running: bool, error: Option<String>) {
        if let Ok(mut s) = self.status.lock() {
            s.device = device;
            s.running = running;
            s.error = error;
        }
    }

    fn engine_reset(&self, rate: u32) {
        self.sample_rate.store(rate, Ordering::Relaxed);
        self.generation.fetch_add(1, Ordering::Relaxed);
    }
}

/// The native audio engine handle.
pub struct NativeAudio {
    commands: Mutex<Producer<Command>>,
    errors: Mutex<Consumer<String>>,
    meters: Arc<Meters>,
    state: Arc<Mutex<RtState>>,
    shared: Arc<Shared>,
    manager: Option<JoinHandle<()>>,
}

impl NativeAudio {
    fn new(sample_rate: u32) -> Self {
        let (tx, rx) = RingBuffer::new(QUEUE);
        let (etx, erx) = RingBuffer::new(256);
        let meters = Arc::new(Meters::default());
        let engine = AudioEngine::new(sample_rate, BLOCK_SIZE);
        Self {
            commands: Mutex::new(tx),
            errors: Mutex::new(erx),
            state: Arc::new(Mutex::new(RtState::new(engine, rx, etx, meters.clone()))),
            meters,
            shared: Arc::new(Shared {
                shutdown: AtomicBool::new(false),
                sample_rate: AtomicU32::new(sample_rate),
                generation: AtomicU32::new(0),
                status: Mutex::new(Status::default()),
            }),
            manager: None,
        }
    }

    /// Starts the engine on the default output device (managed in the
    /// background; see [`Self::status`]).
    pub fn start() -> Self {
        let mut audio = Self::new(PREFERRED_SAMPLE_RATE);
        let (state, shared) = (audio.state.clone(), audio.shared.clone());
        audio.manager = std::thread::Builder::new()
            .name("trommel-audio-device".into())
            .spawn(move || output::manage(state, shared))
            .ok();
        audio
    }

    /// An engine without an output device; drive it with [`Self::render`]
    /// (tests, offline use).
    pub fn without_device(sample_rate: u32) -> Self {
        Self::new(sample_rate)
    }

    /// Engine sample rate.
    pub fn sample_rate(&self) -> u32 {
        self.shared.sample_rate.load(Ordering::Relaxed)
    }

    /// Current status.
    pub fn status(&self) -> Status {
        let mut s = self
            .shared
            .status
            .lock()
            .map(|s| s.clone())
            .unwrap_or_default();
        s.sample_rate = self.sample_rate();
        s.generation = self.shared.generation.load(Ordering::Relaxed);
        s
    }

    /// Queues a command for the audio thread.
    pub fn send(&self, cmd: Command) -> Result<(), String> {
        let mut tx = self.commands.lock().map_err(|_| "audio queue poisoned")?;
        tx.push(cmd)
            .map_err(|_| "audio command queue is full".to_owned())
    }

    /// Parses and queues one engine protocol message (JSON).
    pub fn message(&self, json: &str) -> Result<(), String> {
        self.send(protocol::parse(json, self.sample_rate())?)
    }

    /// Decodes encoded audio and registers it under `key`.
    pub fn load_sample(
        &self,
        key: &str,
        bytes: &[u8],
        extension_hint: Option<&str>,
    ) -> Result<(), String> {
        let sample = decode(bytes, extension_hint).map_err(|e| format!("{key}: {e}"))?;
        self.send(Command::LoadSample(key.to_owned(), sample))
    }

    /// Reads (and resets) the meters.
    pub fn meter(&self) -> MeterReading {
        self.meters.read()
    }

    /// Errors the audio thread reported since the last call.
    pub fn take_errors(&self) -> Vec<String> {
        let mut out = Vec::new();
        if let Ok(mut rx) = self.errors.lock() {
            while let Ok(e) = rx.pop() {
                out.push(e);
            }
        }
        out
    }

    /// Renders interleaved stereo directly (only meaningful without a
    /// device).
    pub fn render(&self, out: &mut [f32]) {
        if let Ok(mut st) = self.state.lock() {
            st.process(out);
        }
    }
}

impl Drop for NativeAudio {
    fn drop(&mut self) {
        self.shared.shutdown.store(true, Ordering::Relaxed);
        if let Some(h) = self.manager.take() {
            let _ = h.join();
        }
    }
}
