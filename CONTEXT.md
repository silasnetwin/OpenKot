# Projekt-Kontext & Handoff (`CONTEXT.md`)
> Automatisch gepflegt von openKot (`ok`). Wird in jedem neuen Chat geladen.

## Aktueller Fokus & Ziel
- Vollständigen MCP-Support (stdio/http/sse, Tool-Integration, /mcp-Hub) umsetzen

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

## Wichtige Architektur- & Design-Entscheidungen
- Projekt-Scope: CONTEXT.md im Git-Repo-Root; globaler Fallback ~/.config/openkot/CONTEXT.md im Home-Verzeichnis
- Append ist Standard – bestehende Einträge und fremde Sektionen werden nie blind überschrieben
- Transporte kommen von @ai-sdk/mcp (StdioMCPTransport über cross-spawn für Windows-cmd.exe/PATH); @modelcontextprotocol/sdk bleibt als kompatible Dependency verfügbar
- Externe MCP-Tools brauchen standardmäßig Bestätigung – autoApprove pro Server oder 'immer erlauben' pro Session heben sie auf

## Offene Punkte / Nächste Schritte
- Weitere Ideen: CONTEXT.md als @-Kontext-Pill im Smart-Context-Dropdown anbieten
- Optional: MCP-Ressourcen/Prompts (listResources, getPrompt) im Hub anzeigen

## Relevante Dateien
- src/agent/contextFile.ts, src/agent/contextSync.ts, src/agent/system.ts, src/agent/tools.ts, src/tui/chat.ts, src/tui/contextView.ts, test/features.test.ts
- src/mcp/config.ts, src/mcp/manager.ts, src/mcp/presets.ts, src/tui/mcpView.ts, src/tui/chat.ts, src/agent/engine.ts, test/features.test.ts
