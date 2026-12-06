//! Transport-agnostic MCP dispatch for amigo-trommel: one JSON-RPC 2.0
//! message in, at most one message out (docs/specs/audio/mcp.md). The
//! stdio loop in `main.rs` feeds it lines; the desktop app's live endpoint
//! feeds it HTTP bodies and adds its own tools through [`Host`].

use serde_json::{Value, json};
use trommel_agent::{
    AgentError, ToolDef, ToolOutput, Workspace, base64, list_resources, list_tools, read_resource,
};

/// The newest MCP protocol revision this server speaks.
pub const PROTOCOL_VERSION: &str = "2025-06-18";
/// Revisions accepted from clients (newest first).
pub const SUPPORTED_VERSIONS: &[&str] = &["2025-06-18", "2025-03-26", "2024-11-05"];

const PARSE_ERROR: i64 = -32700;
const INVALID_REQUEST: i64 = -32600;
const METHOD_NOT_FOUND: i64 = -32601;
const INVALID_PARAMS: i64 = -32602;
const RESOURCE_NOT_FOUND: i64 = -32002;

/// The `instructions` sent in `initialize`.
pub const INSTRUCTIONS: &str = "amigo-trommel edits game-audio projects: TypeScript voice files (sample-based voices with envelopes, filter, FX) and Strudel pattern files. Read trommel://guide first. You cannot hear audio, so verify changes with pattern.events (symbolic rhythm), render.voice / render.pattern (levels, spectral balance, onsets; optional spectrogram/waveform images) and analyze.*. Paths are relative to the workspace; `project` defaults to the workspace root.";

/// What the host adds to the headless tool set (the desktop app's live
/// tools and editor sync). The default host adds nothing.
pub trait Host {
    /// Extra tools listed after the agent tools.
    fn extra_tools(&self) -> Vec<ToolDef> {
        Vec::new()
    }
    /// Runs an extra tool; `None` if `name` is not one.
    fn call_extra(&mut self, _name: &str, _args: &Value) -> Option<Result<ToolOutput, AgentError>> {
        None
    }
    /// Called after a tool wrote files (workspace-relative paths).
    fn files_changed(&mut self, _files: &[String]) {}
}

/// The headless host.
pub struct Headless;

impl Host for Headless {}

/// One MCP server session over a workspace.
pub struct Server<H: Host = Headless> {
    workspace: Workspace,
    name: &'static str,
    host: H,
    /// The negotiated protocol revision.
    protocol: &'static str,
}

