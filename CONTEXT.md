# Projekt-Kontext & Handoff (`CONTEXT.md`)
> Automatisch gepflegt von openKot (`ok`). Wird in jedem neuen Chat geladen.

## Aktueller Fokus & Ziel
- Multimodale Fähigkeiten (Bild, Audio, Video) für Input und Output umsetzen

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

## Wichtige Architektur- & Design-Entscheidungen
- Projekt-Scope: CONTEXT.md im Git-Repo-Root; globaler Fallback ~/.config/openkot/CONTEXT.md im Home-Verzeichnis
- Append ist Standard – bestehende Einträge und fremde Sektionen werden nie blind überschrieben
- Transporte kommen von @ai-sdk/mcp (StdioMCPTransport über cross-spawn für Windows-cmd.exe/PATH); @modelcontextprotocol/sdk bleibt als kompatible Dependency verfügbar
- Externe MCP-Tools brauchen standardmäßig Bestätigung – autoApprove pro Server oder 'immer erlauben' pro Session heben sie auf
- Steering nutzt experimental_createSteering aus dem AI SDK statt Abort+Neustart – die Zwischenanweisung kommt am Step-Ende an
- Sub-Agent-Toolsets werden pro Rolle gefiltert: research strikt read-only, reviewer ohne Schreiben, mcp/blender mit MCP-Tools
- configureServer nutzt load()+connect(name) statt reload(), damit bestehende MCP-Verbindungen im laufenden Turn nicht gekappt werden
- Generierung über die AI-SDK-APIs generateImage/generateSpeech/experimental_generateVideo; lokale Fallbacks via Automatic1111 und System-TTS
- Medien-Pfade werden schon beim Einfügen erkannt und aus dem Text entfernt – nur existierende Dateien zählen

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
