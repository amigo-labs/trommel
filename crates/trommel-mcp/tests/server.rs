//! End-to-end tests of the MCP server on a copy of the demo project
//! (docs/specs/audio/mcp.md AC-01 … AC-08).

use std::fs;
use std::path::Path;

use serde_json::{Value, json};
use trommel_agent::Workspace;
use trommel_mcp::Server;

fn copy_dir(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for e in fs::read_dir(from).unwrap().flatten() {
        let name = e.file_name();
        if name == "node_modules" {
            continue;
        }
        let target = to.join(&name);
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &target);
        } else {
            fs::copy(e.path(), target).unwrap();
        }
    }
}

fn demo(read_only: bool) -> (tempfile::TempDir, Server) {
    let dir = tempfile::tempdir().unwrap();
    let demo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples/demo.trommel");
    copy_dir(&demo, &dir.path().join("demo"));
    let ws = Workspace::new(dir.path(), read_only).unwrap();
    (dir, Server::headless(ws))
}

fn rpc(s: &mut Server, method: &str, params: Value) -> Value {
    let out = s
        .handle(json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }))
        .expect("a reply");
    assert!(out.get("error").is_none(), "{out}");
    out["result"].clone()
}

fn call(s: &mut Server, name: &str, args: Value) -> Value {
    rpc(s, "tools/call", json!({ "name": name, "arguments": args }))
}

fn ok_json(res: &Value) -> Value {
    assert_eq!(res["isError"], false, "{}", res["content"][0]["text"]);
    serde_json::from_str(res["content"][0]["text"].as_str().unwrap()).unwrap()
}

fn err_text(res: &Value) -> String {
    assert_eq!(res["isError"], true, "{res}");
    res["content"][0]["text"].as_str().unwrap().to_owned()
}

#[test]
fn initialize_lists_tools_and_guide() {
    let (_d, mut s) = demo(false);
    let init = rpc(
        &mut s,
        "initialize",
        json!({ "protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": { "name": "t", "version": "0" } }),
    );
    assert_eq!(init["protocolVersion"], "2025-03-26");
    assert_eq!(init["serverInfo"]["name"], "trommel-mcp");
    assert!(
        s.handle(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))
            .is_none()
    );
    let tools = rpc(&mut s, "tools/list", json!({}));
    let names: Vec<&str> = tools["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    for n in [
        "project.info",
        "voice.update",
        "pattern.events",
        "render.pattern",
        "analyze.spectrogram",
        "midi.export",
    ] {
        assert!(names.contains(&n), "{n}");
    }
    let guide = rpc(
        &mut s,
        "resources/read",
        json!({ "uri": "trommel://guide" }),
    );
    assert!(
        guide["contents"][0]["text"]
            .as_str()
            .unwrap()
            .contains("Hearing without ears")
    );
    let unknown = s
        .handle(json!({ "jsonrpc": "2.0", "id": 2, "method": "nope" }))
        .unwrap();
    assert_eq!(unknown["error"]["code"], -32601);
}

#[test]
fn project_info_reads_demo() {
    let (_d, mut s) = demo(false);
    let info = ok_json(&call(&mut s, "project.info", json!({ "project": "demo" })));
    assert_eq!(info["errors"], json!([]));
    let voices: Vec<&str> = info["voices"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["id"].as_str().unwrap())
        .collect();
    assert_eq!(voices, ["kick", "snare"]);
    assert_eq!(info["patterns"].as_array().unwrap().len(), 2);
    assert!(
        info["samples"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p == "samples/drums/kick-808.wav")
    );
}

#[test]
fn sandbox_refuses_paths_outside() {
    let (_d, mut s) = demo(false);
    for p in ["..", "/etc", "demo/../.."] {
        let e = err_text(&call(&mut s, "project.info", json!({ "project": p })));
        assert!(e.contains("E007"), "{p}: {e}");
    }
    let e = err_text(&call(
        &mut s,
        "analyze.audio",
        json!({ "path": "../x.wav" }),
    ));
    assert!(e.contains("E007"));
}

#[test]
fn read_only_refuses_writes_but_renders() {
    let (d, mut s) = demo(true);
    let e = err_text(&call(
        &mut s,
        "voice.update",
        json!({ "project": "demo", "id": "kick", "patch": { "gain": 0.5 } }),
    ));
    assert!(e.contains("E008"), "{e}");
    let e = err_text(&call(
        &mut s,
        "render.voice",
        json!({ "project": "demo", "voice": "kick", "out": "k.wav" }),
    ));
    assert!(e.contains("E008"), "{e}");
    assert!(!d.path().join("k.wav").exists());
    let r = ok_json(&call(
        &mut s,
        "render.voice",
        json!({ "project": "demo", "voice": "kick" }),
    ));
    assert!(r["levels"]["peakDb"].as_f64().unwrap() > -30.0);
}

