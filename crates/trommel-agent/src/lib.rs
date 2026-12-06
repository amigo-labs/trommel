//! amigo-trommel agent tools: the tool layer behind Trommel's MCP server
//! (docs/specs/audio/mcp.md).
//!
//! One registry of `area.verb` tools ([`list_tools`] / [`call`]) works on
//! the Trommel projects inside a [`Workspace`]. TypeScript files stay the
//! source of truth: voice and pattern edits are written with the same
//! codegen as the editor (run in QuickJS), rendering uses
//! `render_deterministic` and analysis `amigo-audio-core::analysis`.
//! Hosts are the `trommel-mcp` binary (stdio) and the desktop app's live
//! endpoint.

pub mod base64;
mod image;
mod js;
mod resources;
mod schema;
mod tools;
pub mod workspace;

use serde_json::Value;

pub use resources::{ResourceDef, list_resources, read_resource};
pub use workspace::Workspace;

/// The MCP description of one tool.
#[derive(Debug, Clone, PartialEq)]
pub struct ToolDef {
    /// Unique `area.verb` name, e.g. `voice.update`.
    pub name: &'static str,
    /// What the tool does, written for a model.
    pub description: &'static str,
    /// JSON Schema (`type: object`) of the tool's arguments.
    pub input_schema: Value,
    /// Whether the tool changes files (refused in read-only mode).
    pub writes: bool,
}

/// The successful result of a tool call.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct ToolOutput {
    /// Structured result, returned to the client as JSON text.
    pub json: Value,
    /// PNG images to return alongside the JSON.
    pub images: Vec<Vec<u8>>,
    /// A WAV file to return as MCP audio content (`includeAudio`).
    pub audio_wav: Option<Vec<u8>>,
    /// Workspace-relative files the call wrote (the live host reloads
    /// them in the editor).
    pub changed_files: Vec<String>,
}

impl ToolOutput {
    /// A JSON-only result.
    pub fn json(json: Value) -> Self {
        Self {
            json,
            ..Self::default()
        }
    }
}

/// A failed tool call (`isError: true` with this message).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentError {
    /// Human- and model-readable message.
    pub message: String,
}

impl AgentError {
    /// An error with `message`.
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }
}

impl std::fmt::Display for AgentError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for AgentError {}

impl From<amigo_trommel_build::BuildError> for AgentError {
    fn from(e: amigo_trommel_build::BuildError) -> Self {
        Self::new(e.to_string())
    }
}

impl From<amigo_audio_core::EngineError> for AgentError {
    fn from(e: amigo_audio_core::EngineError) -> Self {
        Self::new(e.to_string())
    }
}

impl From<std::io::Error> for AgentError {
    fn from(e: std::io::Error) -> Self {
        Self::new(e.to_string())
    }
}

/// Every tool, in a stable order.
pub fn list_tools() -> Vec<ToolDef> {
    schema::tools()
}

/// Runs tool `name` with `args` (a JSON object) on `ws`.
pub fn call(ws: &Workspace, name: &str, args: &Value) -> Result<ToolOutput, AgentError> {
    let def = schema::tools()
        .into_iter()
        .find(|t| t.name == name)
        .ok_or_else(|| {
            AgentError::new(format!("unknown tool `{name}`; tools/list shows the tools"))
        })?;
    if def.writes {
        ws.check_writable()?;
    }
    let empty = serde_json::Map::new();
    let args = match args {
        Value::Object(m) => m,
        Value::Null => &empty,
        _ => return Err(AgentError::new("arguments must be a JSON object")),
    };
    tools::dispatch(ws, name, args)
}
