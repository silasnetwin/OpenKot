# Projekt-Kontext & Handoff (`CONTEXT.md`)
> Automatisch gepflegt von openKot (`ok`). Wird in jedem neuen Chat geladen.

## Aktueller Fokus & Ziel
- Multi-Projekt-Tabs, Settings-Modal (Ctrl+P) und vier umschaltbare Farb-Themes (v0.20.0)

## Erledigte Schritte & Änderungen
- CONTEXT.md-Layer (contextFile.ts) mit Template, Pfad-Auflösung und sicherem Sektions-Merge angelegt
- System-Prompt injiziert Layer 4 (<handoff-context>) vor jedem Request
- updateContext-Tool für den Agenten registriert (append/replace/voller Inhalt)
- Auto-Sync vor /new, /clear, /compact und Tab-Schließen über contextSync.ts
- /context-Modal mit [E] Editor, [U] Chat-Sync und [R] Reset plus Palette-Eintrag
- MCPManager mit parallelem, non-blockendem Verbinden, Auto-Reconnect und Prozess-Cleanup gebaut
- mcp.json-Schema (global + projektlokal), JSONC-Parsing, Env-Expansion und Standard-Datei ergänzt
- MCP-Tools präfixiert als mcp_<server>_<tool> ins AI-SDK-Toolset gemerged, inkl. Bestätigung und autoApprove
- MCP-Hub-Modal mit Presets (Blender, Filesystem, Fetch, Playwright, GitHub, Custom) und /mcp list|reload|add|reconnect
- System-Prompt-Übersicht verbundener Server, DIENSTE-Zeile MCP (x/y · n Tools) und echte stdio-End-to-End-Prüfung
- spawnSubAgent-Tool mit Rollen (research/coder/reviewer/blender/mcp/general), isoliertem Verlauf und Step-Limit gebaut
- Parallele Sub-Agents mit gemeinsamer Bestätigungs-Queue, Abbruch-Kopplung an den Tab und Live-Anzeige in Chat + Sidebar
- Prompt-Queue pro Tab: Enter während des Streams reiht ein, Alt+Enter//steer injiziert nativ am Step-Ende
- Queue-Leiste über der Eingabe mit Alt+↑/↓, Alt+X, Alt+E sowie /queue-Modal (clear/pause/resume) und Auto-Abarbeitung
- Esc bricht den Lauf ab und behält die Queue; /subagent startet Worker manuell
- /mcp, /context, /queue & Co. laufen während eines Turns sofort statt in die Queue – Steer injiziert nie Slash-Befehle
- configureMcpServer-Tool (name/command/args/env/autoApprove) trägt Server ein, verbindet sofort und liefert die neuen Tools
- callMcpTool-Tool für frisch verbundene MCP-Tools im selben Turn; System-Prompt erklärt MCP-Subsystem und Config-Pfade
- MCP-Hub: [B] Blender-1-Klick mit uvx-PATH/Windows-Fallback und klarer Fehlermeldung
- Zero-Emoji-Policy im System-Prompt und in der Default-SOUL verankert
- Medien-Anhänge per Drag & Drop, Paste, @datei, /attach und Clipboard (Alt+V) inkl. entfernbarer Pills
- Routing: native image/file-Parts für fähige Modelle, sonst Media-Provider oder ffmpeg-Keyframes + Audiospur
- generateImage/generateAudio/generateVideo als Agent-Tools und /image, /audio, /video mit Vorschau-Karten
- /media-Modal mit Bibliothek, Öffnen/Abspielen und Provider-Einstellungen; Sidebar-Zeile Media
- Binärdaten bleiben auf der Platte: stripBinaryContent beim Persistieren und nach jedem Turn
- TUI-Performance: FIGlet-Banner gecacht, Datei-Cache (mtime-validiert) für SOUL/AGENTS/MEMORY/CONTEXT/config/mcp.json
- Sidebar-Telemetrie entkoppelt: Git-Änderungen asynchron, Ollama-Check alle 10 s im Hintergrund, Binary-Checks gecacht
- Screen: Render-Cache pro Log-Eintrag und adaptives Frame-Budget (max. ~30 FPS beim Streamen, 60 FPS beim Tippen)
- Repo-Erkennung in Render-Pfaden ohne git-Spawn (repoRootFast, pro cwd gecacht)
- OpenCode Zero-Setup: lokale Credentials (auth.json, opencode.json, OPENCODE_API_KEY) werden automatisch erkannt und importiert
- OpenCode 1-Key-Flow: Key speichern, Modell-Katalog über Console-/Zen-API laden, kuratierte Free-Liste als Fallback
- OpenCode-Header pro Request (User-Agent openkot/<version>, x-opencode-session) über eigenen Fetch-Layer
- Transparenter Fallback-Router für OpenCode-Free-Modelle: 429/unavailable wechselt automatisch aufs nächste Free-Modell
- MCP: Windows-Command-Resolution (npx.cmd/uvx.exe), stderr-Ringpuffer im /mcp-Hub, MCPManager.init() beim TUI-Start
- Blender-MCP End-to-End unter Windows verifiziert (uvx blender-mcp, 8 Tools)
- generateImage/generateAudio/generateVideo fangen Fehler ab und zeigen klare Hinweise statt Absturz
- Auto-Updater: Hintergrund-Check des Repo-Manifests, Hinweis auf dem Startscreen und /update
- /update führt dieselben Schritte wie der Installer aus (git pull, npm install, build, link) – mit Bestätigung, Fortschritt und Fehler-Tail
- Update-Check mit 30-Minuten-Cache (~/.config/openkot/update-check.json) und stiller Offline-Behandlung
- Nativer Ollama-Provider (/api/chat) mit steuerbarem num_ctx, think und keep_alive statt OpenAI-kompatiblem Endpoint
- Sub-Agents: isolierter Minimal-Prompt, strikte Rollen-Tool-Whitelist (blender/mcp nur MCP), num_ctx 8192 und think aus
- /think und /nothink als Toggle (persistiert), Think-Zeile in der Sidebar unter SPEED, Anti-Overthinking-Direktive bei Think AUS
- Prompt-Budget: CONTEXT.md max. 2500 Zeichen, MEMORY.md max. 2000 Zeichen im System-Prompt
- Haupt-Chat nutzt Ollama-Kontextfenster 32768 (per ollamaNumCtx konfigurierbar)
- Messung qwen3.5:9b: 8k-Kontext ~35 tok/s vs. 64k ~19 tok/s (kurzer Prompt; bei langen Prompts größerer Abstand)
- TUI-Console-Guard: console.warn/error und stderr landen während der Alt-Screen-Sitzung in ~/.config/openkot/debug.log statt im Grid
- MCP-Tool-Schemas werden beim Laden bereinigt (propertyNames, $schema, additionalProperties:false) – keine SDK-Warnung, weniger Schema-Tokens
- Sidebar-Layout in Blöcken: DIENSTE ist immer reserviert und bleibt sichtbar, SUB-AGENTS/ÄNDERUNGEN teilen nur den Rest; kompakte Speed-Zeilen bei knapper Höhe
- Sub-Agent-Crash behoben: opencodeRouter ruft doGenerate/doStream jetzt als Methode auf (this gebunden) – vorher „Cannot read properties of undefined (reading 'getArgs')“
- Step-Fortschritt: engine emittiert step-start, SessionStats zählt Steps + laufendes Tool, Sidebar zeigt ▸ FORTSCHRITT mit Balken und n/15
- Kontext-Diät pro Step: prepareStep + pruneMessages entfernt altes Reasoning und alte Tool-Ausgaben, kappt riesige alte Tool-Results und komprimiert bei Bedarf ganze Turns; pruneHistory räumt nach jedem Turn auf
- Smart-Context-Budgets reduziert (12k pro Datei, 32k gesamt) und System-Prompt angewiesen, nur nötige Dateien/Abschnitte zu laden
- autoApprove (Default an) überspringt die Ja/Nein-Bestätigung für writeFile/deleteFile in der TUI; CLI-Kommandos fragen weiter
- Tonfall-Modi: tone "pro" (Default, sachlich) oder "wurst" (locker mit Humor), live per /tone; DEFAULT_SOUL professionalisiert
- Command-Palette flach statt Kästchen mit Verlauf: Filterkopf, ruhige Zeilen, Amber-Marker statt Hintergrund-Highlight
- GitHub-Repo umbenannt: silasnetwin/openKumpel → silasnetwin/OpenKot (Remote, install.ps1/install.sh, README, Updater-URLs nachgezogen)
- Theme-System src/ui/themes.ts mit vier Presets (amber, cobalt, monochrome, emerald); applyTheme schreibt live in brand + Brand-Gradient
- Settings-Modal (Ctrl+P, /settings, /theme): Sektionen Theme, Tonfall, Kontext, Rechte, Memory; Werte werden sofort angewendet und gespeichert
- Tonfall jetzt dreistufig: pro (Default), balanced, wurst (Hardcore-Wurst-Koter) – per /tone oder Settings
- Neue Config-Felder: theme, autoCompress, compressThreshold, memoryScope; remember-Tool nutzt den Memory-Scope als Default
- Neuer-Tab-Prompt: Pfad-Vorschau, Validierung, Vorschlagsliste offener Projekte und rekursives Anlegen fehlender Ordner
- Sessions speichern ihren cwd; Laden einer Session aus anderem Projekt öffnet einen neuen Tab im richtigen Ordner
- Ctrl+P = Einstellungen, Ctrl+K = Command-Palette; Footer, Empty-Hints und README entsprechend aktualisiert
- Hairlines und Auswahl-Hintergründe laufen über brand.hairline/brand.selection (theme-dynamisch statt hartcodiert)

