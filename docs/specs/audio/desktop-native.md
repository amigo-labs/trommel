---
title: amigo-trommel — Native Desktop-App
status: implementing
phase: 1
created: 2026-12-06
size: L
depends_on: [amigo-trommel, amigo-audio-core, amigo-trommel-runtime]
---

# Native Desktop-App

## Kontext

Die Hauptspec (`amigo-trommel.md`) legt für Desktop fest: Audio-Output nativ über cpal, Pattern-Eval über QuickJS-NG, MIDI nativ über `midir`. Phase 1 hat bisher nur eine Tauri-v2-Shell mit nativem Projektzugriff gebaut. Audio läuft dort noch über Web Audio in der Webview. Ziel dieser Spec: Trommel-Desktop ist so nativ wie Pincel-Desktop (Referenz: `amigo-labs/amigo-pincel`, `docs/specs/desktop-app.md`).

Diese Spec schließt also Phase-1-Lücken (cpal, `midir`) und ergänzt die Desktop-Integration, die Pincel bereits hat.

## Scope

### In Scope

1. **Natives Audio:**
   - `amigo-audio-core` läuft im Tauri-Prozess (`render_realtime`) und gibt über cpal aus.
   - Die Webview spielt in der Desktop-App kein Audio mehr ab.
   - Ein neuer `TauriAudioEngine` (TS) implementiert dasselbe `AudioEngine`-Interface wie `WebAudioEngine`. Er schickt Voice-Trigger, Parameter und Mixer-Änderungen per Tauri-IPC an Rust.
2. **Pattern-Wiedergabe nativ:**
   - Der Editor-Pattern-Player scheduled Events weiterhin im JS-Control-Thread der Webview, mit Lookahead wie bisher.
   - Die Events gehen mit Zeitstempel in Audio-Frames an Rust, das sie sample-genau auslöst.
   - QuickJS wird im Editor nicht benötigt, nur in Build und Player.
3. **Natives MIDI:**
   - `midir` für MIDI-In (Live-Trigger) und MIDI-Out im Desktop.
   - Web MIDI bleibt für die PWA.
4. **Native Shell wie Pincel:**
   - Natives Menü (macOS App-Menü; Windows/Linux Fenster-Menü) mit Datei ▸ Projekt öffnen/Zuletzt geöffnet/Build, Bearbeiten ▸ Rückgängig/Wiederholen, Ansicht, Hilfe.
   - Single-Instance (`tauri-plugin-single-instance`): ein zweiter Start öffnet das Projekt im laufenden Fenster.
   - Projekt per CLI-Argument öffnen: `amigo-trommel <projektordner>`.
   - Marker-Datei `project.trommel` im Projektordner (F3). Das Betriebssystem ordnet die Endung `.trommel` der App zu, und ein Doppelklick öffnet den Ordner, in dem die Datei liegt.
   - „Zuletzt geöffnet"-Liste in einer JSON-Datei im App-Config-Verzeichnis, nicht im Browser-Storage.
   - Fensterzustand (Größe/Position) wird gespeichert.
5. **Updater und Release:**
   - `tauri-plugin-updater` mit signierten Releases.
   - Release-Workflow baut Bundles für Linux (AppImage/deb), Windows (MSI/NSIS) und macOS (dmg).
   - Release-Versionierung über release-please wie bei Pincel.

### Out of Scope

- Mobile (Phase 2).
- Audio-Plugin-Hosting (verboten, bricht Source-of-Truth).
- Native Encoder Opus/Vorbis/MP3: eigene Entscheidung, siehe offene Frage in `import-export-formats.md`.

## Akzeptanzkriterien

- AC-01: In der Desktop-App erzeugt das Abspielen einer Voice Ton über cpal. In der Webview existiert dann kein `AudioContext`.
- AC-02: Voice-Trigger-Latenz von IPC-Eingang bis zum ersten Sample im cpal-Puffer ist kleiner als 1 ms plus Puffergröße (Benchmark).
- AC-03: Ein Pattern läuft im Desktop über 60 s ohne Drift gegenüber `render_deterministic` (Event-Zeitpunkte ±1 Block).
- AC-04: Parameter-Änderungen im Voice-Editor wirken hörbar innerhalb eines Blocks.
- AC-05: Ohne Audio-Ausgabegerät startet die App trotzdem. Die Statusleiste zeigt „Kein Audiogerät". Rendern und Analyse funktionieren weiter.
- AC-06: Ein Gerätewechsel (Kopfhörer ab- oder angesteckt) startet den Stream auf dem neuen Default-Gerät neu, ohne App-Neustart.
- AC-07: MIDI-In über `midir` triggert Voices im Desktop. Geräte erscheinen im MIDI-Dialog.
- AC-08: Ein zweiter App-Start mit Projektpfad fokussiert das laufende Fenster und öffnet dort das Projekt (Rückfrage bei ungespeicherten Änderungen).
- AC-09: Das native Menü löst dieselben Aktionen aus wie die Toolbar. Tastenkürzel sind plattformgerecht (Cmd/Ctrl).
- AC-10: „Zuletzt geöffnet" überlebt einen Neustart. Nicht mehr existierende Ordner werden ausgegraut.
- AC-11: Der Updater prüft beim Start (abschaltbar) und installiert nur signierte Updates.
- AC-12: CI baut die Desktop-Bundles auf Linux, Windows und macOS. Der Release-Workflow lädt sie hoch.
- AC-13: Die PWA verhält sich unverändert (Web Audio, Web MIDI, File System Access).

