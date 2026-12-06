//! `trommel-mcp`: MCP server over stdio for amigo-trommel projects.
//!
//! ```text
//! claude mcp add trommel -- trommel-mcp --workspace .
//! ```

use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::process::ExitCode;

use trommel_agent::Workspace;
use trommel_mcp::Server;

const USAGE: &str = "usage: trommel-mcp [--workspace <dir>] [--read-only]\n\n\
Serves amigo-trommel's agent tools over MCP (JSON-RPC on stdin/stdout).\n\
Every path stays inside the workspace (default: the current directory).\n\
Register with: claude mcp add trommel -- trommel-mcp --workspace .";

fn main() -> ExitCode {
    let mut workspace = PathBuf::from(".");
    let mut read_only = false;
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--workspace" | "-w" => match args.next() {
                Some(p) => workspace = PathBuf::from(p),
                None => {
                    eprintln!("--workspace needs a directory\n\n{USAGE}");
                    return ExitCode::from(2);
                }
            },
            "--read-only" => read_only = true,
            "--help" | "-h" => {
                println!("{USAGE}");
                return ExitCode::SUCCESS;
            }
            "--version" | "-V" => {
                println!("trommel-mcp {}", env!("CARGO_PKG_VERSION"));
                return ExitCode::SUCCESS;
            }
            other => {
                eprintln!("unknown argument `{other}`\n\n{USAGE}");
                return ExitCode::from(2);
            }
        }
    }
    let ws = match Workspace::new(&workspace, read_only) {
        Ok(ws) => ws,
        Err(e) => {
            eprintln!("workspace {}: {e}", workspace.display());
            return ExitCode::FAILURE;
        }
    };
    eprintln!(
        "trommel-mcp: workspace {}{}",
        ws.root().display(),
        if read_only { " (read-only)" } else { "" }
    );
    let mut server = Server::headless(ws);
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        if let Some(out) = server.handle_text(&line)
            && writeln!(stdout, "{out}")
                .and_then(|()| stdout.flush())
                .is_err()
        {
            break;
        }
    }
    ExitCode::SUCCESS
}