#[test]
fn voice_update_rewrites_only_the_definition() {
    let (d, mut s) = demo(false);
    let file = d.path().join("demo/voices/drums/kick.ts");
    let mut src = fs::read_to_string(&file).unwrap();
    src.push_str("\n// keep me\nexport const other = 1;\n");
    fs::write(&file, &src).unwrap();
    let before = ok_json(&call(
        &mut s,
        "voice.get",
        json!({ "project": "demo", "id": "kick" }),
    ));
    assert_eq!(
        before["definition"]["source"]["file"],
        "samples/drums/kick-808.wav"
    );
    let res = call(
        &mut s,
        "voice.update",
        json!({
            "project": "demo", "id": "kick",
            "patch": { "filter": { "type": "lowpass", "cutoff": 800, "resonance": 0.3 } }
        }),
    );
    let out = ok_json(&res);
    assert_eq!(out["definition"]["filter"]["cutoff"], 800);
    let after = fs::read_to_string(&file).unwrap();
    assert!(
        after.contains("// keep me") && after.contains("export const other = 1;"),
        "{after}"
    );
    assert!(after.contains("filter("), "{after}");
    assert!(
        after.contains("'../../samples/drums/kick-808.wav'"),
        "{after}"
    );
}

#[test]
fn invalid_edits_are_not_written() {
    let (d, mut s) = demo(false);
    let file = d.path().join("demo/patterns/intro.ts");
    let before = fs::read_to_string(&file).unwrap();
    let e = err_text(&call(
        &mut s,
        "pattern.update",
        json!({ "project": "demo", "name": "intro", "source": "export default 42;" }),
    ));
    assert!(e.contains("not written"), "{e}");
    assert_eq!(fs::read_to_string(&file).unwrap(), before);
    let e = err_text(&call(
        &mut s,
        "voice.update",
        json!({ "project": "demo", "id": "kick", "patch": { "source": { "file": "samples/missing.wav" } } }),
    ));
    assert!(e.contains("does not exist"), "{e}");
    let e = err_text(&call(
        &mut s,
        "voice.update",
        json!({ "project": "demo", "id": "kick", "patch": { "gain": 0.5 } }),
    ));
    assert!(e.contains("unknown voice field(s): gain"), "{e}");
}

#[test]
fn voice_create_and_pattern_create() {
    let (d, mut s) = demo(false);
    let v = ok_json(&call(
        &mut s,
        "voice.create",
        json!({
            "project": "demo", "id": "tom",
            "definition": { "kind": "sample", "source": { "kind": "sample", "file": "samples/drums/kick-808.wav" } }
        }),
    ));
    assert_eq!(v["file"], "voices/tom.ts");
    assert!(
        fs::read_to_string(d.path().join("demo/voices/tom.ts"))
            .unwrap()
            .contains("defineVoice(")
    );
    let p = ok_json(&call(
        &mut s,
        "pattern.create",
        json!({
            "project": "demo", "name": "fill", "tracks": ["s(\"tom tom tom tom\")", "s(\"~ sd\")"], "tempo": 140
        }),
    ));
    assert_eq!(p["tempo"], 140.0);
    assert_eq!(p["voices"], json!(["snare", "tom"]));
    let ev = ok_json(&call(
        &mut s,
        "pattern.events",
        json!({ "project": "demo", "name": "fill" }),
    ));
    assert_eq!(ev["countsPerVoice"]["tom"], 4);
    assert_eq!(ev["countsPerVoice"]["snare"], 1);
    let u = ok_json(&call(
        &mut s,
        "pattern.update",
        json!({
            "project": "demo", "name": "fill", "tempo": 100, "tracks": [{ "op": "remove", "index": 1 }]
        }),
    ));
    assert_eq!(u["tempo"], 100.0);
    assert_eq!(u["voices"], json!(["tom"]));
}

#[test]
fn pattern_events_match_the_rhythm() {
    let (_d, mut s) = demo(false);
    let ev = ok_json(&call(
        &mut s,
        "pattern.events",
        json!({ "project": "demo", "name": "intro", "cycles": 2 }),
    ));
    // s('bd ~ ~ bd ~ ~ bd ~') and s('~ sd') per cycle.
    assert_eq!(ev["countsPerVoice"]["kick"], 6);
    assert_eq!(ev["countsPerVoice"]["snare"], 2);
    let first = &ev["events"].as_array().unwrap()[0];
    assert_eq!(first["time"], 0.0);
}

