//! Live MCP endpoint: agents control the open project in the desktop app
//! (docs/specs/audio/mcp.md AC-09 … AC-16, decision F3 (a)).
//!
//! Off by default. When the user allows it, Streamable HTTP is served on
//! 127.0.0.1 with a random bearer token (persisted with the port in the app
//! config dir). Tools run here in the Tauri process with `trommel-agent` on
//! the open project folder — the TypeScript files stay the source of truth —
//! and the editor is asked to save pending edits first and to reload
//! afterwards. Every writing call is one undo step (file snapshots).

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State};
use tiny_http::{Header, Method, Request, Response};
use trommel_agent::{AgentError, ToolDef, ToolOutput, Workspace, list_tools};
use trommel_mcp::{Host, PROTOCOL_VERSION, Server, tool_result};

use crate::project::ProjectState;

/// Default port (Pincel uses 39217).
pub const DEFAULT_PORT: u16 = 39218;
const TOOL_TIMEOUT: Duration = Duration::from_secs(30);
const WEBVIEW_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_BODY: u64 = 16 * 1024 * 1024;
/// Event: a request for the editor (`{ id, action, args }`).
pub const REQUEST_EVENT: &str = "trommel://agent-request";
/// Event: endpoint and session status ([`AgentStatus`]).
pub const STATUS_EVENT: &str = "trommel://agent-status";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Settings {
    enabled: bool,
    token: String,
    port: u16,
}

/// What the AI-agents dialog and the status indicator show.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentStatus {
    enabled: bool,
    listening: bool,
    port: u16,
    token: String,
    url: String,
    command: String,
    port_changed: bool,
    sessions: usize,
    undo_steps: usize,
    error: Option<String>,
}

struct UndoEntry {
    tool: String,
    /// Project-relative path → content before the call (`None`: created).
    files: Vec<(String, Option<Vec<u8>>)>,
}

/// State of the live endpoint.
#[derive(Default)]
pub struct AgentState {
    settings: Mutex<Settings>,
    server: Mutex<Option<Arc<tiny_http::Server>>>,
    sessions: Mutex<HashMap<String, &'static str>>,
    busy: Mutex<Option<String>>,
    pending: Mutex<HashMap<u64, mpsc::Sender<Result<Value, String>>>>,
    next_request: AtomicU64,
    tool_lock: Mutex<()>,
    undo: Mutex<Vec<UndoEntry>>,
    error: Mutex<Option<String>>,
    port_changed: Mutex<bool>,
}

fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).expect("OS randomness");
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|d| d.join("agent.json"))
}

fn save_settings(app: &AppHandle, s: &Settings) {
    if let Some(p) = settings_path(app) {
        if let Some(dir) = p.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(p, serde_json::to_vec_pretty(s).unwrap_or_default());
    }
}

fn agent(app: &AppHandle) -> State<'_, AgentState> {
    app.state::<AgentState>()
}

/// Loads the settings and starts the endpoint if it was left on.
pub fn setup(app: &AppHandle) {
    app.manage(AgentState::default());
    let mut s: Settings = settings_path(app)
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    if s.token.len() < 64 {
        s.token = random_hex(32);
    }
    if s.port == 0 {
        s.port = DEFAULT_PORT;
    }
    save_settings(app, &s);
    let enabled = s.enabled;
    *agent(app).settings.lock().expect("settings") = s;
    if enabled {
        start(app);
    }
}

fn status(app: &AppHandle) -> AgentStatus {
    let st = agent(app);
    let s = st.settings.lock().expect("settings").clone();
    let url = format!("http://127.0.0.1:{}/mcp", s.port);
    AgentStatus {
        command: format!(
            "claude mcp add --transport http trommel {url} --header \"Authorization: Bearer {}\"",
            s.token
        ),
        enabled: s.enabled,
        listening: st.server.lock().expect("server").is_some(),
        port: s.port,
        token: s.token,
        url,
        port_changed: *st.port_changed.lock().expect("flag"),
        sessions: st.sessions.lock().expect("sessions").len(),
        undo_steps: st.undo.lock().expect("undo").len(),
        error: st.error.lock().expect("error").clone(),
    }
}

