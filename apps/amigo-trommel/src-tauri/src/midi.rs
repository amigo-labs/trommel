//! Native MIDI via midir (desktop-native.md AC-07). WebKit has no Web MIDI,
//! so the editor's MIDI code talks to these commands through a
//! `MidiAccessLike` adapter. One thread owns every midir connection;
//! outgoing messages can be scheduled (pattern playback mirrors events to
//! MIDI out ahead of time).

use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};
use std::sync::Mutex;
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};

use midir::{MidiInput, MidiInputConnection, MidiOutput, MidiOutputConnection};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

/// Event: incoming MIDI bytes `{ id, data }`.
pub const MIDI_EVENT: &str = "trommel://midi-in";
const CLIENT: &str = "amigo-trommel";

#[derive(Serialize)]
pub struct Device {
    id: String,
    name: String,
}

#[derive(Serialize)]
pub struct Devices {
    inputs: Vec<Device>,
    outputs: Vec<Device>,
}

#[derive(Serialize, Clone)]
struct Incoming {
    id: String,
    data: Vec<u8>,
}

enum Cmd {
    OpenInput(String, Sender<Result<(), String>>),
    CloseInput(String),
    Send {
        id: String,
        data: Vec<u8>,
        at: Instant,
    },
}

/// Handle to the MIDI thread.
pub struct MidiState(Mutex<Sender<Cmd>>);

struct Scheduled {
    at: Instant,
    seq: u64,
    id: String,
    data: Vec<u8>,
}

impl PartialEq for Scheduled {
    fn eq(&self, o: &Self) -> bool {
        (self.at, self.seq) == (o.at, o.seq)
    }
}
impl Eq for Scheduled {}
impl PartialOrd for Scheduled {
    fn partial_cmp(&self, o: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(o))
    }
}
impl Ord for Scheduled {
    fn cmp(&self, o: &Self) -> std::cmp::Ordering {
        (self.at, self.seq).cmp(&(o.at, o.seq))
    }
}

fn run(app: AppHandle, rx: mpsc::Receiver<Cmd>) {
    let mut inputs: HashMap<String, MidiInputConnection<()>> = HashMap::new();
    let mut outputs: HashMap<String, MidiOutputConnection> = HashMap::new();
    let mut queue: BinaryHeap<Reverse<Scheduled>> = BinaryHeap::new();
    let mut seq = 0u64;
    loop {
        // Send everything that is due.
        let now = Instant::now();
        while queue.peek().is_some_and(|Reverse(s)| s.at <= now) {
            let Reverse(s) = queue.pop().expect("peeked");
            if !outputs.contains_key(&s.id)
                && let Ok(out) = MidiOutput::new(CLIENT)
                && let Some(port) = out.find_port_by_id(&s.id)
                && let Ok(conn) = out.connect(&port, "out")
            {
                outputs.insert(s.id.clone(), conn);
            }
            if let Some(conn) = outputs.get_mut(&s.id)
                && conn.send(&s.data).is_err()
            {
                // The device went away; reconnect on the next message.
                outputs.remove(&s.id);
            }
        }
        let wait = queue
            .peek()
            .map(|Reverse(s)| s.at.saturating_duration_since(Instant::now()))
            .unwrap_or(Duration::from_secs(3600));
        match rx.recv_timeout(wait) {
            Ok(Cmd::OpenInput(id, reply)) => {
                let result = (|| {
                    if inputs.contains_key(&id) {
                        return Ok(());
                    }
                    let input = MidiInput::new(CLIENT).map_err(|e| e.to_string())?;
                    let port = input
                        .find_port_by_id(&id)
                        .ok_or_else(|| format!("MIDI input `{id}` not found"))?;
                    let (h, port_id) = (app.clone(), id.clone());
                    let conn = input
                        .connect(
                            &port,
                            "in",
                            move |_, data, _| {
                                let _ = h.emit(
                                    MIDI_EVENT,
                                    Incoming {
                                        id: port_id.clone(),
                                        data: data.to_vec(),
                                    },
                                );
                            },
                            (),
                        )
                        .map_err(|e| e.to_string())?;
                    inputs.insert(id.clone(), conn);
                    Ok(())
                })();
                let _ = reply.send(result);
            }
            Ok(Cmd::CloseInput(id)) => {
                if let Some(c) = inputs.remove(&id) {
                    c.close();
                }
            }
            Ok(Cmd::Send { id, data, at }) => {
                seq += 1;
                queue.push(Reverse(Scheduled { at, seq, id, data }));
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
}

/// Starts the MIDI thread.
pub fn setup(app: &AppHandle) -> MidiState {
    let (tx, rx) = mpsc::channel();
    let handle = app.clone();
    std::thread::Builder::new()
        .name("trommel-midi".into())
        .spawn(move || run(handle, rx))
        .expect("midi thread starts");
    MidiState(Mutex::new(tx))
}

fn send(state: &MidiState, cmd: Cmd) -> Result<(), String> {
    state
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .send(cmd)
        .map_err(|_| "the MIDI thread stopped".into())
}

/// Lists the MIDI ports.
#[tauri::command]
pub fn midi_devices() -> Result<Devices, String> {
    let input = MidiInput::new(CLIENT).map_err(|e| e.to_string())?;
    let output = MidiOutput::new(CLIENT).map_err(|e| e.to_string())?;
    Ok(Devices {
        inputs: input
            .ports()
            .iter()
            .map(|p| Device {
                id: p.id(),
                name: input.port_name(p).unwrap_or_else(|_| p.id()),
            })
            .collect(),
        outputs: output
            .ports()
            .iter()
            .map(|p| Device {
                id: p.id(),
                name: output.port_name(p).unwrap_or_else(|_| p.id()),
            })
            .collect(),
    })
}

/// Starts forwarding an input's messages as [`MIDI_EVENT`]s.
#[tauri::command]
pub fn midi_open_input(id: String, state: State<'_, MidiState>) -> Result<(), String> {
    let (tx, rx) = mpsc::channel();
    send(&state, Cmd::OpenInput(id, tx))?;
    rx.recv_timeout(Duration::from_secs(5))
        .map_err(|_| "opening the MIDI input timed out".to_owned())?
}

/// Stops forwarding an input.
#[tauri::command]
pub fn midi_close_input(id: String, state: State<'_, MidiState>) -> Result<(), String> {
    send(&state, Cmd::CloseInput(id))
}

/// Sends `data` to an output, `delay_ms` from now.
#[tauri::command]
pub fn midi_send(
    id: String,
    data: Vec<u8>,
    delay_ms: f64,
    state: State<'_, MidiState>,
) -> Result<(), String> {
    let delay = Duration::from_secs_f64((delay_ms.max(0.0) / 1000.0).min(60.0));
    send(
        &state,
        Cmd::Send {
            id,
            data,
            at: Instant::now() + delay,
        },
    )
}
