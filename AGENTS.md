# AGENTS.md – Regeln für openKot (ok)

## Versionierung (Pflicht bei jeder Änderung)

- Vor jedem Build und Push die `version` in `package.json` erhöhen – bei jeder Code-Änderung, jedem neuen Feature und jedem Bugfix.
- SemVer: **Patch** (`0.2.0 → 0.2.1`) für Fixes und kleine Anpassungen, **Minor** (`0.2.x → 0.3.0`) für neue Features, **Major** nur für Breaking Changes.
- Die Version nie im Code hart kodieren: Die TUI liest sie über `openKotVersion()` aus `package.json`.
- Reihenfolge: Version bumpen → `npm run build` → `npm test` → `npm link` → committen und auf `main` pushen.
- Bump ohne Git-Tag/Commit-Automatik: `npm version <x.y.z> --no-git-tag-version`.

## Handoff-Kontext (CONTEXT.md)

- `CONTEXT.md` im Repo-Root (Fallback `~/.openkot/CONTEXT.md`) hält den Arbeitsstand für den nächsten Chat fest.
- Nach abgeschlossenen Code-Änderungen, Feature-Implementierungen oder Architektur-Entscheidungen das Tool `updateContext` aufrufen – auch bei „speicher den Stand“, „update context“ oder „für den nächsten Chat merken“ sofort.
- Bestehende Einträge nicht blind löschen: `mode: "append"` ist Standard, `"replace"` nur wenn ausdrücklich gewollt.

## Code

- TypeScript (ESM, `"type": "module"`), keine CommonJS-`require` in neuem Code außer für JSON/Paket-Metadaten.
- Die TUI schreibt ihre Frames über `Screen` (ein `process.stdout.write` pro Frame, 60-FPS-Debounce) – keine direkten ANSI-Ausgaben während des Vollbilds.
- Terminal-Cleanup läuft über `installTerminalGuards()` / `restoreTerminal()` in `src/tui/term.ts`.
- Tests decken TUI-Geometrie, Parser und Tools ab: `npm test` muss vor jedem Commit grün sein.
- Kindprozesse nur über `src/lib/proc.ts` (bzw. den globalen Hook in `procHook.ts`) starten – nie `node:child_process` oder `cross-spawn` direkt importieren.

## Vor jedem Commit (Pflicht)

- `npm run build`, `npm test` UND `npm run audit:self` (inklusive `test:e2e`) müssen grün durchlaufen.
- Meldet `audit:self` Auffälligkeiten (Emojis, direkte Kindprozesse, Timer ohne Cleanup, englische Fachbegriffe, E2E-Fehler), müssen diese vor dem Commit selbstständig behoben werden.
