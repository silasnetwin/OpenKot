# Projekt-Kontext & Handoff (`CONTEXT.md`)
> Automatisch gepflegt von openKot (`ok`). Wird in jedem neuen Chat geladen.

## Aktueller Fokus & Ziel
- Session- & Projekt-Handoff über CONTEXT.md implementieren und dokumentieren

## Erledigte Schritte & Änderungen
- CONTEXT.md-Layer (contextFile.ts) mit Template, Pfad-Auflösung und sicherem Sektions-Merge angelegt
- System-Prompt injiziert Layer 4 (<handoff-context>) vor jedem Request
- updateContext-Tool für den Agenten registriert (append/replace/voller Inhalt)
- Auto-Sync vor /new, /clear, /compact und Tab-Schließen über contextSync.ts
- /context-Modal mit [E] Editor, [U] Chat-Sync und [R] Reset plus Palette-Eintrag

## Wichtige Architektur- & Design-Entscheidungen
- Projekt-Scope: CONTEXT.md im Git-Repo-Root; globaler Fallback ~/.config/openkot/CONTEXT.md im Home-Verzeichnis
- Append ist Standard – bestehende Einträge und fremde Sektionen werden nie blind überschrieben

## Offene Punkte / Nächste Schritte
- Weitere Ideen: CONTEXT.md als @-Kontext-Pill im Smart-Context-Dropdown anbieten

## Relevante Dateien
- src/agent/contextFile.ts, src/agent/contextSync.ts, src/agent/system.ts, src/agent/tools.ts, src/tui/chat.ts, src/tui/contextView.ts, test/features.test.ts
