//! The project marker `project.trommel` (docs/specs/audio/desktop-native.md,
//! "Marker-Datei"): a small JSON file that identifies a project folder so
//! the desktop app can be associated with it. It carries no settings —
//! those stay in `trommel.config.ts`.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use crate::error::{BuildError, Result};

/// File name of the marker.
pub const FILE: &str = "project.trommel";
/// The `format` value.
pub const FORMAT: &str = "amigo-trommel-project";
/// The newest `formatVersion` this build knows.
pub const FORMAT_VERSION: u64 = 1;

/// A parsed marker.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Marker {
    /// Its `formatVersion`.
    pub format_version: u64,
}

impl Marker {
    /// Whether the marker comes from a newer Trommel.
    pub fn is_newer(&self) -> bool {
        self.format_version > FORMAT_VERSION
    }
}

/// The marker's contents as written by [`create`].
pub fn contents() -> String {
    let mut s =
        serde_json::to_string_pretty(&json!({ "format": FORMAT, "formatVersion": FORMAT_VERSION }))
            .expect("json serializes");
    s.push('\n');
    s
}

/// Parses marker text.
pub fn parse(text: &str) -> Result<Marker> {
    let v: Value = serde_json::from_str(text)
        .map_err(|e| BuildError::Invalid(format!("{FILE}: not valid JSON: {e}")))?;
    if v.get("format").and_then(Value::as_str) != Some(FORMAT) {
        return Err(BuildError::Invalid(format!(
            "{FILE}: not an amigo-trommel project (expected \"format\": \"{FORMAT}\")"
        )));
    }
    let format_version = v
        .get("formatVersion")
        .and_then(Value::as_u64)
        .ok_or_else(|| BuildError::Invalid(format!("{FILE}: missing \"formatVersion\"")))?;
    Ok(Marker { format_version })
}

/// Reads the marker of project `root`; `None` when there is none.
pub fn read(root: &Path) -> Result<Option<Marker>> {
    let path = root.join(FILE);
    if !path.is_file() {
        return Ok(None);
    }
    let text = std::fs::read_to_string(&path).map_err(|e| BuildError::Io(path, e))?;
    parse(&text).map(Some)
}

/// Creates the marker in `root`; `false` when one already exists (it is
/// left untouched).
pub fn create(root: &Path) -> Result<bool> {
    let path = root.join(FILE);
    if path.exists() {
        return Ok(false);
    }
    std::fs::write(&path, contents()).map_err(|e| BuildError::Io(path, e))?;
    Ok(true)
}

/// The project folder for a path given to the app: a folder itself, or
/// the folder of a `.trommel` marker file.
pub fn project_dir(path: &Path) -> Option<PathBuf> {
    if path.is_dir() {
        return Some(path.to_owned());
    }
    let is_marker = path.is_file()
        && path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("trommel"));
    is_marker
        .then(|| path.parent().map(Path::to_owned))
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_and_errors() {
        assert_eq!(parse(&contents()).unwrap(), Marker { format_version: 1 });
        assert!(parse("{").is_err());
        assert!(parse(r#"{"format":"other","formatVersion":1}"#).is_err());
        assert!(parse(r#"{"format":"amigo-trommel-project"}"#).is_err());
        let newer = parse(r#"{"format":"amigo-trommel-project","formatVersion":7,"x":1}"#).unwrap();
        assert!(newer.is_newer());
    }

    #[test]
    fn create_keeps_existing() {
        let dir = std::env::temp_dir().join(format!("trommel-marker-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let _ = std::fs::remove_file(dir.join(FILE));
        assert_eq!(read(&dir).unwrap(), None);
        assert!(create(&dir).unwrap());
        std::fs::write(
            dir.join(FILE),
            "{\"format\":\"amigo-trommel-project\",\"formatVersion\":1,\"keep\":true}",
        )
        .unwrap();
        assert!(!create(&dir).unwrap());
        assert!(
            std::fs::read_to_string(dir.join(FILE))
                .unwrap()
                .contains("keep")
        );
        assert_eq!(project_dir(&dir.join(FILE)), Some(dir.clone()));
        assert_eq!(project_dir(&dir), Some(dir.clone()));
        assert_eq!(project_dir(&dir.join("nope.trommel")), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
