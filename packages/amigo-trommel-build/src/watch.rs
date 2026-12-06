//! Watch mode: rebuilds when project sources change.

use std::path::Path;
use std::sync::mpsc;
use std::time::Duration;

use notify::{RecursiveMode, Watcher};

use crate::error::{BuildError, Result};

/// Calls `rebuild` once and then after every change below `root`
/// (debounced). Changes inside `ignore` (the output directory) are skipped.
pub fn watch(root: &Path, ignore: &Path, mut rebuild: impl FnMut()) -> Result<()> {
    let (tx, rx) = mpsc::channel();
    let mut watcher = notify::recommended_watcher(move |event| {
        let _ = tx.send(event);
    })
    .map_err(|e| BuildError::Invalid(format!("watch: {e}")))?;
    watcher
        .watch(root, RecursiveMode::Recursive)
        .map_err(|e| BuildError::Invalid(format!("watch: {e}")))?;
    let ignore = ignore.canonicalize().unwrap_or_else(|_| ignore.to_owned());
    let relevant = |event: &notify::Result<notify::Event>| match event {
        Ok(e) => e.paths.iter().any(|p| {
            let p = p.canonicalize().unwrap_or_else(|_| p.clone());
            !p.starts_with(&ignore) && !p.components().any(|c| c.as_os_str() == "node_modules")
        }),
        Err(_) => false,
    };
    rebuild();
    while let Ok(event) = rx.recv() {
        if !relevant(&event) {
            continue;
        }
        // Debounce bursts of events (editors write several times).
        while rx.recv_timeout(Duration::from_millis(250)).is_ok() {}
        rebuild();
    }
    Ok(())
}