## Technische Notizen

- **Audio-Thread:**
  - Der cpal-Callback ruft `Mixer::process`. Er macht keine Allokation und hält keinen Lock.
  - Steuer-Nachrichten kommen über eine lock-freie SPSC-Queue (`rtrb`).
  - Samples werden im Control-Thread dekodiert und als `Arc<[f32]>` übergeben.
- **Crate:** Neues `crates/amigo-trommel-native-audio` (cpal-Stream, Queue, Geräte-Handling) wird von `src-tauri` und optional vom `amigo-trommel-player` genutzt. Das hält den Tauri-Code dünn und wird mit einem Null-Device-Backend getestet.
- **IPC-Format:** Dieselben JSON-Nachrichten wie das `AudioWorklet`-Protokoll (`WorkletCore`). Dadurch teilen Web und Desktop eine Protokoll-Definition.

### Neue Abhängigkeiten (Vorschlag)

| Crate | Zweck | Lizenz |
|---|---|---|
| `cpal` | Audio-Ausgabe | Apache-2.0 |
| `rtrb` | lock-freie SPSC-Queue | MIT/Apache-2.0 |
| `midir` | natives MIDI | MIT |
| `tauri-plugin-single-instance` | Single-Instance | MIT/Apache-2.0 |
| `tauri-plugin-updater` | Updater | MIT/Apache-2.0 |
| `tauri-plugin-window-state` | Fensterzustand | MIT/Apache-2.0 |

## Entscheidungen (2026-12-06, bestätigt vom Owner)

- **F1:** Natives Audio über cpal im Tauri-Prozess.
- **F2:** Updater und Release laufen wie bei Pincel über GitHub Releases und release-please, mit signiertem Updater.
  - Signiert wird mit dem organisationsweiten Updater-Schlüssel von amigo-labs (Org-Secret `TAURI_SIGNING_PRIVATE_KEY`, wie bei Pincel).
- **F3 (2026-12-06):** Projekte bekommen die Marker-Datei `project.trommel`.

## Marker-Datei `project.trommel`

Die Datei liegt im Projektwurzelordner neben `trommel.config.ts` und enthält JSON:

```json
{ "format": "amigo-trommel-project", "formatVersion": 1 }
```

- **Nur Kennzeichnung:**
  - Name, Version und Build-Optionen bleiben in `trommel.config.ts`; TS ist Source-of-Truth.
  - Unbekannte Felder werden ignoriert.
  - Ein höheres `formatVersion` als das bekannte wird mit einer Warnung trotzdem geöffnet.
- **Rückwärtskompatibel:** Ordner ohne Marker, aber mit `trommel.config.ts`, `voices/` oder `patterns/` bleiben gültige Projekte.
- **Anlegen:**
  - `amigo-trommel-build init [ordner]` legt den Marker an, ohne andere Dateien anzufassen.
  - Die Desktop-App bietet „Marker anlegen“ an, wenn ein Projekt ohne Marker geöffnet ist. Sie legt ihn nie ungefragt an.

### Akzeptanzkriterien Marker

- AC-14: Ein Doppelklick auf `project.trommel` öffnet die App mit diesem Projekt, bzw. das laufende Fenster öffnet es. Das gilt unter Windows/Linux per Argument und unter macOS per Open-Event.
- AC-15: `amigo-trommel <pfad>/project.trommel` und `amigo-trommel <ordner>` öffnen dasselbe Projekt.
- AC-16: Eine Marker-Datei mit ungültigem JSON oder falschem `format` wird mit klarer Fehlermeldung abgelehnt, nicht stillschweigend geöffnet.
- AC-17: `amigo-trommel-build init` legt den Marker an. Ein vorhandener Marker bleibt unverändert, und der Befehl endet ohne Fehler.
- AC-18: `amigo-trommel-build validate` warnt, wenn der Marker fehlt.
- AC-19: Das Demo-Projekt hat einen Marker.

