use std::path::PathBuf;
use std::process::ExitCode;

use amigo_audio_core::sample::{WavBitDepth, write_wav};
use amigo_trommel_build::bundle::{BuildOptions, build};
use amigo_trommel_build::project::{Project, StrategyOverride};
use amigo_trommel_build::render::{DEFAULT_SAMPLE_RATE, render_pattern};
use amigo_trommel_build::{BuildError, Result, watch};
use clap::{Args, Parser, Subcommand, ValueEnum};

/// Builds amigo-trommel projects into .trommel bundles.
#[derive(Parser)]
#[command(name = "amigo-trommel-build", version)]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
    #[command(flatten)]
    options: Options,
}

#[derive(Subcommand)]
enum Command {
    /// Build the bundle (default).
    Build(Options),
    /// Rebuild whenever the project changes.
    Watch(Options),
    /// Validate only, write nothing.
    Validate(Options),
    /// Create the project marker `project.trommel` (nothing else).
    Init {
        /// Project directory.
        #[arg(default_value = ".")]
        project: PathBuf,
    },
    /// Render one pattern to an audio file.
    Render {
        /// Pattern name (file name without `.ts`).
        pattern: String,
        #[command(flatten)]
        options: Options,
    },
}

#[derive(Clone, Copy, ValueEnum, PartialEq, Eq)]
enum AudioFormat {
    Wav,
    Opus,
    Ogg,
}

#[derive(Args, Clone)]
struct Options {
    /// Project directory.
    #[arg(default_value = ".")]
    project: PathBuf,
    /// Output directory (bundle) or file (render).
    #[arg(short, long)]
    output: Option<PathBuf>,
    /// Pre-render all patterns (no dynamic patterns).
    #[arg(long, conflicts_with = "pre_render_none")]
    pre_render_all: bool,
    /// Pre-render nothing (all patterns dynamic).
    #[arg(long)]
    pre_render_none: bool,
    /// Audio format of pre-rendered patterns.
    #[arg(long, value_enum, default_value = "wav")]
    audio_format: AudioFormat,
    /// Sample rate of pre-rendered audio.
    #[arg(long, default_value_t = DEFAULT_SAMPLE_RATE)]
    sample_rate: u32,
    /// Cycles rendered for static patterns (overrides the config).
    #[arg(long)]
    cycles: Option<u32>,
    /// Verbose output and debug reports.
    #[arg(long)]
    verbose: bool,
    /// Treat warnings as errors.
    #[arg(long)]
    strict: bool,
}

fn load(o: &Options) -> Result<Project> {
    if o.audio_format != AudioFormat::Wav {
        return Err(BuildError::Invalid(
            "only --audio-format wav is available so far (Opus/OGG encoders are not implemented yet)".into(),
        ));
    }
    let project = Project::load(
        &o.project,
        StrategyOverride {
            all_static: o.pre_render_all,
            all_dynamic: o.pre_render_none,
        },
        o.cycles,
    )?;
    for w in &project.warnings {
        eprintln!("warning: {w}");
    }
    for e in &project.errors {
        eprintln!("error: {e}");
    }
    if !project.errors.is_empty() {
        return Err(BuildError::Invalid(format!(
            "{} error(s)",
            project.errors.len()
        )));
    }
    if o.strict && !project.warnings.is_empty() {
        return Err(BuildError::Invalid(format!(
            "{} warning(s) with --strict",
            project.warnings.len()
        )));
    }
    if o.verbose {
        for p in &project.patterns {
            eprintln!(
                "pattern {}: {:?} ({})",
                p.name, p.strategy, p.strategy_reason
            );
        }
    }
    Ok(project)
}

fn run_build(o: &Options) -> Result<()> {
    let project = load(o)?;
    let report = build(
        &project,
        &BuildOptions {
            output: o.output.clone().unwrap_or_else(|| o.project.join("dist")),
            sample_rate: o.sample_rate,
            verbose: o.verbose,
        },
    )?;
    println!(
        "built {} ({} voices, {} static + {} dynamic patterns, {} files, {:.1} KiB)",
        report.bundle.display(),
        project.voices.len(),
        report.static_patterns,
        report.dynamic_patterns,
        report.files,
        report.bytes as f64 / 1024.0
    );
    Ok(())
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    let result = match cli.command.unwrap_or(Command::Build(cli.options)) {
        Command::Build(o) => run_build(&o),
        Command::Validate(o) => load(&o).map(|p| {
            println!(
                "{}: {} voices, {} patterns — OK",
                p.name,
                p.voices.len(),
                p.patterns.len()
            );
        }),
        Command::Watch(o) => {
            let out = o.output.clone().unwrap_or_else(|| o.project.join("dist"));
            let _ = std::fs::create_dir_all(&out);
            watch::watch(&o.project, &out, || {
                if let Err(e) = run_build(&o) {
                    eprintln!("error: {e}");
                }
            })
        }
        Command::Init { project } => amigo_trommel_build::marker::create(&project).map(|created| {
            let path = project.join(amigo_trommel_build::marker::FILE);
            if created {
                println!("created {}", path.display());
            } else {
                println!("{} already exists, left unchanged", path.display());
            }
        }),
        Command::Render { pattern, options } => load(&options).and_then(|project| {
            let p = project
                .patterns
                .iter()
                .find(|p| p.name == pattern)
                .ok_or_else(|| BuildError::Invalid(format!("unknown pattern `{pattern}`")))?;
            let audio = render_pattern(&project, p, options.sample_rate)?;
            let out = options
                .output
                .clone()
                .unwrap_or_else(|| PathBuf::from(format!("{pattern}.wav")));
            write_wav(&out, &audio, 2, options.sample_rate, WavBitDepth::Int16)?;
            println!("rendered {} ({:.2} s)", out.display(), p.duration);
            Ok(())
        }),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("error: {e}");
            ExitCode::FAILURE
        }
    }
}
