use std::fmt;
use std::path::PathBuf;

/// Build errors.
#[derive(Debug)]
pub enum BuildError {
    Io(PathBuf, std::io::Error),
    Compile(String, String),
    Js(String, String),
    Invalid(String),
    Audio(String),
}

impl fmt::Display for BuildError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io(p, e) => write!(f, "{}: {e}", p.display()),
            Self::Compile(file, msg) => write!(f, "{file}: TypeScript error: {msg}"),
            Self::Js(file, msg) => write!(f, "{file}: {msg}"),
            Self::Invalid(msg) => write!(f, "{msg}"),
            Self::Audio(msg) => write!(f, "audio: {msg}"),
        }
    }
}

impl std::error::Error for BuildError {}

impl From<amigo_audio_core::EngineError> for BuildError {
    fn from(e: amigo_audio_core::EngineError) -> Self {
        Self::Audio(e.to_string())
    }
}

pub type Result<T> = std::result::Result<T, BuildError>;

/// `std::fs` helpers with the path in the error.
pub mod fs {
    use super::{BuildError, Result};
    use std::path::Path;

    pub fn read(path: &Path) -> Result<Vec<u8>> {
        std::fs::read(path).map_err(|e| BuildError::Io(path.to_owned(), e))
    }

    pub fn read_to_string(path: &Path) -> Result<String> {
        std::fs::read_to_string(path).map_err(|e| BuildError::Io(path.to_owned(), e))
    }

    pub fn write(path: &Path, bytes: impl AsRef<[u8]>) -> Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| BuildError::Io(dir.to_owned(), e))?;
        }
        std::fs::write(path, bytes).map_err(|e| BuildError::Io(path.to_owned(), e))
    }
}