fn emit_status(app: &AppHandle) {
    let _ = app.emit(STATUS_EVENT, status(app));
}

fn start(app: &AppHandle) {
    let st = agent(app);
    if st.server.lock().expect("server").is_some() {
        return;
    }
    let port = st.settings.lock().expect("settings").port;
    // AC: if the port is taken, bind a free one and persist it.
    let server = match tiny_http::Server::http(("127.0.0.1", port)) {
        Ok(s) => Ok(s),
        Err(_) => tiny_http::Server::http(("127.0.0.1", 0)),
    };
    match server {
        Ok(server) => {
            let bound = server.server_addr().to_ip().map_or(port, |a| a.port());
            if bound != port {
                let mut s = st.settings.lock().expect("settings");
                s.port = bound;
                save_settings(app, &s);
                *st.port_changed.lock().expect("flag") = true;
            }
            let server = Arc::new(server);
            *st.server.lock().expect("server") = Some(server.clone());
            *st.error.lock().expect("error") = None;
            let handle = app.clone();
            std::thread::Builder::new()
                .name("trommel-mcp-http".into())
                .spawn(move || {
                    for request in server.incoming_requests() {
                        let h = handle.clone();
                        std::thread::spawn(move || handle_http(&h, request));
                    }
                })
                .expect("http thread starts");
        }
        Err(e) => *st.error.lock().expect("error") = Some(e.to_string()),
    }
}

fn stop(app: &AppHandle) {
    let st = agent(app);
    if let Some(server) = st.server.lock().expect("server").take() {
        server.unblock();
    }
    st.sessions.lock().expect("sessions").clear();
}

// ------------------------------------------------------------------ HTTP

fn header(request: &Request, name: &'static str) -> Option<String> {
    request
        .headers()
        .iter()
        .find(|h| h.field.equiv(name))
        .map(|h| h.value.as_str().to_owned())
}

fn json_header() -> Header {
    Header::from_bytes("Content-Type", "application/json").expect("valid header")
}

fn respond(request: Request, status: u16, body: Option<String>, extra: Option<Header>) {
    let mut r = Response::from_string(body.unwrap_or_default()).with_status_code(status);
    r.add_header(json_header());
    if let Some(h) = extra {
        r.add_header(h);
    }
    let _ = request.respond(r);
}

fn error_body(message: &str) -> Option<String> {
    Some(
        json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32600, "message": message } })
            .to_string(),
    )
}

/// Constant-time comparison of the bearer token.
fn token_ok(given: Option<String>, token: &str) -> bool {
    let Some(given) = given.and_then(|g| g.strip_prefix("Bearer ").map(str::to_owned)) else {
        return false;
    };
    given.len() == token.len()
        && given
            .bytes()
            .zip(token.bytes())
            .fold(0u8, |acc, (a, b)| acc | (a ^ b))
            == 0
}