## Implementierungsstand (2026-12-06)

### Teile

| Teil | Wo |
|---|---|
| Natives Audio | `crates/amigo-trommel-native-audio` (cpal, rtrb-Queue, Geräte-Manager), `src-tauri/src/audio.rs`, `IpcAudioEngine` in `@amigo/trommel` |
| Natives MIDI | `src-tauri/src/midi.rs` (midir-Thread mit geplantem Senden), `apps/amigo-trommel/src/lib/midi/native-midi.ts` |
| Shell | `menu.rs`, `recent.rs`, Single-Instance, Window-State und CLI-Argument in `lib.rs` |
| Updater | `updater.rs`; Release-Workflows `release.yml` und `release-please.yml`, beschrieben in `docs/RELEASING.md` |

### Akzeptanzkriterien

| AC | Stand |
|---|---|
| AC-01 | ✅ in der echten App geprüft (Xvfb): Die Desktop-App nutzt `IpcAudioEngine`, kein `AudioContext`. Hörbare Ausgabe auf echter Hardware ist **nicht geprüft**, der Container hat keine Soundkarte. |
| AC-02 | ✅ Test: Ein Trigger klingt im nächsten Block. Die IPC-Latenz von Tauri ist nicht gemessen. |
| AC-03 | ✅ Test: Live-Rendering mit wechselnden Callback-Größen ist bitidentisch zu `render_deterministic`. |
| AC-04 | ✅ Parameter gehen über dieselbe Queue und wirken im nächsten Block. |
| AC-05 | ✅ in der App geprüft: „Kein Audiogerät“. Rendern und Analyse laufen weiter. |
| AC-06 | Implementiert: Wechsel des Default-Geräts oder Stream-Fehler → neuer Stream. Bei anderer Abtastrate wird die Engine neu erzeugt, und `IpcAudioEngine` lädt alles erneut (Generation). Nicht auf Hardware geprüft. |
| AC-07 | Implementiert über `MidiAccessLike`-Adapter. Ohne MIDI-Gerät im Container nicht end-to-end geprüft. |
| AC-08 | Implementiert (`tauri-plugin-single-instance`). Nicht manuell geprüft. |
| AC-09 | ✅ Menü sichtbar (Datei/Bearbeiten/Ansicht/Hilfe). Die Einträge lösen dieselben Aktionen aus wie die Toolbar. |
| AC-10 | ✅ `recent.json` im App-Config-Verzeichnis. Die Liste steht auf dem Startbildschirm und im Menü; fehlende Ordner sind ausgegraut. |
| AC-11 | Implementiert: tägliche Prüfung in Release-Builds, abschaltbar im Hilfe-Menü, nur signierte Updates. Noch kein Release, daher nicht end-to-end geprüft. |
| AC-12 | `release.yml` ist geschrieben, aber noch nicht gelaufen (startet beim ersten Release-Tag). |
| AC-13 | ✅ Die E2E-Tests der PWA (Chromium) bleiben grün. |
| AC-14 | Unter Windows/Linux per Argument und Single-Instance, unter macOS per `RunEvent::Opened`; Dateizuordnung über `bundle.fileAssociations`. Der Start mit `…/project.trommel` als Argument ist in der App geprüft. Der Doppelklick selbst braucht ein installiertes Bundle und ist nicht geprüft. |
| AC-15 | ✅ in der App geprüft. |
| AC-16 | ✅ in der App geprüft: Die Statusleiste zeigt `project.trommel: not an amigo-trommel project …`, das Projekt bleibt zu. |
| AC-17 | ✅ Test und manuell geprüft. |
| AC-18 | ✅ manuell geprüft. |
| AC-19 | ✅ |
| Marker anlegen | ✅ in der App geprüft: Der Button erscheint nur ohne Marker, ein Klick schreibt die Datei, danach verschwindet der Button. |

### Implementierungs-Annahmen

- **Allokation im Audio-Thread:** Der Callback blockiert nie, nimmt keinen Lock und allokiert nicht beim Triggern. Ladebefehle (Sample, Voice, Mixer) dürfen dort allozieren und freigeben. Sie sind selten und kommen nur aus dem Editor.
- **Updater-Schlüssel:**
  - Wie bei Pincel signiert der organisationsweite Updater-Schlüssel von amigo-labs.
  - Org-Secret: `TAURI_SIGNING_PRIVATE_KEY`.
  - Der öffentliche Schlüssel steht in `tauri.conf.json`.
  - Es braucht kein eigenes Repo-Secret.
- **Projekt öffnen:** über Dialog, CLI-Argument, zweiten Start, „Zuletzt geöffnet“ und Doppelklick auf `project.trommel` (F3).
