# amigo-trommel — AGENTS.md

Anweisungen für alle Coding-Agents (Claude Code liest sie über `CLAUDE.md`, das nur diese Datei importiert) zum Bauen von amigo-trommel basierend auf den Specs in `docs/specs/audio/`.

## Projekt-Übersicht

amigo-trommel ist ein TypeScript-natives Game-Audio-Authoring-Tool. Sample-basierte Voices, Strudel-Pattern-System, Engine-Integration für die Amigo Engine.

**Wichtiges Naming:** Das Tool heißt **amigo-trommel**, nicht Trommel allein oder Chispa.

## Spec-Lesepfad

Bevor du etwas änderst, lies in dieser Reihenfolge:

1. `docs/specs/audio/_index.md` — Übersicht
2. `docs/specs/audio/amigo-trommel.md` — Hauptspec (Architektur, Workflow)
3. Die für deine aktuelle Aufgabe relevanten Detail-Specs (alle flach in `docs/specs/audio/`, auch `desktop-native.md` und `mcp.md`)

Spec-Status-Flow: `draft → ready → implementing → stable`. Der Stand je Spec steht in der Tabelle in `_index.md`: `amigo-audio-core` ist `stable`, die übrigen sind `implementing`.

## Stack-Constraints

- **Frontend:** Svelte 5 (kein React, kein Vue)
- **Audio-DSP:** Rust, kompiliert nach WASM (Web) und nativ (Desktop)
- **TS-Kompilierung:** SWC (nicht tsc für Produktiv-Builds)
- **JS-Runtime Web:** Browser-natives JS
- **JS-Runtime Native:** QuickJS-NG via rquickjs (nicht V8, nicht Boa)
- **Desktop-Wrapper:** Tauri v2 (nicht v1, nicht Electron)
- **Pattern-Sprache:** Strudel direkt verwendet, nicht reimplementiert

## Architektur-Regeln

### Wo Audio-DSP läuft

Audio-DSP läuft **immer** in Rust. JavaScript triggert Voices (sagt *was* passieren soll), Rust führt aus (macht *wie*). Das ist nicht verhandelbar — kein DSP-Code in JS.

### Wo Strudel läuft

Strudel-Pattern-Evaluation läuft im JS-Layer (Control-Thread), nicht im Audio-Thread. Strudel produziert Events, Events triggern Voices in Rust. Die Pattern-Eval-Frequenz ist niedrig (Events pro Sekunde, nicht Samples pro Sekunde).

### Source-of-Truth

TypeScript-Files im Projekt-Verzeichnis sind Source-of-Truth. Die UI ist ein Editor *über* TypeScript-Code. Es gibt kein proprietäres Binär-Format für Voices oder Patterns.

### Determinismus

Zwei Render-Pfade in `amigo-audio-core`:

- `render_deterministic` für CI/Pre-Render: plattform-übergreifend bit-identisch
- `render_realtime` für Runtime: plattform-spezifische Optimierungen erlaubt

Pre-Render-Output wird in CI via Hash-Test validiert.

## Stand und offene Punkte

Phase 1 ist in Umsetzung, seit v0.2.0 gibt es Releases. Offen laut `_index.md`: Tauri-Integration der Runtime, Opus/OGG im Build-Tool, persistente User-Marker, Encoder sowie ZIP-, npm- und Bild-Exporte.

Jede Änderung führt zu einem lauffähigen Zustand. Keine wochenlangen Refactoring-Phasen ohne sichtbares Ergebnis.

## Toolchain und Befehle

Rust ist in `rust-toolchain.toml` gepinnt (mit `wasm32-unknown-unknown`), dazu Node 22, pnpm 10 und `wasm-bindgen-cli` in genau der Version aus `Cargo.lock` (auch in `ci.yml` und `release.yml` gepinnt). Linux braucht `libasound2-dev`, für die Desktop-App zusätzlich `libwebkit2gtk-4.1-dev`, `libsoup-3.0-dev` und `librsvg2-dev`.

