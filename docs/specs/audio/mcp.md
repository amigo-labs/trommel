---
title: amigo-trommel — MCP (Agent-Steuerung)
status: implementing
phase: 1
created: 2026-12-06
size: XL
depends_on: [amigo-trommel, amigo-trommel-build, audio-analysis, desktop-native]
---

# MCP: Agents steuern amigo-trommel

## Kontext

Agents (Claude Code und andere MCP-Clients) sollen Trommel-Projekte lesen, ändern, rendern und auswerten können. Vorbild ist Pincel:

- `pincel-agent` ist eine plattformfreie Tool-Schicht.
- `pincel-mcp` ist ein headless stdio-Server mit Workspace-Sandbox.
- Die Desktop-App bietet zusätzlich einen Live-Endpunkt (Streamable HTTP auf 127.0.0.1 mit Bearer-Token, opt-in). Er leitet Tool-Aufrufe an den offenen Editor weiter.

**Abgrenzung zu Phase 2 „AI-Integration":** Diese Spec baut keine Generierung oder Vorschläge in Trommel ein und bindet kein Modell an. Trommel stellt nur eine Steuer-Schnittstelle bereit; die Intelligenz liegt beim externen Agent. Die Erweiterung ist vom Owner explizit beauftragt (2026-12-06).

### Wie ein Agent Audio „versteht"

Ein Sprachmodell hört kein Audio. Die Tools liefern deshalb Repräsentationen, mit denen ein Modell arbeiten kann:

- **Symbolisch:**
  - Voice-Definitionen als JSON/TS
  - Strudel-Code
  - abgefragte Event-Listen (Zeit, Voice, Note, Gain)
  - MIDI
- **Messwerte:**
  - Peak, RMS, Crest-Faktor
  - Länge, Stille
  - Onsets, BPM, Loop-Punkte
  - Spektral-Centroid und Band-Energien (Bass/Mitten/Höhen) je Zeitfenster
- **Bilder:** Waveform- und Spektrogramm-PNG. Multimodale Modelle lesen sie.
- **Audio selbst:** WAV als Datei im Workspace für Menschen oder Tools, optional als MCP-`audio`-Content (siehe F2).

Damit kann ein Agent zum Beispiel prüfen: „Die Snare ist 6 dB lauter als die Kick", „Der Loop hat bei 1.5 s einen Knack (Peak an der Nahtstelle)" oder „Pattern feuert 16 Events pro Zyklus".

## Scope

### In Scope

1. **`crates/trommel-agent`:** plattformfreie Tool-Registry (`area.verb`).
   - Tools: `list_tools`, `call`, Ressourcen (`trommel://guide`, `trommel://project`).
   - Datei-I/O läuft nur über ein `FileHost`-Trait des Hosts.
   - TS-Auswertung erfolgt über `amigo-trommel-js` (QuickJS); Rendern und Analyse über `amigo-audio-core`.
2. **`crates/trommel-mcp`:** Binary, stdio JSON-RPC 2.0, MCP-Protokollversion wie Pincel.
   - Optionen: `--workspace <dir>` (Sandbox, Symlinks eingeschlossen) und `--read-only`.
   - Registrierung: `claude mcp add trommel -- trommel-mcp --workspace .`
3. **Live-Endpunkt in der Desktop-App:**
   - Einstellung „AI-Agents dürfen Trommel steuern" (aus per Default).
   - Streamable HTTP auf 127.0.0.1 mit zufälligem 256-bit-Bearer-Token, das im App-Config-Verzeichnis gespeichert wird.
   - Tool-Aufrufe gehen an den offenen Editor.
   - Statusanzeige „AI verbunden" mit Trennen-Knopf.
   - Strings auf Englisch und Deutsch.
4. **Gemeinsamer Codegen:**
   - Tools, die Voices oder Patterns ändern, schreiben TypeScript mit demselben Codegen wie der Editor (`codegen.ts` und `source.ts`).
   - Beide werden ins QuickJS-Bundle `trommel-core.js` aufgenommen.
   - So gibt es keine zweite Implementierung, und TS bleibt Source-of-Truth.
