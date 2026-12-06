//! Project module provider for the shared QuickJS host: resolves project
//! TypeScript files and transpiles them with swc.

use std::path::PathBuf;

pub use amigo_trommel_js::{JsHost, js_string, normalize};
use amigo_trommel_js::{SourceProvider, dirname};

use super::typescript::transpile;
use crate::error::{BuildError, Result};

/// Serves `.ts` files of a project directory as transpiled JS.
pub struct ProjectProvider {
    root: PathBuf,
}

impl SourceProvider for ProjectProvider {
    fn resolve(&self, base: &str, name: &str) -> Option<String> {
        let joined = if name.starts_with('.') {
            normalize(&format!("{}/{name}", dirname(base)))
        } else {
            normalize(name)
        };
        let stem = joined
            .strip_suffix(".js")
            .or_else(|| joined.strip_suffix(".mjs"))
            .unwrap_or(&joined);
        [
            joined.clone(),
            format!("{stem}.ts"),
            format!("{stem}/index.ts"),
        ]
        .into_iter()
        .find(|c| c.ends_with(".ts") && self.root.join(c).is_file())
    }

    fn load(&mut self, name: &str) -> std::result::Result<String, String> {
        // Symlinks must not lead out of the project (agent sandbox).
        let path = self.root.join(name);
        let inside = match (path.canonicalize(), self.root.canonicalize()) {
            (Ok(p), Ok(r)) => p.starts_with(r),
            _ => false,
        };
        if !inside {
            return Err(format!("{name}: outside the project"));
        }
        let ts = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
        transpile(&ts, name).map_err(|e| e.to_string())
    }
}

/// A JS host for the project at `root`.
pub fn project_host(root: &std::path::Path) -> Result<JsHost> {
    JsHost::new(Box::new(ProjectProvider {
        root: root.to_owned(),
    }))
    .map_err(BuildError::from)
}

impl From<amigo_trommel_js::JsError> for BuildError {
    fn from(e: amigo_trommel_js::JsError) -> Self {
        BuildError::Js(e.module, e.message)
    }
}