```bash
# Rust
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo clippy -p amigo-audio-core --target wasm32-unknown-unknown --features wasm -- -D warnings
cargo test --workspace                              # inkl. Determinismus-Hashes
cargo bench -p amigo-audio-core --bench realtime    # Performance-Ziele

# TypeScript (Reihenfolge zählt: der Editor prüft gegen das dist/ der Runtime)
pnpm install
pnpm build:wasm
pnpm --filter @amigo/trommel build
pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm --filter demo.trommel typecheck

# Editor
pnpm --filter amigo-trommel dev
pnpm --filter amigo-trommel e2e                     # Playwright
pnpm --filter amigo-trommel tauri dev

# Desktop-Shell: eigener Cargo-Workspace, von --workspace nicht erfasst
cd apps/amigo-trommel/src-tauri && mkdir -p ../dist && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

- **Generiert:** `crates/amigo-trommel-js/js/` ist die gebündelte Runtime für QuickJS. Nach Änderungen an `packages/amigo-trommel-runtime` `pnpm --filter @amigo/trommel bundle:core` laufen lassen und committen, sonst wird die CI rot.
- **Releases:** Conventional Commits; release-please pflegt den Release-PR, nach dem Merge baut `release.yml` Installer und CLIs (`docs/RELEASING.md`).

## Code-Konventionen

### Rust

- Edition 2024, `unsafe_code = "deny"` im Workspace
- `cargo fmt` vor jedem Commit
- `cargo clippy` darf keine Warnings haben
- Tests in `tests/`, Benchmarks in `benches/`
- Determinismus-Tests laufen auf allen Plattformen in CI

### TypeScript

- Strict Mode aktiviert
- Keine `any`-Types ohne expliziten Kommentar warum
- ESLint mit Standard-Regeln
- Voice-Definitionen müssen ohne `unknown`-Casts durch das Type-System gehen

### Svelte

- Svelte 5 mit Runes (`$state`, `$derived`, `$effect`)
- Kein Svelte-3/4-Pattern (no `let`-reactivity, no `$:`)

## Testing-Strategie

### Unit-Tests

- Rust: pro DSP-Modul Unit-Tests mit bekannten Input/Output-Paaren
- TypeScript: Vitest für Voice/Pattern-Serialization, Type-Tests

### Integration-Tests

- End-to-End Voice → Pattern → Audio-Render in CI
- Cross-Plattform Determinismus-Tests (Linux + Windows + macOS in CI)

### Performance-Benchmarks

- Voice-Trigger-Latenz < 1ms
- Realtime-Render: 256 Voices parallel ohne Dropouts (44.1kHz, Buffer 128)
- Audio-Analyse: 30s Sample in < 1s

## Verbotene Ansätze

Folgende Patterns sind absichtlich nicht erlaubt:

- **Synthese-from-Scratch Voices** (Phase 1): Voices basieren auf Samples. Oscillator-Sources sind Phase 2.
- **Eigene Pattern-Sprache:** Strudel wird direkt verwendet. Keine eigene Sprach-Implementation.
- **Tracker-UI:** Wurde bewusst weggelassen. Pattern-Modus hat Grid-View und Code-View, kein Tracker-Grid.
- **Adaptive-Music-Editor:** Adaptive Music lebt in der amigo-engine, nicht in Trommel.
- **VST/AU-Plugin-Hosting:** Bricht Source-of-Truth-Modell.
- **Browser-Storage für persistenten State:** `.trommel`-Projekte sind File-System-basiert, nicht IndexedDB.
- **Bidirektionale Tracker-Pattern-Code-Sync:** Wurde diskutiert und verworfen. Grid und Code sind zwei Sichten auf *Strudel-Code*, nicht zwei separate Daten-Modelle.

## Phasen-Disziplin

Phase 1 ist explizit definiert. Wenn du beim Implementieren auf ein Feature stößt, das in „Phase 2 — Erweiterungen" steht, **baue es nicht ein**. Erstelle stattdessen ein Issue oder TODO und arbeite an Phase-1-Scope weiter.

Versuchung wird groß sein, „nur kurz" Oscillator-Sources oder ML-Drum-Transcription einzubauen. Tu's nicht. Phase 1 muss zuerst rund werden.

## Verzeichnis-Struktur

Monorepo unter `amigo-labs/trommel`:

```
trommel/
├── crates/
│   ├── amigo-audio-core/            # DSP, Voices, Mixer, Analyse; nativ und WASM
│   ├── amigo-trommel-js/            # Runtime in QuickJS (rquickjs)
│   ├── amigo-trommel-native-audio/  # Audio-Ausgabe über cpal
│   ├── amigo-trommel-player/        # Spielt gebaute Bundles ab (für die Engine)
│   ├── trommel-agent/               # Agent-Tools über einem Projekt-Workspace
│   └── trommel-mcp/                 # MCP-Server (stdio)
├── packages/
│   ├── amigo-trommel-runtime/       # @amigo/trommel (TypeScript, Strudel, Worklet)
│   └── amigo-trommel-build/         # Build-CLI (Rust)
├── apps/amigo-trommel/              # Svelte-Editor; src-tauri/ = Desktop-Shell
├── examples/demo.trommel/           # Demo-Projekt, wird in der CI geprüft
├── docs/specs/audio/                # Specs
├── docs/site/                       # Daten für amigo-labs.dev/trommel
├── AGENTS.md                        # diese Datei (CLAUDE.md importiert sie nur)
└── Cargo.toml                       # Workspace
```

## Spec-Änderungen während Implementation

Wenn du beim Implementieren merkst, dass eine Spec lückenhaft, widersprüchlich oder unklar ist:

1. **Implementiere nicht ad-hoc.** Stoppe, dokumentiere die Frage.
2. **Schlage Spec-Änderung vor:** Konkrete Diff-artige Beschreibung, was geändert werden soll und warum.
3. **Erst nach Bestätigung implementieren.**

Specs sind die Single-Source-of-Truth des Designs. Code soll Specs entsprechen, nicht umgekehrt.