5. **Guide-Ressource** (`guide.md`): erklärt dem Agent Projektaufbau, Voice-Skelett, Strudel-Grundlagen und Workflow-Tipps (rendern → analysieren → anpassen).

### Out of Scope

- Generative Audio-Modelle (Phase 2 „AI-Integration").
- Live-Modus in der PWA (eine Browserseite kann keinen Server hosten).
- Remote-/gehostetes MCP (nur lokal).
- In-App-Chat-Panel wie Pincels `ai-chat-panel` (eigene spätere Spec).

## Tool-Set (v1)

| Tool | Wirkung |
|---|---|
| `project.info` | Config, Liste der Voices/Patterns/Samples, Mixer |
| `project.validate` | wie `amigo-trommel-build validate`, Fehler mit Datei/Zeile |
| `project.build` | Bundle bauen (Ausgabe im Workspace) |
| `voice.list` / `voice.get` | Voice-Definitionen als JSON plus TS-Quelle |
| `voice.create` | neue Voice-Datei aus JSON (Codegen) |
| `voice.update` | JSON-Patch auf eine Voice, zurückgeschrieben ins TS |
| `voice.delete` | Datei löschen |
| `pattern.list` / `pattern.get` | Pattern-Code und Metadaten |
| `pattern.create` / `pattern.update` | Strudel-Code und Pattern-Eigenschaften setzen |
| `pattern.events` | Events für N Zyklen abfragen (Zeit, Voice, Note, Gain) |
| `mixer.get` / `mixer.update` | Busse, Gains, Sends, FX |
| `sample.list` | Samples mit Länge, Kanälen, Rate |
| `sample.import` | Sample-Datei im Workspace ins Projekt übernehmen |
| `render.voice` | Voice rendern (Note, Velocity, Dauer, Parameter), WAV in den Workspace, Messwerte zurück |
| `render.pattern` | Pattern über N Zyklen rendern, WAV plus Messwerte |
| `analyze.audio` | Messwerte (siehe oben) für ein Sample oder Render |
| `analyze.spectrogram` | Spektrogramm als PNG (optional Zeitbereich) |
| `analyze.waveform` | Waveform als PNG mit Onset-/Loop-Markern |
| `midi.import` / `midi.export` | SMF ↔ Step-Tracks / Pattern |

Im Live-Modus kommen hinzu:

- `transport.play` / `transport.stop`: Voice oder Pattern hörbar für den Menschen abspielen.
- `editor.select`: Voice oder Pattern im Editor öffnen.

## Akzeptanzkriterien

### Headless-Server

- AC-01: `trommel-mcp --workspace <dir>` beantwortet `initialize`, `tools/list`, `tools/call`, `resources/list` und `resources/read`.
- AC-02: Jeder Pfad außerhalb des Workspace (absolut, `..` oder Symlink) wird mit `E007: path outside workspace` abgelehnt.
- AC-03: Mit `--read-only` schlagen alle schreibenden Tools fehl (`isError: true`); lesende, rendernde und analysierende Tools liefern dann nur Ergebnisse, keine Dateien.
- AC-04: Nach `voice.update` ist die TS-Datei so geändert, wie der Editor sie ändern würde (gleicher Codegen). Kommentare und fremder Code außerhalb des `defineVoice`-Arguments bleiben unverändert.
- AC-05: `render.voice` und `render.pattern` nutzen `render_deterministic`. Gleiche Eingaben ergeben identische Hashes auf allen CI-Plattformen.
- AC-06: `analyze.spectrogram` und `analyze.waveform` liefern PNG als MCP-`image`-Content plus JSON-Metadaten (Achsen, Zeitbereich).
- AC-07: `pattern.events` liefert für das Demo-Pattern `combat-beat` dieselben Events wie `queryEvents` im Editor.
- AC-08: Fehler in TS-Dateien kommen als `isError: true` mit Datei, Zeile und Meldung zurück, nicht als Protokollfehler.

### Live-Desktop

- AC-09: Ohne aktivierte Einstellung lauscht kein Endpunkt.
- AC-10: Ist die Einstellung an, lauscht der Endpunkt nur auf 127.0.0.1. Der Dialog zeigt Token und Client-Befehl (`claude mcp add --transport http …`).
- AC-11: Requests ohne Token oder mit falschem Token werden abgelehnt; kein Tool läuft.
- AC-12: `tools/list` im Live-Modus liefert dieselben Tools wie headless plus die Live-Tools.
- AC-13: Ein ändernder Tool-Aufruf erscheint sofort im Editor und ist genau ein Undo-Schritt.
- AC-14: Während ein Modal-Dialog offen ist, schlagen Aufrufe sofort fehl („editor busy"). Nach 30 s ohne Ergebnis schlägt ein Aufruf mit Timeout fehl.
- AC-15: Während mindestens eine Client-Session offen ist, zeigt die Statusleiste „AI verbunden"; der Trennen-Knopf beendet alle Sessions.
- AC-16: Dateien außerhalb des Projektordners werden nur über Nutzer-Dialoge gelesen oder geschrieben.

## Technische Notizen

- **Struktur:** Pincels Aufteilung übernehmen.
  - `trommel-agent` macht keine I/O.
  - `trommel-mcp` enthält Sandbox und stdio-Loop.
  - `src-tauri` enthält den HTTP-Endpunkt (`hyper` 1.x).
  - Die Webview führt dieselben Tools über ein WASM-Build von `trommel-agent` aus, oder per IPC im Tauri-Prozess (siehe F3).
- **Analyse-Erweiterung:**
  - Peak/RMS/Crest und Band-Energien sind neue, kleine Funktionen in `amigo-audio-core::analysis`, mit Unit-Tests gegen bekannte Signale.
  - LUFS (BS.1770) ist bewusst nicht in v1 (F4).
- **PNG-Encoding:** Mit dem `png`-Crate (MIT/Apache-2.0). Die Spektrogramm-Farbskala entspricht der im Editor.

### Neue Abhängigkeiten (Vorschlag)

| Crate | Zweck | Lizenz |
|---|---|---|
| `png` | Spektrogramm-/Waveform-Bilder | MIT/Apache-2.0 |
| `hyper`, `hyper-util` | Live-HTTP-Endpunkt | MIT |
| `getrandom` | Token | MIT/Apache-2.0 |
| `base64` | Bild-/Audio-Content | MIT/Apache-2.0 |

## Entscheidungen (2026-12-06, bestätigt vom Owner)

- **F1:** MCP wird jetzt gebaut, als eigene Spec und getrennt von Phase 2 „AI-Integration“.
- **F2:**
  - Feedback kommt als JSON-Messwerte plus PNG-Bilder; die WAV wird als Datei in den Workspace geschrieben.
  - Begründung: Claude liest Bilder, aber kein Audio.
  - MCP-`audio`-Content gibt es nur mit `includeAudio: true`, für Clients, die Audio verarbeiten. Standard ist aus.
- **F3:** (a) Live-Tools laufen im Tauri-Prozess (Rust und QuickJS). Der Editor lädt geänderte Dateien neu, Undo läuft über Datei-Snapshots.
- **F4:** LUFS ist nicht Teil von v1. Peak, RMS, Crest-Faktor und Band-Energien reichen.

## Implementierungsstand (2026-12-06)

### Headless-Server: fertig

AC-01 bis AC-08 sind durch `crates/trommel-mcp/tests/server.rs` abgedeckt.

Implementierungs-Annahmen:

- **Projektdateien direkt (statt `FileHost`):**
  - `trommel-agent` liest und schreibt Projektdateien direkt, aber nur über `Workspace` (Sandbox mit Symlink-Prüfung).
  - Grund: Trommel-Projekte sind Verzeichnisse von TS-Dateien, es gibt kein In-Memory-Dokument wie bei Pincel.
  - `amigo-trommel-build` lehnt zusätzlich Modul-Symlinks ab, die aus dem Projekt führen.
- **Codegen:** `codegen.ts` und `source.ts` liegen jetzt in `@amigo/trommel` (`src/codegen/`). Editor und QuickJS-Bundle nutzen sie gemeinsam.
- **Pfadformat:** Voice-JSON in den Tools trägt `source.file` projektrelativ. Beim Schreiben wird der Pfad in die dateirelative Form des Editors umgerechnet.
- **Validierung:** Schreibende Tools werten das Projekt nach dem Schreiben neu aus. Hat die Datei dann Fehler, wird der vorige Stand wiederhergestellt („not written …“).
- **Messwerte:**
  - Neu in `amigo-audio-core::analysis::levels`: Peak, RMS, Crest-Faktor, Clipping, DC-Offset, Bandanteile (<250 Hz / 250–2k / 2–6k / >6k) und Centroid, jeweils gesamt und pro Fenster.
  - Floats werden in Tool-Antworten auf 3 Nachkommastellen gerundet.
- **`render.voice`:** rendert mit `hold` (Standard 0,5 s) bis zum Release plus `tail` (Standard 1,5 s), bei 48 kHz mit Sinc-Interpolation.
- **`render.pattern`:** nutzt dieselbe Loop-Renderung wie der Build-Pre-Render.
- **Kein `file.*`-Tool:** MCP-Clients wie Claude Code haben eigene Datei-Tools; Voice- und Pattern-Quellen liefern `voice.get` und `pattern.get`.

### Live-Desktop

Der Code liegt in `src-tauri/src/agent.rs`, `lib/agent/agent.svelte.ts` und `AgentDialog.svelte`.

Geprüft in der gebauten App (Xvfb, curl gegen den Endpunkt, Klicks per xdotool):

| AC | Stand |
|---|---|
| AC-09 | ✅ aus per Default |
| AC-10 | ✅ nur 127.0.0.1, Dialog mit Token und Befehl |
| AC-11 | ✅ 401 ohne oder mit falschem Token |
| AC-12 | ✅ Agent-Tools plus `transport.play`, `transport.stop` und `editor.select` |
| AC-13 | ✅ `voice.update` → Datei geändert, Editor neu geladen; „↶ Agent“ stellt die Datei wieder her |
| AC-14 | ✅ „editor busy: a dialog is open“; Timeout nach 30 s implementiert |
| AC-15 | ✅ „AI verbunden“ mit Trennen |
| AC-16 | ✅ Der Workspace ist der Projektordner |

Implementierungs-Annahmen:

- **Undo:** Der Editor hatte kein Undo. Agent-Änderungen haben deshalb einen eigenen Undo-Stapel aus Datei-Snapshots:
  - Er umfasst `.ts`-Quellen und neu angelegte Dateien unter `voices/`, `patterns/` und `samples/`.
  - Bedienung: Button „↶ Agent (n)“ oder Menü Bearbeiten ▸ „Letzte Agent-Änderung rückgängig“.
  - Render- und Build-Ausgaben gehören nicht dazu.
- **Sync mit dem Editor:** Vor jedem Projekt-Tool speichert der Editor offene Änderungen (`flush`), nach schreibenden Tools lädt er neu (`reload`). Beides läuft über ein Request/Reply-Event mit 10 s Timeout.
- **Transport:** Streamable HTTP mit JSON-Antworten (kein SSE). `GET` liefert 405. Der Server vergibt Sessions über `Mcp-Session-Id`; `DELETE` beendet eine Session. Browser-`Origin` außer localhost wird abgelehnt.
- **Default-Port:** 39218 (Pincel nutzt 39217). Ist der Port belegt, wählt die App einen freien Port, speichert ihn und weist im Dialog darauf hin.
- **Sprache:** Die Strings sind nur deutsch. Der Editor hat noch kein i18n-System; Englisch kommt mit einer eigenen i18n-Spec.