fn handle_http(app: &AppHandle, mut request: Request) {
    let st = agent(app);
    if request.url().split('?').next() != Some("/mcp") {
        return respond(
            request,
            404,
            error_body("not found; the endpoint is /mcp"),
            None,
        );
    }
    // DNS-rebinding protection: browsers send an Origin.
    if let Some(origin) = header(&request, "Origin")
        && !(origin.starts_with("http://127.0.0.1") || origin.starts_with("http://localhost"))
    {
        return respond(request, 403, error_body("origin not allowed"), None);
    }
    let token = st.settings.lock().expect("settings").token.clone();
    if !token_ok(header(&request, "Authorization"), &token) {
        let h = Header::from_bytes("WWW-Authenticate", "Bearer").expect("valid header");
        return respond(
            request,
            401,
            error_body("missing or wrong bearer token"),
            Some(h),
        );
    }
    let session = header(&request, "Mcp-Session-Id");
    match request.method() {
        Method::Get => respond(request, 405, None, None),
        Method::Delete => {
            if let Some(s) = session {
                st.sessions.lock().expect("sessions").remove(&s);
            }
            emit_status(app);
            respond(request, 200, None, None);
        }
        Method::Post => {
            if request.body_length().is_some_and(|l| l as u64 > MAX_BODY) {
                return respond(request, 413, error_body("request too large"), None);
            }
            let mut body = String::new();
            if request
                .as_reader()
                .take(MAX_BODY)
                .read_to_string(&mut body)
                .is_err()
            {
                return respond(request, 400, error_body("body is not UTF-8"), None);
            }
            let Ok(msg) = serde_json::from_str::<Value>(&body) else {
                let e = json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "parse error" } });
                return respond(request, 400, Some(e.to_string()), None);
            };
            let is_init = msg.get("method").and_then(Value::as_str) == Some("initialize");
            let protocol = match (&session, is_init) {
                (_, true) => PROTOCOL_VERSION,
                (Some(s), false) => match st.sessions.lock().expect("sessions").get(s) {
                    Some(p) => p,
                    None => {
                        return respond(
                            request,
                            404,
                            error_body("unknown session; initialize again"),
                            None,
                        );
                    }
                },
                (None, false) => {
                    return respond(
                        request,
                        400,
                        error_body("missing Mcp-Session-Id header"),
                        None,
                    );
                }
            };
            let (reply, new_protocol) = handle_message(app, msg, protocol);
            let mut extra = None;
            if is_init {
                let id = random_hex(16);
                st.sessions
                    .lock()
                    .expect("sessions")
                    .insert(id.clone(), new_protocol);
                extra = Some(Header::from_bytes("Mcp-Session-Id", id).expect("valid header"));
                emit_status(app);
            }
            match reply {
                Some(r) => respond(request, 200, Some(r.to_string()), extra),
                None => respond(request, 202, None, extra),
            }
        }
        _ => respond(request, 405, None, None),
    }
}

// ----------------------------------------------------------------- MCP

/// The desktop's extra tools and editor sync.
struct LiveHost;

fn live_tools() -> Vec<ToolDef> {
    vec![
        ToolDef {
            name: "transport.play",
            description: "Plays a voice (one note, like the editor's Trigger) or loops a pattern audibly for the human in the desktop app. Use render.* to measure sound yourself.",
            input_schema: json!({ "type": "object", "properties": {
                "voice": { "type": "string" }, "pattern": { "type": "string" }
            }, "additionalProperties": false }),
            writes: false,
        },
        ToolDef {
            name: "transport.stop",
            description: "Stops playback in the desktop app.",
            input_schema: json!({ "type": "object", "properties": {}, "additionalProperties": false }),
            writes: false,
        },
        ToolDef {
            name: "editor.select",
            description: "Shows a voice (voice mode) or pattern (pattern mode) in the desktop editor.",
            input_schema: json!({ "type": "object", "properties": {
                "voice": { "type": "string" }, "pattern": { "type": "string" }
            }, "additionalProperties": false }),
            writes: false,
        },
    ]
}

impl Host for LiveHost {
    fn extra_tools(&self) -> Vec<ToolDef> {
        live_tools()
    }
}

/// Asks the editor to do `action` and waits for its answer.
fn ask_editor(app: &AppHandle, action: &str, args: Value) -> Result<Value, String> {
    let st = agent(app);
    let id = st.next_request.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::channel();
    st.pending.lock().expect("pending").insert(id, tx);
    app.emit(
        REQUEST_EVENT,
        json!({ "id": id, "action": action, "args": args }),
    )
    .map_err(|e| e.to_string())?;
    let r = rx
        .recv_timeout(WEBVIEW_TIMEOUT)
        .unwrap_or_else(|_| Err(format!("the editor did not answer `{action}`")));
    st.pending.lock().expect("pending").remove(&id);
    r
}

fn project_root(app: &AppHandle) -> Option<PathBuf> {
    app.state::<ProjectState>().root()
}

fn is_source(path: &str) -> bool {
    path == "trommel.config.ts"
        || ["voices/", "patterns/", "samples/"]
            .iter()
            .any(|d| path.starts_with(d))
}