## Wichtige Architektur- & Design-Entscheidungen
- Themes mutieren das bestehende brand-Objekt (statt jeden Aufrufer umzubauen) und setzen den Gradient über setBrandGradient neu; Banner cached pro Theme
- Das Settings-Modal ist ein eigenes Overlay mit reiner Render-/Key-Handler-Logik (settingsView.ts) und einem apply-Callback in chat.ts – testbar ohne TUI
- Projekt-Scope: CONTEXT.md im Git-Repo-Root; globaler Fallback ~/.config/openkot/CONTEXT.md im Home-Verzeichnis
- Append ist Standard – bestehende Einträge und fremde Sektionen werden nie blind überschrieben
- Transporte kommen von @ai-sdk/mcp (StdioMCPTransport über cross-spawn für Windows-cmd.exe/PATH); @modelcontextprotocol/sdk bleibt als kompatible Dependency verfügbar
- Externe MCP-Tools brauchen standardmäßig Bestätigung – autoApprove pro Server oder 'immer erlauben' pro Session heben sie auf
- Steering nutzt experimental_createSteering aus dem AI SDK statt Abort+Neustart – die Zwischenanweisung kommt am Step-Ende an
- Sub-Agent-Toolsets werden pro Rolle gefiltert: research strikt read-only, reviewer ohne Schreiben, mcp/blender mit MCP-Tools
- configureServer nutzt load()+connect(name) statt reload(), damit bestehende MCP-Verbindungen im laufenden Turn nicht gekappt werden
- Generierung über die AI-SDK-APIs generateImage/generateSpeech/experimental_generateVideo; lokale Fallbacks via Automatic1111 und System-TTS
- Medien-Pfade werden schon beim Einfügen erkannt und aus dem Text entfernt – nur existierende Dateien zählen
- Datei-Cache invalidiert über mtime+Größe und nach eigenen Writes – externe Edits bleiben trotzdem sichtbar
- Render-Pfade nutzen repoRootFast (FS-Walk, gecacht) statt git-Spawns; Git-Status läuft asynchron über execFile
- OpenCode-Fallback ist eine AI-SDK-Middleware um das Free-Modell – transparent, ohne UI-Eingriff
- OpenCode-Credentials werden nur importiert und Free-Modelle nur bei frischer Installation oder aktiver OpenCode-Nutzung aktiviert – bewusste Provider-Wahl bleibt unangetastet
- Updater bevorzugt ~/.openkot/app (Installer) und fällt auf den laufenden Git-Checkout zurück; Versions-Check ist ein einzelner HTTP-GET, nie blockierend
- Ollama läuft über einen eigenen LanguageModelV4-Provider auf /api/chat; ein alter Server ohne think-Feld wird bei 400 automatisch ohne think retryt (Cache)
- Sub-Agent-Tools werden per Whitelist gebaut statt nachträglich gelöscht; spawnSubAgent ist in keiner Rolle enthalten
- Thinking ist global standardmäßig AUS; Sub-Agents denken unabhängig davon immer kurz (think false, num_ctx 8192)
- Console-Guard greift nur bei aktivem Alt-Screen – Prompts, Editor und Crash-Handler behalten echtes stderr
- MCP-Schemas werden beim Tool-Laden rekursiv bereinigt; Validierung bleibt beim MCP-Server, nicht im SDK

