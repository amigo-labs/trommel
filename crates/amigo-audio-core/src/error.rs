use std::fmt;

/// Errors reported by the audio engine.
#[derive(Debug, Clone, PartialEq)]
pub enum EngineError {
    /// A voice id was used that has not been loaded.
    UnknownVoice(String),
    /// A voice references a sample key that has not been loaded.
    MissingSample(String),
    /// Audio data could not be decoded.
    Decode(String),
    /// Audio data could not be encoded.
    Encode(String),
    /// A voice or parameter definition is invalid.
    InvalidDefinition(String),
    /// An I/O error (native only).
    Io(String),
}

impl fmt::Display for EngineError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownVoice(id) => write!(f, "unknown voice `{id}`"),
            Self::MissingSample(key) => write!(f, "sample `{key}` is not loaded"),
            Self::Decode(msg) => write!(f, "decode error: {msg}"),
            Self::Encode(msg) => write!(f, "encode error: {msg}"),
            Self::InvalidDefinition(msg) => write!(f, "invalid definition: {msg}"),
            Self::Io(msg) => write!(f, "i/o error: {msg}"),
        }
    }
}

impl std::error::Error for EngineError {}

impl From<std::io::Error> for EngineError {
    fn from(err: std::io::Error) -> Self {
        Self::Io(err.to_string())
    }
}

impl From<serde_json::Error> for EngineError {
    fn from(err: serde_json::Error) -> Self {
        Self::InvalidDefinition(err.to_string())
    }
}

/// Result alias for engine operations.
pub type Result<T> = std::result::Result<T, EngineError>;