fn read_sources(root: &Path, dir: &str, out: &mut HashMap<String, Vec<u8>>) {
    let Ok(entries) = std::fs::read_dir(root.join(dir)) else {
        return;
    };
    for e in entries.flatten() {
        let rel = if dir.is_empty() {
            e.file_name().to_string_lossy().into_owned()
        } else {
            format!("{dir}/{}", e.file_name().to_string_lossy())
        };
        if e.file_type().is_ok_and(|t| t.is_dir()) {
            if dir.is_empty() && !is_source(&format!("{rel}/")) {
                continue;
            }
            read_sources(root, &rel, out);
        } else if is_source(&rel) {
            // Samples are only ever added by tools: remember that they exist.
            let content = if rel.ends_with(".ts") {
                std::fs::read(e.path()).unwrap_or_default()
            } else {
                Vec::new()
            };
            out.insert(rel, content);
        }
    }
}

fn run_tool(app: &AppHandle, name: &str, args: &Value) -> Result<ToolOutput, AgentError> {
    let st = agent(app);
    if let Some(reason) = st.busy.lock().expect("busy").clone() {
        return Err(AgentError::new(format!("editor busy: {reason}")));
    }
    // Live-only tools.
    match name {
        "transport.play" | "transport.stop" | "editor.select" => {
            let action = name.replace('.', "_");
            return ask_editor(app, &action, args.clone())
                .map(ToolOutput::json)
                .map_err(AgentError::new);
        }
        _ => {}
    }
    let root =
        project_root(app).ok_or_else(|| AgentError::new("no project is open in the editor"))?;
    let writes = list_tools().iter().any(|t| t.name == name && t.writes);
    let _guard = st
        .tool_lock
        .lock()
        .map_err(|_| AgentError::new("tool lock poisoned"))?;
    // Pending editor edits reach the files first (reads see them too).
    ask_editor(app, "flush", Value::Null).map_err(AgentError::new)?;
    let mut before = HashMap::new();
    if writes {
        read_sources(&root, "", &mut before);
    }
    let ws = Workspace::new(&root, false)?;
    let (tx, rx) = mpsc::channel();
    let (n, a) = (name.to_owned(), args.clone());
    std::thread::spawn(move || {
        let _ = tx.send(trommel_agent::call(&ws, &n, &a));
    });
    let out = rx
        .recv_timeout(TOOL_TIMEOUT)
        .map_err(|_| AgentError::new(format!("`{name}` timed out after 30 s")))??;
    let sources: Vec<String> = out
        .changed_files
        .iter()
        .filter(|f| is_source(f))
        .cloned()
        .collect();
    if !sources.is_empty() {
        let files = sources
            .iter()
            .filter_map(|f| match before.get(f) {
                // Edited or deleted source: restore it.
                Some(c) if f.ends_with(".ts") => Some((f.clone(), Some(c.clone()))),
                // A sample that existed is never changed by a tool.
                Some(_) => None,
                // Created by the call: remove it.
                None => Some((f.clone(), None)),
            })
            .collect();
        st.undo.lock().expect("undo").push(UndoEntry {
            tool: name.to_owned(),
            files,
        });
        ask_editor(app, "reload", json!({ "files": sources })).map_err(AgentError::new)?;
        emit_status(app);
    }
    Ok(out)
}

fn handle_message(
    app: &AppHandle,
    msg: Value,
    protocol: &'static str,
) -> (Option<Value>, &'static str) {
    if msg.get("method").and_then(Value::as_str) == Some("tools/call") {
        let Some(id) = msg.get("id").cloned() else {
            return (None, protocol);
        };
        let params = msg.get("params").cloned().unwrap_or(Value::Null);
        let Some(name) = params["name"].as_str() else {
            let e = json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32602, "message": "tools/call needs a string `name`" } });
            return (Some(e), protocol);
        };
        let args = params.get("arguments").cloned().unwrap_or(Value::Null);
        let result = tool_result(run_tool(app, name, &args), protocol);
        return (
            Some(json!({ "jsonrpc": "2.0", "id": id, "result": result })),
            protocol,
        );
    }
    // Everything else: the shared dispatcher (workspace only for tools).
    let root = project_root(app).unwrap_or_else(std::env::temp_dir);
    let ws = match Workspace::new(&root, true) {
        Ok(ws) => ws,
        Err(e) => {
            let id = msg.get("id").cloned().unwrap_or(Value::Null);
            let e = json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32603, "message": e.to_string() } });
            return (Some(e), protocol);
        }
    };
    let mut server = Server::with_host(ws, "amigo-trommel", LiveHost);
    let reply = server.handle(msg);
    let negotiated = reply
        .as_ref()
        .and_then(|r| r["result"]["protocolVersion"].as_str())
        .and_then(|v| {
            trommel_mcp::SUPPORTED_VERSIONS
                .iter()
                .find(|s| **s == v)
                .copied()
        })
        .unwrap_or(protocol);
    (reply, negotiated)
}

