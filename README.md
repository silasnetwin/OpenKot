<p align="center">
  <img src="assets/banner.png" alt="openKumpel – CodeKumpel" width="100%" />
</p>

<p align="center"><sub>openKumpel · ck</sub></p>

```text
                         _  __                          _
   ___  _ __   ___ _ __ | |/ /   _ _ __ ___  _ __   ___| |
  / _ \| '_ \ / _ \ '_ \| ' / | | | '_ ` _ \| '_ \ / _ \ |
 | (_) | |_) |  __/ | | | . \ |_| | | | | | | |_) |  __/ |
  \___/| .__/ \___|_| |_|_|\_\__,_|_| |_| |_| .__/ \___|_|
       |_|                                  |_|
```

<h1 align="center">openKumpel</h1>

<p align="center">
  <em>Der offene Kumpel für deinen Code – <code>ck</code> ist dein interaktiver AI-Agent im Terminal.</em>
</p>

<p align="center">
  <a href="https://www.npmjs.com/"><img alt="Node.js" src="https://img.shields.io/badge/node-%E2%89%A522-339933?logo=nodedotjs&logoColor=white" /></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-F15BB5.svg" /></a>
  <a href="https://ai-sdk.dev"><img alt="AI SDK" src="https://img.shields.io/badge/AI%20SDK-v7-9B5DE5" /></a>
  <a href="#provider"><img alt="Provider" src="https://img.shields.io/badge/provider-ollama%20%7C%20openai%20%7C%20anthropic%20%7C%20google-C75CD0" /></a>
  <img alt="Platform" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-7C4DB8" />
</p>

---

**openKumpel** ist eine eigenständige, interaktive AI-Agent-CLI: `ck` unterhält sich mit dir, liest und schreibt Dateien, durchsucht dein Repo, schaut sich Git-Änderungen an und führt Befehle aus – alles lokal in deinem Terminal, mit deinem Provider (Cloud oder Ollama daheim). Kein Runtime-Zoo, keine versteckten Dienste: ein ReAct-Loop, fünf ehrliche Werkzeuge und eine TUI, die nicht flackert.

> **openKumpel · codeKumpel** – absichtlich klein geschrieben: `o` und `c`. Das Kommando bleibt kurz: **`ck`**.

## Features

- **Interaktive TUI** – `ck` ohne Argumente startet den Chat mit Live-Streaming, Syntax-Highlighting, Markdown-Rendering und Tool-Fortschrittsanzeige (`🔍 Suche nach „AppController“…`).
- **Eigener Agent-Loop** – Multi-Step-ReAct über das Vercel AI SDK (`streamText`), Standard `maxSteps: 15`.
- **Echte lokale Tools** – `readFile`, `writeFile`, `searchCode`, `gitInfo`, `runCommand` – mit Diff-Vorschau und Bestätigung, bevor etwas geschrieben oder ausgeführt wird.
- **Vier Provider, eine Config** – `ollama`, `openai`, `anthropic`, `google`. Umschalten per `ck config`, Env-Variablen oder `/model` mitten im Chat.
- **Projektkontext** – `AGENTS.md` oder `.kumpelrules` werden automatisch in den System-Prompt geladen.
- **Schnell-Modus** – `ck check`, `ck commit`, `ck clean`, `ck was-macht` nutzen dieselbe Engine als Einmal-Befehle.
- **Brand-Identity** – Violett→Pink (`#9B5DE5 → #F15BB5`) aus dem Logo, dazu `ck install-icon` für Windows Terminal.

## Installation

```sh
# aus dem Quellcode
npm install
npm run build
npm link        # macht `ck` global verfügbar
```

