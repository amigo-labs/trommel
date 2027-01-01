//! End-to-end builds of the demo project and of broken projects.

use std::path::{Path, PathBuf};

use amigo_trommel_build::bundle::{BuildOptions, build, sha256_hex, validate_bundle};
use amigo_trommel_build::project::{Project, Strategy, StrategyOverride, auto_strategy};
use serde_json::Value;

fn demo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples/demo.trommel")
}

fn temp_dir(name: &str) -> PathBuf {
    let dir =
        std::env::temp_dir().join(format!("trommel-build-test-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn build_demo(out: &Path) -> Value {
    let project = Project::load(&demo(), StrategyOverride::default(), None).unwrap();
    assert!(project.errors.is_empty(), "{:?}", project.errors);
    build(
        &project,
        &BuildOptions {
            output: out.to_owned(),
            sample_rate: 48_000,
            verbose: true,
        },
    )
    .unwrap();
    serde_json::from_slice(&std::fs::read(out.join("demo.trommel-bundle/manifest.json")).unwrap())
        .unwrap()
}

#[test]
fn builds_the_demo_project() {
    let out = temp_dir("demo");
    let manifest = build_demo(&out);
    assert_eq!(manifest["name"], "demo");
    assert_eq!(manifest["format_version"], "1.0");
    assert_eq!(
        manifest["voices"]["kick"]["samples"][0],
        "samples/kick-808.wav"
    );
    assert_eq!(manifest["voices"]["kick"]["external_params"][0], "punch");
    assert_eq!(manifest["patterns"]["intro"]["type"], "static");
    assert_eq!(manifest["patterns"]["intro"]["cycles"], 2);
    assert_eq!(manifest["patterns"]["combat-beat"]["type"], "dynamic");
    let bundle = out.join("demo.trommel-bundle");
    // Voice JSON points at the bundled sample and is valid for the core.
    let kick = std::fs::read_to_string(bundle.join("voices/kick.json")).unwrap();
    let def = amigo_audio_core::VoiceDefinition::from_json(&kick).unwrap();
    assert_eq!(def.sample_key(), "samples/kick-808.wav");
    // Dynamic pattern entry re-exports the transpiled module.
    let entry = std::fs::read_to_string(bundle.join("patterns/dynamic/combat-beat.js")).unwrap();
    assert!(entry.contains("modules/patterns/combat-beat.js"));
    let module = std::fs::read_to_string(bundle.join("modules/patterns/combat-beat.js")).unwrap();
    assert!(module.contains("definePattern") && !module.contains(": number"));
    assert!(!bundle.join("modules/trommel.config.js").exists());
    validate_bundle(&bundle).unwrap();
}

/// The pre-rendered pattern is bit-identical across runs and platforms.
#[test]
fn pre_render_is_deterministic() {
    let a = build_demo(&temp_dir("det-a"));
    let b = build_demo(&temp_dir("det-b"));
    let hash = a["patterns"]["intro"]["hash"].as_str().unwrap().to_owned();
    assert_eq!(hash, b["patterns"]["intro"]["hash"].as_str().unwrap());
    let expected =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/expected_intro_hash.txt");
    if std::env::var_os("TROMMEL_BLESS").is_some() {
        std::fs::write(&expected, format!("{hash}\n")).unwrap();
    } else {
        assert_eq!(std::fs::read_to_string(&expected).unwrap().trim(), hash);
    }
}

#[test]
fn strategy_overrides_and_detection() {
    let all_static = Project::load(
        &demo(),
        StrategyOverride {
            all_static: true,
            all_dynamic: false,
        },
        Some(1),
    )
    .unwrap();
    assert!(
        all_static
            .patterns
            .iter()
            .all(|p| p.strategy == Strategy::Static)
    );
    assert!(all_static.patterns.iter().all(|p| p.cycles == 1));
    assert_eq!(auto_strategy("s('bd*4').every(2, rev)").0, Strategy::Static);
    assert_eq!(auto_strategy("s('bd*4').degrade()").0, Strategy::Dynamic);
    assert_eq!(auto_strategy("s(\"bd? sd\")").0, Strategy::Dynamic);
    assert_eq!(auto_strategy("s(\"<bd|sd>\")").0, Strategy::Dynamic);
}

#[test]
fn reports_errors_of_broken_projects() {
    let dir = temp_dir("broken");
    let write = |p: &str, c: &str| {
        let path = dir.join(p);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, c).unwrap();
    };
    write(
        "voices/a.ts",
        "import { defineVoice, sample } from '@amigo/trommel';\nexport const a = defineVoice({ source: sample({ file: '../samples/missing.wav' }) });\n",
    );
    write("voices/b.ts", "export const = ;\n");
    write(
        "voices/c.ts",
        "import { defineVoice, sample } from '@amigo/trommel';\nexport const a = defineVoice({ source: sample({ file: 'x.wav' }) });\n",
    );
    write(
        "patterns/p.ts",
        "import { s } from '@strudel/core';\nexport default s('bd zz');\n",
    );
    write(
        "patterns/q.ts",
        "import { nope } from './nowhere';\nexport default nope;\n",
    );
    let project = Project::load(&dir, StrategyOverride::default(), None).unwrap();
    let errors = project.errors.join("\n");
    assert!(errors.contains("samples/missing.wav"), "{errors}");
    assert!(errors.contains("voices/b.ts"), "{errors}");
    assert!(errors.contains("already defined"), "{errors}");
    assert!(errors.contains("patterns/q.ts"), "{errors}");
    assert!(
        project.warnings.iter().any(|w| w.contains("`zz`")),
        "{:?}",
        project.warnings
    );
}

/// `patterns/boss/phase1.ts`: the re-export of a dynamic pattern in a
/// subfolder points at its module.
#[test]
fn nested_dynamic_patterns_reexport_their_module() {
    let dir = temp_dir("nested");
    std::fs::create_dir_all(dir.join("patterns/boss")).unwrap();
    std::fs::write(
        dir.join("patterns/boss/phase1.ts"),
        "import { s } from '@strudel/core';\nexport default s('bd?');\n",
    )
    .unwrap();
    let project = Project::load(&dir, StrategyOverride::default(), None).unwrap();
    assert!(project.errors.is_empty(), "{:?}", project.errors);
    let bundle = build(
        &project,
        &BuildOptions {
            output: dir.join("dist"),
            sample_rate: 48_000,
            verbose: false,
        },
    )
    .unwrap()
    .bundle;
    let entry = bundle.join("patterns/dynamic/boss/phase1.js");
    let source = std::fs::read_to_string(&entry).unwrap();
    let target = source.split('\'').nth(1).unwrap();
    assert!(
        entry.parent().unwrap().join(target).is_file(),
        "{source} leads nowhere"
    );
}

#[test]
fn hash_helper() {
    assert_eq!(
        sha256_hex(b""),
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
}