// ------------------------------------------------------------ commands

/// Endpoint status for the AI-agents dialog.
#[tauri::command]
pub fn agent_status(app: AppHandle) -> AgentStatus {
    status(&app)
}

/// Turns the endpoint on or off (persisted).
#[tauri::command]
pub fn agent_set_enabled(app: AppHandle, enabled: bool) -> AgentStatus {
    {
        let st = agent(&app);
        let mut s = st.settings.lock().expect("settings");
        s.enabled = enabled;
        save_settings(&app, &s);
    }
    if enabled {
        start(&app)
    } else {
        stop(&app)
    }
    emit_status(&app);
    status(&app)
}

/// Replaces the token; old clients are refused from now on.
#[tauri::command]
pub fn agent_regenerate_token(app: AppHandle) -> AgentStatus {
    {
        let st = agent(&app);
        let mut s = st.settings.lock().expect("settings");
        s.token = random_hex(32);
        save_settings(&app, &s);
        st.sessions.lock().expect("sessions").clear();
    }
    emit_status(&app);
    status(&app)
}

/// Ends all client sessions (the token stays).
#[tauri::command]
pub fn agent_disconnect(app: AppHandle) {
    agent(&app).sessions.lock().expect("sessions").clear();
    emit_status(&app);
}

/// The editor reports a modal dialog (`None` when it closed).
#[tauri::command]
pub fn agent_set_busy(app: AppHandle, reason: Option<String>) {
    *agent(&app).busy.lock().expect("busy") = reason;
}

/// The editor's answer to an [`REQUEST_EVENT`].
#[tauri::command]
pub fn agent_reply(app: AppHandle, id: u64, ok: bool, value: Option<Value>, error: Option<String>) {
    if let Some(tx) = agent(&app).pending.lock().expect("pending").remove(&id) {
        let _ = tx.send(if ok {
            Ok(value.unwrap_or(Value::Null))
        } else {
            Err(error.unwrap_or_else(|| "the editor refused".into()))
        });
    }
}

/// Undoes the last agent change (restores the files it touched).
#[tauri::command]
pub fn agent_undo(app: AppHandle) -> Result<Option<String>, String> {
    let st = agent(&app);
    let Some(entry) = st.undo.lock().expect("undo").pop() else {
        return Ok(None);
    };
    let root = project_root(&app).ok_or("no project is open")?;
    for (file, before) in &entry.files {
        let path = crate::project::confine(&root, file)?;
        match before {
            Some(content) => std::fs::write(&path, content).map_err(|e| format!("{file}: {e}"))?,
            None => {
                let _ = std::fs::remove_file(&path);
            }
        }
    }
    emit_status(&app);
    Ok(Some(entry.tool))
}

/// Forgets the undo history (another project was opened).
pub fn clear_undo(app: &AppHandle) {
    if let Some(st) = app.try_state::<AgentState>() {
        st.undo.lock().expect("undo").clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bearer_token_check() {
        let t = "ab".repeat(32);
        assert!(token_ok(Some(format!("Bearer {t}")), &t));
        assert!(!token_ok(Some(format!("Bearer {}", "ac".repeat(32))), &t));
        assert!(!token_ok(Some(t.clone()), &t));
        assert!(!token_ok(None, &t));
        assert!(!token_ok(Some("Bearer ".into()), &t));
    }

    #[test]
    fn sources_are_project_files() {
        assert!(is_source("voices/kick.ts"));
        assert!(is_source("patterns/a.ts"));
        assert!(is_source("samples/x.wav"));
        assert!(is_source("trommel.config.ts"));
        assert!(!is_source("dist/x.trommel-bundle"));
        assert!(!is_source("render.wav"));
    }

    #[test]
    fn tokens_are_256_bit_hex() {
        let t = random_hex(32);
        assert_eq!(t.len(), 64);
        assert!(t.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(t, random_hex(32));
    }
}
