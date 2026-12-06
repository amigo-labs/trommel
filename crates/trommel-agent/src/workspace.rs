//! The workspace sandbox: every path argument resolves inside one
//! directory, symlinks included (docs/specs/audio/mcp.md AC-02, AC-03).
//!
//! Unlike Pincel's in-memory documents, Trommel projects are directories of
//! TypeScript files (the source of truth), so the tools read and write
//! files directly — but only through this type.

use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

use crate::AgentError;

/// The error for any path that leaves the workspace.
pub const OUTSIDE: &str = "E007: path outside workspace";
/// The error for writes in read-only mode.
pub const READ_ONLY: &str = "E008: workspace is read-only";

/// File access confined to a workspace directory.
#[derive(Debug, Clone)]
pub struct Workspace {
    root: PathBuf,
    read_only: bool,
}

impl Workspace {
    /// Confine access to `root` (must exist); `read_only` refuses writes.
    pub fn new(root: &Path, read_only: bool) -> io::Result<Self> {
        Ok(Self {
            root: fs::canonicalize(root)?,
            read_only,
        })
    }

    /// The canonical workspace directory.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Whether writing tools are refused.
    pub fn read_only(&self) -> bool {
        self.read_only
    }

    /// Resolves a workspace-relative path (`.` is the root), refusing
    /// absolute paths, `..` that climbs out and symlinks that lead out.
    /// The path need not exist; its nearest existing ancestor is checked.
    pub fn resolve(&self, path: &str) -> Result<PathBuf, AgentError> {
        let rel = Path::new(path);
        if path.is_empty() || rel.has_root() || rel.is_absolute() {
            return Err(AgentError::new(OUTSIDE));
        }
        let mut out = self.root.clone();
        for c in rel.components() {
            match c {
                Component::Normal(p) => out.push(p),
                Component::CurDir => {}
                Component::ParentDir => {
                    if !out.pop() || !out.starts_with(&self.root) {
                        return Err(AgentError::new(OUTSIDE));
                    }
                }
                _ => return Err(AgentError::new(OUTSIDE)),
            }
        }
        // Follow symlinks of the longest existing prefix.
        let mut existing = out.as_path();
        while !existing.exists() {
            existing = existing.parent().ok_or_else(|| AgentError::new(OUTSIDE))?;
        }
        let canon = fs::canonicalize(existing).map_err(|e| AgentError::new(e.to_string()))?;
        if !canon.starts_with(&self.root) {
            return Err(AgentError::new(OUTSIDE));
        }
        let rest = out.strip_prefix(existing).unwrap_or(Path::new(""));
        // `join("")` would append a trailing separator.
        Ok(if rest.as_os_str().is_empty() {
            canon
        } else {
            canon.join(rest)
        })
    }

    /// Like [`Self::resolve`] for a file that will be written: refuses in
    /// read-only mode and creates missing parent directories.
    pub fn resolve_write(&self, path: &str) -> Result<PathBuf, AgentError> {
        if self.read_only {
            return Err(AgentError::new(READ_ONLY));
        }
        let p = self.resolve(path)?;
        if let Some(parent) = p.parent() {
            fs::create_dir_all(parent).map_err(|e| AgentError::new(e.to_string()))?;
        }
        Ok(p)
    }

    /// Refuses in read-only mode.
    pub fn check_writable(&self) -> Result<(), AgentError> {
        if self.read_only {
            Err(AgentError::new(READ_ONLY))
        } else {
            Ok(())
        }
    }

    /// Workspace-relative display form of an absolute path inside it.
    pub fn relative(&self, path: &Path) -> String {
        let rel = path.strip_prefix(&self.root).unwrap_or(path);
        let s = rel.to_string_lossy().replace('\\', "/");
        if s.is_empty() { ".".into() } else { s }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn confines_paths() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("a")).unwrap();
        let ws = Workspace::new(dir.path(), false).unwrap();
        assert!(ws.resolve("a/b.ts").is_ok());
        assert!(ws.resolve(".").is_ok());
        assert!(ws.resolve("a/../b").is_ok());
        for bad in ["", "/etc/passwd", "..", "a/../../x"] {
            assert_eq!(ws.resolve(bad).unwrap_err().message, OUTSIDE, "{bad}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlinks_out() {
        let dir = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(other.path(), dir.path().join("link")).unwrap();
        let ws = Workspace::new(dir.path(), false).unwrap();
        assert_eq!(ws.resolve("link/x").unwrap_err().message, OUTSIDE);
    }

    #[test]
    fn read_only_refuses_writes() {
        let dir = tempfile::tempdir().unwrap();
        let ws = Workspace::new(dir.path(), true).unwrap();
        assert_eq!(ws.resolve_write("x.wav").unwrap_err().message, READ_ONLY);
        assert!(ws.resolve("x.wav").is_ok());
    }
}