fn reply(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn error(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

/// The `tools/call` result for an agent result.
pub fn tool_result(out: Result<ToolOutput, AgentError>, protocol: &str) -> Value {
    match out {
        Ok(out) => {
            let mut content = vec![json!({
                "type": "text",
                "text": serde_json::to_string_pretty(&out.json).expect("json serializes"),
            })];
            for png in &out.images {
                content.push(json!({ "type": "image", "data": base64::encode(png), "mimeType": "image/png" }));
            }
            if let Some(wav) = &out.audio_wav {
                // Audio content exists since 2025-03-26.
                if protocol == "2024-11-05" {
                    content.push(json!({ "type": "text", "text": "(audio content needs MCP 2025-03-26 or newer)" }));
                } else {
                    content.push(json!({ "type": "audio", "data": base64::encode(wav), "mimeType": "audio/wav" }));
                }
            }
            json!({ "content": content, "isError": false })
        }
        Err(e) => json!({ "content": [{ "type": "text", "text": e.message }], "isError": true }),
    }
}

impl Server<Headless> {
    /// The headless `trommel-mcp` server.
    pub fn headless(workspace: Workspace) -> Self {
        Self::with_host(workspace, "trommel-mcp", Headless)
    }
}

impl<H: Host> Server<H> {
    /// A server with a custom host.
    pub fn with_host(workspace: Workspace, name: &'static str, host: H) -> Self {
        Self {
            workspace,
            name,
            host,
            protocol: PROTOCOL_VERSION,
        }
    }

    /// The host.
    pub fn host_mut(&mut self) -> &mut H {
        &mut self.host
    }

    fn tools(&self) -> Vec<ToolDef> {
        let mut t = list_tools();
        t.extend(self.host.extra_tools());
        t
    }

    /// Handles one raw message; `None` when nothing is to be sent.
    pub fn handle_text(&mut self, text: &str) -> Option<String> {
        let out = match serde_json::from_str::<Value>(text) {
            Ok(Value::Array(batch)) => {
                let replies: Vec<Value> =
                    batch.into_iter().filter_map(|m| self.handle(m)).collect();
                (!replies.is_empty()).then_some(Value::Array(replies))
            }
            Ok(msg) => self.handle(msg),
            Err(e) => Some(error(
                Value::Null,
                PARSE_ERROR,
                &format!("parse error: {e}"),
            )),
        };
        out.map(|v| v.to_string())
    }

    /// Handles one message.
    pub fn handle(&mut self, msg: Value) -> Option<Value> {
        let Some(method) = msg.get("method").and_then(Value::as_str) else {
            // A response from the client, or garbage.
            return msg
                .get("id")
                .filter(|_| msg.get("result").is_none() && msg.get("error").is_none())
                .map(|id| error(id.clone(), INVALID_REQUEST, "invalid request: no method"));
        };
        let id = msg.get("id").cloned()?; // notifications get no reply
        let params = msg.get("params").cloned().unwrap_or(Value::Null);
        Some(match method {
            "initialize" => {
                let asked = params["protocolVersion"]
                    .as_str()
                    .unwrap_or(PROTOCOL_VERSION);
                self.protocol = SUPPORTED_VERSIONS
                    .iter()
                    .find(|v| **v == asked)
                    .copied()
                    .unwrap_or(PROTOCOL_VERSION);
                reply(
                    id,
                    json!({
                        "protocolVersion": self.protocol,
                        "capabilities": { "tools": {}, "resources": {} },
                        "serverInfo": { "name": self.name, "version": env!("CARGO_PKG_VERSION") },
                        "instructions": INSTRUCTIONS,
                    }),
                )
            }
            "ping" => reply(id, json!({})),
            "tools/list" => {
                let tools: Vec<Value> = self
                    .tools()
                    .into_iter()
                    .map(|t| {
                        json!({
                            "name": t.name, "description": t.description, "inputSchema": t.input_schema,
                            "annotations": { "readOnlyHint": !t.writes, "destructiveHint": t.writes, "openWorldHint": false },
                        })
                    })
                    .collect();
                reply(id, json!({ "tools": tools }))
            }
            "tools/call" => {
                let Some(name) = params["name"].as_str() else {
                    return Some(error(
                        id,
                        INVALID_PARAMS,
                        "tools/call needs a string `name`",
                    ));
                };
                let args = params.get("arguments").cloned().unwrap_or(Value::Null);
                let out = match self.host.call_extra(name, &args) {
                    Some(r) => r,
                    None if self.workspace.read_only()
                        && list_tools().iter().any(|t| t.name == name && t.writes) =>
                    {
                        Err(AgentError::new(trommel_agent::workspace::READ_ONLY))
                    }
                    None => trommel_agent::call(&self.workspace, name, &args),
                };
                if let Ok(o) = &out
                    && !o.changed_files.is_empty()
                {
                    self.host.files_changed(&o.changed_files);
                }
                reply(id, tool_result(out, self.protocol))
            }
            "resources/list" => {
                let list: Vec<Value> = list_resources()
                    .into_iter()
                    .map(|r| json!({ "uri": r.uri, "name": r.name, "description": r.description, "mimeType": r.mime_type }))
                    .collect();
                reply(id, json!({ "resources": list }))
            }
            "resources/templates/list" => reply(id, json!({ "resourceTemplates": [] })),
            "resources/read" => {
                let Some(uri) = params["uri"].as_str() else {
                    return Some(error(
                        id,
                        INVALID_PARAMS,
                        "resources/read needs a string `uri`",
                    ));
                };
                match read_resource(uri) {
                    Some((mime, text)) => reply(
                        id,
                        json!({ "contents": [{ "uri": uri, "mimeType": mime, "text": text }] }),
                    ),
                    None => error(
                        id,
                        RESOURCE_NOT_FOUND,
                        &format!("resource not found: {uri}"),
                    ),
                }
            }
            other => error(id, METHOD_NOT_FOUND, &format!("method not found: {other}")),
        })
    }
}