## Offene Punkte / Nächste Schritte
- Weitere Ideen: CONTEXT.md als @-Kontext-Pill im Smart-Context-Dropdown anbieten
- Optional: MCP-Ressourcen/Prompts (listResources, getPrompt) im Hub anzeigen
- Optional: Sub-Agent-Ergebnisse aufklappbar im Chat anzeigen (Tool-Detail-Cards)
- Optional: MCP-Tool-Annotationen (readOnlyHint) im Hub anzeigen
- Optional: echte Wellenform aus Audiodaten und ComfyUI-Workflow-Support

## Relevante Dateien
- src/agent/contextFile.ts, src/agent/contextSync.ts, src/agent/system.ts, src/agent/tools.ts, src/tui/chat.ts, src/tui/contextView.ts, test/features.test.ts
- src/mcp/config.ts, src/mcp/manager.ts, src/mcp/presets.ts, src/tui/mcpView.ts, src/tui/chat.ts, src/agent/engine.ts, test/features.test.ts
- src/agent/subAgent.ts, src/agent/tools.ts, src/agent/engine.ts, src/tui/queueBar.ts, src/tui/queueView.ts, src/tui/chat.ts, src/tui/screen.ts, src/tui/sidebar.ts, src/tui/term.ts, test/agent.test.ts, test/features.test.ts
- src/mcp/config.ts, src/mcp/manager.ts, src/agent/tools.ts, src/agent/system.ts, src/agent/context.ts, src/tui/chat.ts, src/tui/mcpView.ts, src/tui/slash.ts
- src/media/types.ts, detect.ts, clipboard.ts, preview.ts, ffmpeg.ts, capabilities.ts, analyze.ts, generate.ts, src/tui/mediaView.ts, src/tui/chat.ts, src/tui/screen.ts
- src/lib/fileCache.ts, src/lib/banner.ts, src/lib/git.ts, src/tui/screen.ts, src/tui/services.ts, src/tui/chat.ts, test/features.test.ts
- src/tui/opencodeImport.ts, src/agent/opencodeRouter.ts, src/agent/config.ts, src/tui/connectModal.ts, src/tui/chat.ts, test/features.test.ts
- src/mcp/config.ts, src/mcp/manager.ts, src/tui/mcpView.ts, src/tui/chat.ts, test/features.test.ts
- src/lib/updater.ts, src/tui/screen.ts, src/tui/chat.ts, src/tui/palette.ts, src/tui/completion.ts, test/features.test.ts
- src/agent/ollamaProvider.ts, src/agent/config.ts, src/agent/subAgent.ts, src/agent/system.ts, src/tui/chat.ts, src/tui/sidebar.ts, src/tui/stats.ts, src/tui/slash.ts, test/features.test.ts
- src/tui/consoleGuard.ts, src/tui/term.ts, src/mcp/schema.ts, src/mcp/manager.ts, src/tui/sidebar.ts, test/features.test.ts