#[test]
fn renders_are_deterministic_and_return_images() {
    let (d, mut s) = demo(false);
    let args = json!({ "project": "demo", "name": "intro", "out": "intro.wav", "images": ["spectrogram", "waveform"] });
    let a = call(&mut s, "render.pattern", args.clone());
    let first = fs::read(d.path().join("intro.wav")).unwrap();
    let b = call(&mut s, "render.pattern", args);
    assert_eq!(first, fs::read(d.path().join("intro.wav")).unwrap());
    assert_eq!(ok_json(&a), ok_json(&b));
    let content = a["content"].as_array().unwrap();
    assert_eq!(content.len(), 3);
    assert_eq!(content[1]["type"], "image");
    assert_eq!(content[1]["mimeType"], "image/png");
    let json = ok_json(&a);
    assert!(
        json["levels"]["bands"]["low"].as_f64().unwrap() > 0.2,
        "{json}"
    );
    assert!(!json["onsets"].as_array().unwrap().is_empty());

    let audio = call(
        &mut s,
        "render.voice",
        json!({ "project": "demo", "voice": "snare", "includeAudio": true }),
    );
    assert_eq!(audio["content"][1]["type"], "audio");
}

#[test]
fn analysis_tools() {
    let (_d, mut s) = demo(false);
    let a = ok_json(&call(
        &mut s,
        "analyze.audio",
        json!({ "path": "demo/samples/drums/snare.wav", "include": ["onsets", "silence"] }),
    ));
    assert!(a["levels"]["crestDb"].as_f64().unwrap() > 6.0);
    assert!(a["onsets"].is_array());
    let img = call(
        &mut s,
        "analyze.spectrogram",
        json!({ "path": "demo/samples/drums/snare.wav", "width": 300, "height": 100 }),
    );
    assert_eq!(img["content"][1]["type"], "image");
    let e = err_text(&call(
        &mut s,
        "analyze.audio",
        json!({ "path": "demo/trommel.config.ts" }),
    ));
    assert!(!e.is_empty());
}

#[test]
fn midi_roundtrip() {
    let (d, mut s) = demo(false);
    let out = ok_json(&call(
        &mut s,
        "midi.export",
        json!({ "project": "demo", "name": "intro", "out": "intro.mid" }),
    ));
    assert!(out["bytes"].as_u64().unwrap() > 20);
    assert_eq!(&fs::read(d.path().join("intro.mid")).unwrap()[..4], b"MThd");
    let imp = ok_json(&call(
        &mut s,
        "midi.import",
        json!({ "project": "demo", "path": "intro.mid", "name": "intro-midi" }),
    ));
    let mut voices: Vec<String> = serde_json::from_value(imp["voices"].clone()).unwrap();
    voices.sort();
    assert_eq!(voices, ["kick", "snare"]);
}

/// A melodic channel becomes `note(...)` tracks, which the new file imports.
#[test]
fn midi_import_of_a_melody_evaluates() {
    let (d, mut s) = demo(false);
    let track = [
        0x00, 0x90, 60, 100, 0x60, 0x80, 60, 0, 0x00, 0xff, 0x2f, 0x00,
    ];
    let mut mid = b"MThd\0\0\0\x06\0\0\0\x01\0\x60MTrk\0\0\0".to_vec();
    mid.push(track.len() as u8);
    mid.extend(track);
    fs::write(d.path().join("melody.mid"), mid).unwrap();
    let imp = ok_json(&call(
        &mut s,
        "midi.import",
        json!({ "project": "demo", "path": "melody.mid", "name": "melody", "voices": { "60": "kick" } }),
    ));
    assert_eq!(imp["voices"], json!(["kick"]));
    assert_eq!(imp["bars"], 1);
    assert!(imp["events"].as_u64().unwrap() > 0);
}

/// The project only reads voices below `voices/`: anywhere else the tool
/// must refuse instead of leaving a file behind and reporting an error.
#[test]
fn voice_create_outside_the_voices_folder_leaves_no_file() {
    let (d, mut s) = demo(false);
    for file in ["kick2.ts", "voices/index.ts", "patterns/kick2.ts"] {
        err_text(&call(
            &mut s,
            "voice.create",
            json!({
                "project": "demo", "id": "kick2", "file": file,
                "definition": { "kind": "sample", "source": { "kind": "sample", "file": "samples/drums/kick-808.wav" } },
            }),
        ));
        assert!(!d.path().join("demo").join(file).exists(), "{file}");
    }
}

/// A rejected edit gives back the old file, also when it is not UTF-8.
#[test]
fn rejected_edit_restores_a_file_that_is_not_utf8() {
    let (d, mut s) = demo(false);
    let path = d.path().join("demo/patterns/latin1.ts");
    let old = b"// Gr\xfc\xdfe\nexport default 1;\n".to_vec();
    fs::write(&path, &old).unwrap();
    err_text(&call(
        &mut s,
        "pattern.update",
        json!({ "project": "demo", "name": "latin1", "source": "export default ;" }),
    ));
    assert_eq!(fs::read(&path).unwrap(), old);
}

#[test]
fn build_writes_bundle() {
    let (d, mut s) = demo(false);
    let b = ok_json(&call(
        &mut s,
        "project.build",
        json!({ "project": "demo", "out": "out" }),
    ));
    assert!(
        d.path()
            .join(b["bundle"].as_str().unwrap())
            .join("manifest.json")
            .is_file(),
        "{b}"
    );
}