Voraussetzungen: **Node.js ≥ 22**, **git** – und ein Modell (siehe [Provider](#provider)).

## Schnellstart

```sh
ck config       # Provider, Modell und API-Key einrichten
ck              # interaktive TUI starten
ck check        # oder direkt: Änderungen prüfen
```

## Befehle

| Befehl | Was passiert |
| --- | --- |
| `ck` | Startet den interaktiven Chat (TUI). Piped stdin wird als eine Agent-Runde ausgeführt. |
| `ck config` | Setup-Assistent: Provider, Modell, API-Key → `~/.config/codekumpel/config.json`. |
| `ck check` | Lässt den Agenten deine Änderungen prüfen (Diff-Review mit Severity-Findings). |
| `ck commit` | Staged Diff analysieren, Conventional-Commit vorschlagen, auf Wunsch committen (`-y` ohne Rückfrage). |
| `ck clean <ziel> "<anweisung>"` | Räumt Dateien/Ordner auf, führt danach Tests aus (`-y` erlaubt Bestätigungen automatisch). |
| `ck was-macht [datei]` | Erklärt eine Datei – ohne Argument per Repo-Auswahl (`git ls-files`). |
| `ck install-icon` | Kopiert `icon.png` + `icon.ico` nach `~/.config/codekumpel` und verknüpft sie optional mit Windows Terminal. |

### Slash-Commands im Chat

| Command | Bedeutung |
| --- | --- |
| `/check` | Diff-Review starten |
| `/commit` | Commit-Message generieren & bestätigen |
| `/model` | Provider/Modell wechseln (wird gespeichert) |
| `/clear` | Chat-Verlauf zurücksetzen |
| `/undo` | Letzten Austausch zurücknehmen – inkl. Dateiänderungen des Turns (nach Rückfrage) |
| `/help` | Hilfe anzeigen |
| `/exit` | Beenden |

## Tools des Agenten

| Tool | Was es tut |
| --- | --- |
| `readFile` | Liest Dateien mit optionalen Zeilenbereichen. Unvollständige Pfade werden automatisch per `git ls-files` gefunden. |
| `writeFile` | Schreibt/editiert Dateien: farbiger Unified-Diff, dann **Ja / Nein / Alle in dieser Session erlauben**. |
| `searchCode` | Text/Regex-Suche: `ripgrep` → `git grep` → Node-Fallback. Ignoriert `.git`, `node_modules`, `.tools`, `bin`, `obj`. |
| `gitInfo` | Lesende Git-Befehle: `status`, `diff`, `diff-staged`, `log -n 10`. |
| `runCommand` | Führt Shell-Befehle aus (Builds, Tests …) – erst nach Erlaubnis, mit farbigem Befehl und Timeout. |

## Provider

Alle Einstellungen liegen in `~/.config/codekumpel/config.json`:

```json
{
  "provider": "openai",
  "model": "gpt-4o-mini",
  "providers": {
    "openai": { "apiKey": "sk-…" },
    "anthropic": { "apiKey": "sk-ant-…" },
    "google": { "apiKey": "…" },
    "ollama": { "baseURL": "http://localhost:11434" }
  }
}
```

Ollama läuft über den OpenAI-kompatiblen Endpoint (`/v1`) – einfach `ollama serve` starten und in `ck config` „ollama“ wählen.

**Env-Variablen überschreiben die Config:**

| Variable | Wirkung |
| --- | --- |
| `CK_PROVIDER` / `CK_MODEL` | aktiver Provider / Modell |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY` | API-Keys |
| `CK_API_KEY`, `CK_BASE_URL` | OpenAI-kompatibler Key / Endpoint |
| `OLLAMA_BASE_URL` oder `OLLAMA_HOST` | Ollama-URL |

## Projektregeln

Lege `AGENTS.md` oder `.kumpelrules` in dein Repo – `ck` lädt sie beim Start automatisch in den System-Prompt (Arbeitsverzeichnis und Repo-Root, bis 20 000 Zeichen).

## Projektstruktur

```
src/
  index.ts            # Commander-Setup; ohne Args → TUI
  agent/
    config.ts         # Provider/Modell/Keys aus File + Env
    context.ts        # AGENTS.md / .kumpelrules laden
    system.ts         # Persönlichkeit + System-Prompt
    engine.ts         # ReAct-Loop (streamText) + AgentSession
    tools.ts          # readFile, writeFile, searchCode, gitInfo, runCommand
    diff.ts           # farbiger Unified-Diff
  commands/           # check, commit, clean, was-macht, config, install-icon
  tui/                # TUI, Streaming-Renderer, Undo-Journal
  lib/                # git-Helfer, Prompts, UI/Brand, Banner (FIGlet)
assets/               # icon.png, icon.ico, banner.png
test/                 # Self-Tests mit Mock-Modell (npm test)
tools/make-assets.mjs # ASCII-Art → Banner/Icon/ICO
```

## Entwicklung

```sh
npm run dev -- check   # tsx, ohne Build
npm run build          # tsc → dist/
npm test               # Agent-Loop + Tools mit Mock-Modell
npm run assets         # Banner, Icon und ICO neu generieren
```

## Lizenz

[MIT](LICENSE) – mach was draus, aber behalt den Copyright-Hinweis. 🤝
