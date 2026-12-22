<p align="center">
  <img src="assets/banner.png" alt="openKot – ok im Terminal" width="100%" />
</p>

<p align="center"><sub>openKot · ok</sub></p>

<h1 align="center">openKot</h1>

<p align="center">
  <em>Der offene Agent für deinen Code – <code>ok</code> ist dein interaktiver AI-Agent im Terminal.</em>
</p>

<p align="center">
  <a href="https://www.npmjs.com/"><img alt="Node.js" src="https://img.shields.io/badge/node-%E2%89%A522-339933?logo=nodedotjs&logoColor=white" /></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-F4A261.svg" /></a>
  <a href="https://ai-sdk.dev"><img alt="AI SDK" src="https://img.shields.io/badge/AI%20SDK-v7-D4A373" /></a>
  <a href="#provider"><img alt="Provider" src="https://img.shields.io/badge/provider-ollama%20%7C%20opencode%20%7C%20openai%20%7C%20anthropic%20%7C%20google-8B5A2B" /></a>
  <img alt="Platform" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-6B4620" />
</p>

---

**openKot** ist eine eigenständige, interaktive AI-Agent-CLI: `ok` unterhält sich mit dir, liest und schreibt Dateien, durchsucht dein Repo, schaut sich Git-Änderungen an und führt Befehle aus – alles lokal in deinem Terminal, mit deinem Provider (Cloud oder Ollama daheim). Kein Runtime-Zoo, keine versteckten Dienste: ein ReAct-Loop, fünf ehrliche Werkzeuge und eine TUI, die nicht flackert.

> **openKot** – absichtlich klein geschrieben: das `o`. Das Kommando ist kurz: **`ok`**.

## Warum openKot?

- **Ein Befehl, kein Baukasten** – `ok` startet die TUI; `ok check`, `ok commit` oder `ok clean` nutzen dieselbe Engine als Einmal-Befehl. Kein Runtime-Zoo, keine versteckten Dienste.
- **Lokal kostenlos, Cloud wenn du willst** – läuft mit Ollama auf deinem Rechner oder mit acht Cloud-Anbietern; Free-Tier-Modelle oft ganz ohne Key.
- **Für echte Codebasen gebaut** – eigener Projekt-Index, gezieltes Datei-Lesen in Chunks, rollierende Kontext-Diät und automatische Komprimierung halten lange Sessions schnell und günstig.
- **Lokale Modelle werden automatisch optimiert** – Kontextfenster nach VRAM und Modellgröße, präzises Coding-Sampling, entschlackte Tool-Schemas und JSON-Tool-Repair machen auch kleine Modelle zu brauchbaren Codern.
- **Nachvollziehbar und sicher** – Plan Mode ohne Schreibzugriff, drei Zugriffsstufen, Checkpoints für `/undo` und `/rewind`, und alle Subprozesse laufen ohne aufblitzende Konsolenfenster.

## Schnellstart

```sh
npm install -g openkot   # oder: git clone … && npm install && npm run build && npm link
ok                        # TUI starten
```

Beim ersten Start führt dich die Willkommens-Karte in wenigen Sekunden durch drei Wege:

- **Lokal starten** – Ollama auf diesem PC nutzen, inklusive Ein-Klick-Download eines empfohlenen Coding-Modells.
- **Cloud verbinden** – Groq, OpenRouter, OpenCode, OpenAI, Anthropic oder Google mit einem Key.
- **Später entscheiden** – alles bleibt über `/setup` nachholbar.

Die wichtigsten Tasten:

| Taste | Wirkung |
|---|---|
| `Enter` / `Ctrl+J` | absenden / neue Zeile |
| `@datei` | Datei oder Ordner in den Prompt hängen |
| `/` | Befehlsmenü mit Erklärung (↑↓, Tab/Enter) |
| `Ctrl+P` | Einstellungen |
| `Ctrl+T` / `Ctrl+W` | neuer Tab / Tab schließen |
| `Alt+M` oder `Tab` (leer) | Build/Plan Mode umschalten |
| `PageUp`/`PageDown`, Mausrad | im Chat scrollen |
| `Esc` / `Ctrl+C` | abbrechen / beenden |

Die wichtigsten Befehle: `/plan`, `/build`, `/dual`, `/models`, `/connect`, `/undo`, `/sessions` (alias `/resume`), `/commit`, `/ollama`, `/diff`, `/help`, `/exit`.

## Features

- **Pro-Workspace-TUI** – `ok` ohne Argumente startet mit einem zentrierten Startscreen im OpenCode-Stil: kompaktes openKot-Logo im Gold-Verlauf, Eingabe-Card (max. 76 Spalten) und Schnellstart-Hints. Sobald die erste Nachricht fällt, wechselt die Ansicht nahtlos in den Chat mit Top-Bar, User-Karten über die volle Panelbreite und unten fixierter Eingabe-Card. Flackerfrei per ANSI-Zeilendiff, mit Resize-Handling.
- **Multi-Tab-Workspaces** – mehrere Chats parallel offen, jeder Tab mit eigenem cwd, Verlauf, Git-Branch und eigenen Token-/Speed-Stats. Tabs per Maus (durchgehende dunkle Tab-Leiste `#111114`, aktiver Tab `#1C1C22` mit Gold-Linien oben/unten), `Ctrl+T` (neu, inkl. Projektordner-Wahl), `Ctrl+W` (zu) und `Alt+1…9` / `Ctrl+Tab` (wechseln).
- **Pro-Input** – mehrzeiliges Eingabefeld mit Wortumbruch (lange Zeilen brechen an Wortgrenzen, nur überlange Einzelwörter hart) und Bracketed Paste (`Ctrl+V`), wortweiser Navigation (`Ctrl+←/→`, `Ctrl+Backspace/Delete`), Auswahl (`Ctrl+A`, `Shift+Pfeile/Pos1/Ende`, `Ctrl+Shift+←/→`) mit kontrastreicher Theme-Hervorhebung, Zeile leeren (`Ctrl+U`), Undo/Redo (`Ctrl+Z/Y`). `↑/↓` wandern zuerst Zeile für Zeile durch echte und visuell umgebrochene Zeilen – erst am oberen/unteren Rand übernimmt die Prompt-History. Dazu der bestehende Ghost-Text (`Tab`).
- **Live-Telemetrie** – Stoppuhr, tok/s live + Sparkline, TTFT, ETA, Kontext-Balken (`▰▱`) mit Farbampel, Session-Kosten in Euro (`0,00 €` bei Free-Modellen) und Dienst-Status (Ollama, Git, Ripgrep, MCP) – ab 100 Spalten, per `/sidebar` umschaltbar.
- **Smart Context** – sobald du `@` tippst, erscheint direkt über der Eingabe ein gefiltertes Datei-Dropdown (max. 6 Treffer mit Pfad, Größe und Token-Schätzung): `↑/↓` wählt, `Tab` vervollständigt den Pfad und hängt die Datei als Kontext an. Das Popup kommt aus dem nativen Projekt-Index (reiner Node.js-`fs`-Scan, ignoriert node_modules/.git/dist) und schlägt Dateien und Ordner vor. `@datei` oder `@src/` im Input wird beim Senden automatisch expandiert; projektbezogene Fragen bekommen git status, Diffs und Regeln automatisch dazu. Ab 80 % Kontext-Auslastung werden alte Turns komprimiert.
- **/btw – parallele Nebenfrage** – `/btw <frage>` geht auch mitten in einem laufenden Turn: ein eigener, leichter Read-only-Request mit Repo-Kontext antwortet in einer abgesetzten BTW-Notizkarte (`[Schließen]` oder automatisch weg beim nächsten Turn), ohne die Haupt-Session zu stoppen oder zu verändern.
- **Sub-Agents** – der Haupt-Agent delegiert über `spawnSubAgent` (eine Aufgabe) oder `spawnSubagents` (1–4 Teilaufgaben in einem Aufruf) an isolierte Worker (`research`, `coder`, `reviewer`, `blender`, `mcp`, `general`): eigener Verlauf, eigenes Step-Limit und eigenes Kontextfenster, nur das kompakte strukturierte Endergebnis (gekappt) plus geänderte Dateien kommen zurück. Mehrere Aufrufe werden gestaffelt: lokal (Ollama) bis zu 3 parallel, bei Cloud-Anbietern wie Groq seriell über ein gemeinsames Gate, damit 429-Rate-Limits nicht alle Worker gleichzeitig treffen – jeder Worker nutzt dieselbe gefilterte Modell-Fallback-Kette wie der Haupt-Agent. Schreibzugriffe gehen durch dieselbe Bestätigungs-Queue wie im Haupt-Chat, und ein Abbruch des Tabs reißt alle Worker mit. Live-Status im Chat (`▸ Subagent 1/2: Aufgabe … · Tool`) und in der Sidebar (`SUB-AGENTS (2 aktiv)` mit Spinner); `/subagent <rolle> <aufgabe>` startet auch manuell.
- **Prompt-Queue** – während der Agent streamt, bleibt die Eingabe offen: `Enter` reiht die Nachricht in die Tab-eigene Warteschlange, `Alt+Enter` (oder `/steer <text>`) schiebt sie sofort am nächsten Step-Ende als Zwischenanweisung ein. Die Queue-Leiste über der Eingabe zeigt alle Einträge (`Alt+↑/↓` sortieren, `Alt+X` löschen, `Alt+E` zurück in den Editor), `/queue` öffnet die Verwaltung (`clear`, `pause`, `resume`), und nach dem Turn läuft Element 1 automatisch weiter. `Esc` bricht den Lauf ab, die Queue bleibt erhalten.
- **Multi-Session** – Chats liegen pro Projekt isoliert als JSON unter `~/.openkot/projects/<slug>/sessions/`: `/new`, `/sessions` (alias `/resume`), `/rename <titel>`.
- **Command-Palette & Einstellungen** – `Ctrl+K` oder `/commands` öffnet die Palette als blickdichtes Overlay: ohne Filter nur die sechs Hauptpunkte (Neuer Chat/Projektordner, Einstellungen & Themes, Modell wechseln, Provider verbinden, Sessions laden, MCP-Server), alle weiteren Befehle erscheinen beim Tippen. `Ctrl+P`, `/settings` oder `/theme` öffnen das blickdichte Einstellungs-Modal mit vier verständlichen Bereichen: `[1 Modell & KI-Anbieter]` (aktives Modell, lokale Ollama-Modelle per Enter, `[M]` alle Modelle, `[C]` API-Key einrichten, Denktiefe), `[2 Aussehen]` (Bernstein, Blau, Schwarz-Weiß, Grün mit Live-Vorschau), `[3 Schreibstil]` (Sachlich & Direkt, Freundlich, Locker mit Humor) und `[4 Automatik & Gedächtnis]` (Dateien direkt bearbeiten, Chat automatisch kürzen, Gedächtnis-Speicherort, Maus-Bedienung). Reiter per Maus, `←/→`, `Tab` oder Zifferntasten; alles sofort wirksam und in `~/.openkot/config.json` gespeichert.
- **Vier Farb-Themes live** – `amber` (Espresso-Amber-Gold, Standard), `cobalt` (Clean Blue/Slate auf `#0B0E14`), `monochrome` (Minimal Black & White) und `emerald` (Matrix/Terminal Sage auf `#0B0F0D`). Banner, Borders, Badges, Fortschrittsbalken und Highlights folgen dem aktiven Theme ohne Neustart.
- **Multi-Projekt-Tabs** – jeder Tab hat seinen eigenen Arbeitsordner, eigene Session-History und eigenen Git-Kontext (Sessions liegen projektisoliert unter `~/.openkot/projects/<slug>/`). Über `+`/`Ctrl+T`/`/new` lässt sich ein Zielverzeichnis wählen oder per `mkdir -p` direkt neu anlegen (Pfad-Vorschau, Validierung, Vorschlagsliste der offenen Projekte); `Ctrl+R` legt gleich ein `.openkot/-Profil` an, `Ctrl+G` schaltet `git init` um (bei neuen Ordnern standardmäßig an, damit ein Projekt nicht im Git des Eltern-Ordners landet). Sessions merken sich ihren Ordner und öffnen beim Laden wieder im richtigen Projekt. Ist ein Tab-Ordner nur ein Unterordner eines größeren Repos, zeigt `▸ ÄNDERUNGEN` ausschließlich seine eigenen Dateien – nie die des Eltern-Repos; alle Werkzeuge, der Projekt-Index und der System-Prompt arbeiten exakt mit dem Ordner des aktiven Tabs.
- **Multimodal (Input & Output)** – Bilder (`png/jpg/webp/gif`), Audio (`mp3/wav/m4a/ogg/flac`) und Videos (`mp4/mov/webm/mkv/avi`) landen per Drag & Drop, Paste, `@datei`, `/attach` oder Clipboard (`Win+Shift+S` → `Alt+V`) als entfernbare Pills an der Nachricht. Native Modelle (Gemini, GPT-4o, Claude, Ollama-Vision) bekommen echte `image`/`file`-Parts; text-only Modelle nutzen automatisch den Media-Provider oder ffmpeg-Keyframes + Audiospur. Umgekehrt erzeugen `generateImage`, `generateAudio` und `generateVideo` (bzw. `/image`, `/audio`, `/video`) echte Dateien mit ANSI-Vorschau, Wellenform, Thumbnail und `[Öffnen]/[Abspielen]`-Pills. `/media` verwaltet die Bibliothek und die Backend-Einstellungen.
- **MCP-Server (Model Context Protocol)** – Standard-`mcpServers`-Configs (Claude Desktop/Cursor/Blender-MCP) aus `~/.openkot/mcp.json`, `./.openkot/mcp.json` oder `./mcp.json` werden beim Start im Hintergrund verbunden – `stdio` (uvx/npx/node/python), `http` und `sse`. Die Tools landen präfixiert als `mcp_<server>_<tool>` im Agenten, externe Aufrufe fragen vorher nach. Bei vielen verbundenen Tools lädt der Haupt-Chat nur die Server mit, die zur Nachricht passen – `callMcpTool` bleibt immer erreichbar. `/mcp` öffnet den Hub mit Status, Presets (Blender, Filesystem, Fetch, Playwright, GitHub, Custom), Reconnect und Tool-Inspektion. Bricht ein Server mitten im Lauf weg (geschlossener Client, tote Pipe, Timeout), verbindet openKot ihn unsichtbar neu und wiederholt den Tool-Aufruf genau einmal; `configureMcpServer` überschreibt nie eine bestehende Server-Konfiguration, sondern verbindet sie nur neu. Argumente dürfen auch Zahlen oder Booleans sein (sie werden zu Text); Blender MCP startet immer mit `command: "uvx"` und `args: ["blender-mcp"]`.
- **Model-Hub** – `/models` öffnet den In-App-Hub: lokale Ollama-Modelle werden aufgelistet und kuratierte Coding-Modelle per 1-Klick geladen (Live-Fortschritt `▰▱`, MB/GB, Prozent, geglättete MB/s und Restzeit über den Ollama-Pull-Stream) – mit klaren Empfehlungen in Alltagssprache (`qwen2.5-coder:14b` für starkes Coding ab 16 GB, `qwen3:8b` als Allrounder, `qwen2.5-coder:7b` für kleinere Rechner, `deepseek-r1:8b` für knifflige Bugs); der Cloud-Tab zeigt Free- und Frontier-Modelle mit transparenten Kosten-Badges und aktiviert sie nach einem Live-Test sofort – ohne Neustart.
- **Lokale Modelle wie große Cloud-Modelle** – der Local-Model-Optimizer erkennt Familie (Qwen, DeepSeek, Llama, Gemma, Mistral, Codestral, Phi, gpt-oss …) und Parameter-Größe aus dem Modellnamen und den Ollama-Details (`/api/show`), wählt ein sicheres Kontextfenster (32k ab 16 GB VRAM für Modelle bis 14B, 16k ab 8 GB oder bei sehr großen Modellen, sonst 8k) und präzise Coding-Parameter (Temperatur 0,15 · top_p 0,9 · repeat_penalty 1,05; im Plan Mode etwas offener). Tool-Beschreibungen und JSON-Schemas werden für lokale Modelle automatisch entschlackt (weniger Prompt-Tokens, präzisere Tool-Wahl). Ein Universal-Parser erkennt Tool-Aufrufe, die als JSON-/XML-Block im Text stehen, repariert defektes JSON und macht daraus echte Tool-Calls – so können auch Gemma, kleine Llama-/Mistral-/Qwen-Varianten sofort Dateien lesen, bearbeiten und suchen. Schlägt `editFile` wegen nicht exakt passendem `oldText` fehl, bekommt das Modell die ähnlichste Stelle mit Zeilennummern zurück; nach zwei Fehlversuchen auf derselben Datei kommt ein klarer Stopp-Hinweis Richtung `writeFile`, der dritte Versuch wird im selben Turn gar nicht mehr ausgeführt.
- **Ghost-Text-Autocomplete** – nach jedem Turn schlägt die TUI kontextbezogen die nächste Aktion vor (ausgegraut im Input, `Tab` übernimmt); `/`-Commands und `@`-Dateipfade vervollständigen live per Tab.
- **Action-Pills & edle Code-Boxen** – unter jeder Antwort sitzen klickbare Pills `[Kopieren]` (komplette Antwort in die Zwischenablage, kurz `✓ Kopiert`) und `[Neu]` (letzte Antwort neu generieren). Codeblöcke werden als Box mit Header `╭─ ts ──── [Kopieren] ─╮` gerendert; ein Klick (oder `/copy`) kopiert genau diesen Block. Auf Windows schreibt PowerShell den Text UTF-8 über eine offene stdin-Pipe in die Zwischenablage (`Set-Clipboard`, Umlaute und Codeblöcke verlustfrei), danach `clip.exe`; macOS/Linux nutzen `pbcopy`/`wl-copy`/`xclip`, als Fallback dient OSC 52. Die Pill bestätigt nur, wenn das Schreiben wirklich geklappt hat.
- **Nachrichten bearbeiten, löschen & neu generieren** – Rechtsklick (oder Klick) auf eine eigene User-Karte öffnet ein Kontextmenü mit `Kopieren`, `Bearbeiten` (Text zurück in die Eingabe, Chat ab dort abschneiden) und `Löschen`. Zusätzlich gibt es die Nachrichten-Auswahl (`Ctrl+E`, `/rewind`, `Esc Esc`): navigierbare Historie mit `Enter` rückgängig, `e` bearbeiten, `d` löschen, `r` neu generieren, `c` kopieren.
- **Datei-Checkpoints & Rewind** – vor jedem User-Turn beginnt ein Checkpoint, fest an die Turn-ID gekoppelt: alle durch Tools erstellten, bearbeiteten oder gelöschten Dateien werden mit Vorher-Inhalt unter `~/.openkot/projects/<slug>/checkpoints/` gesichert (funktioniert auch ohne Git). Löschen (User-Menü, `[Löschen]` unter der Antwort oder Nachrichten-Auswahl), Bearbeiten, Neu-Generieren und `/rewind` rollen die Dateien exakt auf den Stand vor der Nachricht zurück – erstellte Dateien werden entfernt, geänderte zurückgesetzt, gelöschte wiederhergestellt – mit kurzer Statuszeile wie `✓ Turn gelöscht und 3 Datei-Änderungen rückgängig gemacht.`
- **Kopieren & Textauswahl** – `[Kopieren]`-Pills unter Antworten und Code-Blöcken, `Ctrl+Y` für die letzte Antwort, `c` in der Nachrichten-Auswahl und `Kopieren` im User-Menü kopieren den Rohtext ohne Rahmen/ANSI (clip.exe, PowerShell Set-Clipboard, pbcopy/wl-copy/xclip, OSC-52-Fallback). Markieren im Chat ist standardmäßig aus: Der Footer-Umschalter `[Markieren: AUS]` (auch `Alt+S` oder `/select`) schaltet es ein; dann zieht die linke Maustaste ausschließlich im linken Chat-Bereich (nie Sidebar oder Scrollbar) und kopiert beim Loslassen (`Kopiert`), `Ctrl+C` kopiert die Auswahl ebenfalls, ein einfacher Klick hebt sie auf. Buttons, Tabs, Pills und Scrollbar bleiben dabei klickbar. Das Terminal-Maus-Tracking bleibt durchgehend aktiv – natives Markieren geht in Windows Terminal zusätzlich mit `Shift + Maus ziehen`.
- **Provider verbinden** – `/connect` (oder `ok config`) richtet Ollama, OpenCode Free / Zen, OpenAI, Anthropic, Gemini, Groq, OpenRouter und eigene OpenAI-kompatible Endpoints ein, testet die Verbindung sofort mit einem Mini-Request und aktiviert das Modell ohne Neustart.
- **First-Run-Onboarding & Hardware-Setup** – ohne lokales Modell und ohne Cloud-Key öffnet `ok` beim Start automatisch den Setup-Assistenten (`/setup`, `ok setup`): System-Scan (CPU, RAM, GPU/VRAM, freier Speicher, Ollama-Status), eine Modell-Empfehlung passend zur Hardware und auf Wunsch 1-Klick-Auto-Setup – Ollama installieren (winget; wenn winget fehlt oder Rechte meldet, automatisch der offizielle Windows-Installer in `%TEMP%`, sonst brew/Install-Skript), Dienst starten und das Modell mit Live-Fortschritt (`▰▱`, Prozent, MB/GB, geglättete MB/s, Restzeit) laden. Gesperrte Ordner unter `AppData\Local` (etwa `WindowsApps`) werden übersprungen statt das Setup abzubrechen, und der PATH wird zur Laufzeit um die Ollama-Ordner ergänzt – ein Neustart ist nicht nötig. Danach liegt die Auswahl in `~/.openkot/config.json`.
- **Session- & Projekt-Handoff (CONTEXT.md)** – der Arbeitsstand wandert automatisch mit: `CONTEXT.md` im Repo-Root (Fallback `~/.openkot/CONTEXT.md`) wird bei jedem Request in den System-Prompt geladen, vom Agenten über das Tool `updateContext` selbstständig gepflegt und vor `/new`, `/clear`, `/compact` oder dem Schließen eines Tabs im Hintergrund aus dem Verlauf zusammengefasst. `/context` öffnet das In-App-Modal (Pfad, Inhalt, `[E]` Editor, `[U]` aus Chat aktualisieren, `[R]` zurücksetzen); `/context sync|clear|init` steuert es direkt. Auf dem Startscreen steht dezent `▸ Kontext geladen: ./CONTEXT.md (aktualisiert vor X Min.)`.
- **Eigener Agent-Loop** – Multi-Step-ReAct über das Vercel AI SDK (`streamText`), Standard `maxSteps: 15`, mit JSON-Tool-Call-Reparatur für zickige Modelle.
- **Echte lokale Tools** – `readFile`, `writeFile`, `editFile`, `deleteFile`, `searchCode`, `findSymbol`, `gitInfo`, `runCommand`, `updatePlan`, `verifyProject`, `askUser`, `manageOllama`, `spawnSubAgent`/`spawnSubagents`, `remember`, `updateContext` – Datei-Änderungen laufen innerhalb des Projektordners direkt durch und werden kompakt geloggt (`✓ Bearbeitet: src/tui.ts (+14/-3)`) mit einem kurzen Live-Diff darunter (– gedimmt rot, + klar grün, Zeilennummern; ab 25 Zeilen gekürzt mit Hinweis auf `/diff`); außerhalb des Projekts und für Shell-Befehle entscheidet die Zugriffsstufe.
- **Willkommens-Assistent beim Erststart** – ohne `~/.openkot/config.json` (oder über `/setup`) erscheint eine übersichtliche Karte im aktuellen Theme: Sie prüft live, ob Ollama läuft und welche Modelle installiert sind, und zeigt vorhandene Cloud-Schlüssel aus der Umgebung. Drei Startwege: lokal loslegen (bestes Modell nutzen oder empfohlenes herunterladen), Cloud-Anbieter verbinden (`/connect`) oder später entscheiden. Der Schreibstil (Sachlich & Direkt, Freundlich, Locker mit Humor) lässt sich direkt wählen; alles per Tastatur und Maus.
- **3-stufiger Zugriffsmodus** – `ask` (Genehmigung anfordern), `auto` (Für mich genehmigen, Standard) und `full` (Uneingeschränkter Zugriff) als klickbarer Pill direkt unter der Eingabebox (`Alt+A` öffnet das Popup mit Erklärungen und ✓ am aktiven Modus) und synchron in `Ctrl+P` → Automatik & Gedächtnis. Der Modus liegt dauerhaft als `permissionMode` in `~/.openkot/config.json`; `[a]lle (voller Zugriff speichern)` in einem Bestätigungs-Dialog stellt ihn sofort auf `full`.
- **Build & Plan Mode** – `▸ Build Mode` (Standard) darf Dateien ändern und Befehle ausführen; `▸ Plan Mode` ist reine Analyse: Schreib-/Ausführ-Tools werden weder angeboten noch ausgeführt, nur `readFile`, `searchCode`, `gitInfo`, `askUser` und `updatePlan` sind verfügbar. Der Prompt verlangt im Plan Mode ausdrücklich einen strukturierten Schritt-für-Schritt-Plan statt Änderungen. Umschalten per Klick auf den Pill unter der Eingabe, `Alt+M`, `Tab` bei leerer Eingabe, `/plan` und `/build` (optional mit Prompt: `/plan baue …`). Ist ein Plan fertig, setzt die Pill `Plan umsetzen` ihn per Klick im Build Mode um. Im **Smart-Dual-Modus** (`/dual` oder Einstellungen → Modell) bekommt jeder Modus sein eigenes Modell: Planer fürs Analysieren, Coder fürs Umsetzen – auch über Anbietergrenzen hinweg (z. B. Cloud-Planer, lokaler Coder). Beim Wechsel zwischen zwei lokalen Modellen wird das vorherige aus dem VRAM entladen, damit Planer und Coder nicht um den Speicher streiten.
- **Step-Fortschritt & TASKS** – während der Agent arbeitet, zeigt die Sidebar unter `▸ FORTSCHRITT` einen Balken `▰▰▱▱ 3/15`, das laufende Tool mit Live-Sekunden (`▸ runCommand · 4s`, darunter `Esc zum Abbrechen`) – und sobald ein Befehl auf die Freigabe wartet, hervorgehoben `▸ Wartet auf Bestätigung (J/N)`. Mehrstufige Pläne (updatePlan-Tool oder automatisch aus nummerierten Schritten erkannt) erscheinen als `▸ TASKS (2/5)` mit `[████░░░░░░] 40%` und Status-Symbolen (✓ erledigt, ▸ aktiv, • offen); fertige Listen bleiben kurz als `✓ 5/5 erledigt` sichtbar. Schritte, deren Zieldatei im Turn bearbeitet wird, hakt openKot automatisch ab – und am Ende eines erfolgreichen Runs werden vergessene Rest-Schritte final auf `done` gesetzt (100 %).
- **Kontext-Diät (rollierend)** – `src/agent/contextCompactor.ts` arbeitet während des Runs vor jedem Step: Tool-Ausgaben aus älteren Turns (älter als die letzten 2) werden immer zu kompakten 1-Zeilen-Zusammenfassungen wie `[Bereits gelesen: src/tui.ts Zeilen 1–120 -> Imports themes]` gekürzt; ab der Schwelle (Default 50 % des Kontextfensters) werden notfalls ganze alte Turns verdichtet. Vorher sichert openKot offene Dateipfade und die letzte Anweisung automatisch in der Projekt-`CONTEXT.md`. Die letzten Turns, der System-Prompt und die aktive Task-Liste bleiben unberührt. `/compact` löst das manuell aus, die Sidebar zeigt live `CTX: 34% [▪▪▪▫▫▫▫▫]`.
- **Auto-Verify nach Änderungen** – openKot erkennt das Projekt-Setup selbst (`package.json`-Skripte `typecheck`/`build`/`test`, `pyproject.toml`/pytest, `Cargo.toml`, `go.mod`) und prüft nach größeren Datei-Änderungen im Build Mode automatisch Typecheck, Build und Tests (`verifyProject`-Tool). Schlägt etwas fehl, landet der Fehlerbericht direkt als Reparatur-Auftrag in der Queue – das Modell behebt ihn, bevor die Erfolgsmeldung kommt. Die Ausführung ist zeitlich begrenzt und blockiert die Eingabe nicht.
- **Rückfragen (askUser)** – bei großen, mehrdeutigen Aufträgen (Tech-Stack, Umfang, Speicherort, Design, unklare Datenfälle) oder wenn du im Prompt ausdrücklich darum bittest („stell mir Rückfragen", „frag nach, wenn etwas unklar ist"): Der Agent ruft zwingend das Tool `askUser` auf (nie nur Text) und stellt 1–3 Fragen direkt über der Eingabebox. Die Karte im Claude-Code-Stil zeigt `1/3` mit `▲`/`▼`/`×`, Optionen mit Titel, Beschreibung und Ziffern-Badge `[1]`–`[4]` (wählbar per Ziffer, `↑/↓` oder Maus), ein `Sonstiges`-Feld („Gib hier deine eigene Antwort ein", `Esc` verlässt es) sowie `[Überspringen]` und `[Weiter]`/`[Absenden]`. Schreibt ein Modell die Fragen trotzdem nur als Text (nummerierte Fragen mit Bullet-Optionen – auch ohne `?` am Zeilenende, wenn der Kontext nach Rückfragen klingt), fängt der Agent-Loop das automatisch ab, öffnet dieselbe Karte und schickt die gesammelten Antworten als `<antworten>` zurück ans Modell. Bei klaren kleinen Aufgaben oder „mach einfach" wird ohne Rückfrage durchgezogen.
- **Gezieltes Datei-Lesen** – `readFile` lädt große Dateien (> 200 Zeilen / 8 KB) nie mehr komplett: es gibt automatisch eine Struktur-Vorschau (Zeilenzahl, Funktions-/Klassen-Signaturen mit Zeilennummern) plus einen Chunk (Default 150, max. 400 Zeilen). Mit `startLine`/`endLine` (oder `offset`/`limit`) lädt das Modell nur die relevanten Stellen nach.
- **Drei Tonfälle** – standardmäßig sachlich-professionell (`pro`); `/tone balanced` wird freundlich, `/tone wurst` bringt den lockeren Kollegen mit Humor zurück.
- **Denktiefe steuern (`/effort`)** – vier Stufen bestimmen, wie gründlich das Modell arbeitet: `schnell` (kurze Antworten, minimale Denktiefe, schnellste Reaktion), `ausgewogen` (Standard für normale Aufgaben), `gründlich` (tieferes Nachdenken für komplexe Architektur & Debugging) und `maximum` (maximale Denktiefe & ausführliche Analyse für große Aufgaben). Bei lokalen Ollama-Modellen steuert die Stufe Thinking und Kontextfenster: `schnell` erzwingt `think: false` und 8k Kontext, `ausgewogen` nutzt die sichere Optimizer-Wahl, `gründlich`/`maximum` aktivieren `think: true` bei Reasoning-Modellen (Qwen3, DeepSeek-R1, gpt-oss) und öffnen bis zu 32k Kontext im VRAM-Rahmen; der System-Prompt bekommt passend knappe bzw. Schritt-für-Schritt-Anweisungen. Cloud-Provider erhalten ihre nativen Optionen (OpenAI `reasoningEffort`, Anthropic Thinking-Budget 8192/16384, Google `thinkingBudget` 0/4096/12288/24576). `gründlich`/`maximum` schalten Thinking bei Reasoning-Modellen automatisch an (auch gegen ein altes `think: false`), `schnell` schaltet es aus – `think` und `effort` bleiben so immer konsistent, und die Sidebar zeigt nie widersprüchlich „Think: AUS" neben „Denktiefe: maximum". Gespeichert als `effort` in `~/.openkot/config.json`; ohne Argument öffnet `/effort` eine kompakte Auswahlkarte (Tasten `1`–`4`, Pfeile, `Enter`, Maus), und die Sidebar zeigt die Stufe dezent, wenn sie von „Ausgewogen" abweicht.
- **Acht Provider, eine Config** – `ollama`, `opencode`, `openai`, `anthropic`, `google`, `groq`, `openrouter`, `custom` (eigener OpenAI-kompatibler Endpoint). Umschalten per `/connect`, `ok config`, Env-Variablen oder `/models` mitten im Chat. Ein lokaler Ollama-Server wird bei Bedarf automatisch im Hintergrund gestartet. Bei zu wenig Grafikspeicher (Ollama `HTTP 500`, `cudaMalloc failed` oder abgestürzter Model-Runner „model runner has unexpectedly stopped") entlädt openKot zuerst geladene Modelle (`keep_alive: 0`), versucht es genau einmal mit reduziertem Kontext (`num_ctx: 8192`) und bricht sonst sofort mit einer klaren deutschen Meldung samt kleinerer lokaler Alternativen ab – `llama-server` startet so nicht mehrfach neu.
- **Ollama-Verwaltung** – `/ollama` zeigt geladene und installierte Modelle, `/ollama stop` entlädt alles sofort aus dem Grafikspeicher, `/ollama warm <modell>` lädt gezielt vor (bleibt 10 Minuten). Derselbe Weg steht dem Agenten als Tool `manageOllama` zur Verfügung (auch im Plan Mode, da es keine Projektdateien ändert) – alles über die lokale HTTP-API, ohne Konsolenfenster. Im Smart-Dual-Modus gibt ein Modus-Wechsel das vorherige lokale Modell automatisch frei.
- **Immer aktuell** – beim Start fragt openKot höchstens alle 6 Stunden die npm-Registry (Cache in `~/.openkot/update-check.json`, abschaltbar per `OPENKOT_NO_UPDATE_CHECK=1` oder in den Einstellungen) und meldet neue Versionen auf dem Startscreen und dezent im Footer. `/update` oder `ok update` erkennt die Installationsart selbst: Git-Checkout (`git pull --ff-only`, `npm install`, `npm run build`, `npm link`) oder globale npm-Installation (`npm install -g openkot@latest`) – alle Befehle laufen ohne aufblitzende Konsolenfenster.
- **Projektkontext** – `OK.md`, `AGENTS.md` oder `CLAUDE.md` (Legacy: `.kotrules`/`.kumpelrules`) werden automatisch in den System-Prompt geladen, für lokale Modelle kompakt gekappt. `/init` legt auf Wunsch eine maßgeschneiderte `OK.md` an: Sprache, Framework sowie Build-/Test-/Start-Befehle werden automatisch erkannt und als Regeln plus Befehlsliste geschrieben (bestehende `OK.md` bleibt unangetastet).
- **Schnell-Modus** – `ok check`, `ok commit`, `ok clean`, `ok was-macht` nutzen dieselbe Engine als Einmal-Befehle.
- **Brand-Identity** – Braun→Gold/Amber (`#A47148 → #F4A261 → #FFD166`) auf `#0D0D0D`, dazu `ok install-icon` für Windows Terminal.

## Installation

### Schnellinstallation (Windows PowerShell)

Ein Befehl – holt openKot, baut es und macht `ok` global verfügbar:

```powershell
irm https://raw.githubusercontent.com/silasnetwin/OpenKot/main/install.ps1 | iex
```

### Schnellinstallation (macOS / Linux)

Dasselbe per Shell:

```bash
curl -fsSL https://raw.githubusercontent.com/silasnetwin/OpenKot/main/install.sh | bash
```

Beide Befehle sind gleichzeitig das **Update**: Existiert die Installation unter `~/.openkot/app` (Windows: `%USERPROFILE%\.openkot\app`) schon, wird sie per `git pull --ff-only` aktualisiert, neu gebaut und neu verlinkt.

Oder manuell aus dem Quellcode:

```sh
# aus dem Quellcode
npm install
npm run build
npm link        # macht `ok` global verfügbar
```

Voraussetzungen: **Node.js ≥ 22**, **git** – und ein Modell (siehe [Provider](#provider)).

## Schnellstart

```sh
ok config       # Provider, Modell und API-Key einrichten
ok              # interaktive TUI starten
ok check        # oder direkt: Änderungen prüfen
```

## Befehle

| Befehl | Was passiert |
| --- | --- |
| `ok` | Startet den interaktiven Chat (TUI). Piped stdin wird als eine Agent-Runde ausgeführt. |
| `ok config` | Setup-Assistent: Provider, Modell, API-Key → `~/.openkot/config.json`. |
| `ok setup` | Hardware-Scan & Auto-Setup: GPU/RAM/Speicher erkennen, Ollama installieren/starten, empfohlenes Modell laden (ohne TTY nur der Scan-Bericht). |
| `ok check` | Lässt den Agenten deine Änderungen prüfen (Diff-Review mit Severity-Findings). |
| `ok commit` | Staged Diff analysieren, Conventional-Commit vorschlagen, auf Wunsch committen (`-y` ohne Rückfrage). |
| `ok clean <ziel> "<anweisung>"` | Räumt Dateien/Ordner auf, führt danach Tests aus (`-y` erlaubt Bestätigungen automatisch). |
| `ok was-macht [datei]` | Erklärt eine Datei – ohne Argument per Repo-Auswahl (`git ls-files`). |
| `ok install-icon` | Kopiert `icon.png` + `icon.ico` nach `~/.openkot` und verknüpft sie optional mit Windows Terminal. |
| `ok update` | Aktualisiert openKot auf die neueste Version – Git-Checkout oder globale npm-Installation (`-y` ohne Rückfrage). |

### Slash-Commands im Chat

| Command | Bedeutung |
| --- | --- |
| `/new` | Neuen leeren Chat starten |
| `/tab <n>` | Zum n-ten Tab wechseln (auch `Alt+1…9`, `Alt+←/→`, `Ctrl+PageUp/Down`) |
| `/sessions` | Gespeicherte Chats des Projekts verwalten: `Enter` laden, `d`/`Entf` löschen, `r` inline umbenennen (alias `/resume`) |
| `/rename <titel>` | Session umbenennen |
| `/commands` | Command-Palette öffnen (auch `Ctrl+K`) |
| `/settings` | Einstellungen öffnen: Modell & KI-Anbieter, Aussehen, Schreibstil, Automatik & Gedächtnis (auch `Ctrl+P`) |
| `/ollama [ps\|list\|stop\|warm <modell>]` | Ollama-Modelle anzeigen, aus dem VRAM entladen oder vorladen |
| `/plan [prompt]` | Plan Mode: nur analysieren und planen, nichts ändern (auch `Alt+M` / `Tab` bei leerer Eingabe) |
| `/build [prompt]` | Build Mode: Änderungen umsetzen (Standard) |
| `/dual [plan\|build <modell>]` | Smart-Dual: eigenes Planer-/Coder-Modell setzen, anzeigen oder mit `off` abschalten |
| `/think` / `/nothink` | Thinking-Modus an/aus (tief vs. schnell) |
| `/effort [schnell\|ausgewogen\|gründlich\|maximum]` | Denktiefe steuern – ohne Angabe öffnet eine Auswahlkarte (auch `low\|medium\|high\|max` und `1`–`4`) |
| `/tone [pro\|balanced\|wurst]` | Tonfall wechseln – ohne Argument durchschalten |
| `/theme` | Theme wechseln (`amber`, `cobalt`, `monochrome`, `emerald`) – ohne Argument öffnet das Modal |
| `/models` | Model-Hub: lokale Ollama-Modelle laden/aktivieren, Cloud-Modelle mit Kosten-Badges |
| `/connect` | Provider verbinden (Ollama, OpenCode Free / Zen, OpenAI, Anthropic, Gemini, Groq, OpenRouter, Custom) – als In-App-Modal mit Live-Test |
| `/setup` | Setup-Assistent: Hardware-Scan, Modell-Empfehlung und 1-Klick-Auto-Setup (Ollama + Modell) – auch `ok setup` |
| `/init` | Projekt-Menü: maßgeschneiderte `OK.md` (Regeln + erkannte Build-/Test-Befehle), `.openkot`-Profil oder `AGENTS.md` anlegen |
| `/soul` | SOUL.md-Vorschau: im Editor öffnen, lokale SOUL.md anlegen, neu laden |
| `/memory` | Gedächtnis ansehen/bearbeiten – `/memory ort [hybrid\|project-only\|global-only]` legt den Speicherort fest |
| `/remember <fakt>` | Fakt merken – `/remember projekt <fakt>` schreibt ihn ins Projekt-Gedächtnis |
| `/context [show\|sync\|clear\|init\|edit]` | CONTEXT.md-Modal: ansehen, aus dem Chat aktualisieren, zurücksetzen, anlegen oder im Editor öffnen |
| `/mcp [list\|reload\|add\|reconnect]` | MCP-Hub: Server verbinden/an/aus, Presets, Tools inspizieren – `add <name> <command> [args…]` oder `reconnect <name>` |
| `/queue [clear\|pause\|resume]` | Prompt-Queue ansehen, bearbeiten, sortieren, leeren oder pausieren |
| `/steer <text>` | Zwischenanweisung sofort am nächsten Step-Ende einschieben (auch `Alt+Enter`) |
| `/subagent <rolle> <aufgabe>` | Manuellen Sub-Agent starten (`research`, `coder`, `reviewer`, `blender`, `mcp`, `general`) |
| `/attach <pfad>` | Bild/Audio/Video an die nächste Nachricht anhängen (auch Drag & Drop, Paste, `@datei`) |
| `/image <prompt>` | Bild direkt erzeugen und im Chat anzeigen |
| `/audio <text>` / `/speak <text>` | Sprache/Audio erzeugen und abspielbar anzeigen |
| `/video <prompt>` | Kurzen Videoclip erzeugen |
| `/media` | Medien-Bibliothek und Backend-Einstellungen (Bild/TTS/Video, Stimme, Ausgabeordner) |
| `/btw <frage>` | Kurze Nebenfrage parallel beantworten – auch während ein Turn läuft |
| `/stats` | Detaillierte Session-Statistik (Tokens, Speed, TTFT, Kontext, Tools, Kosten) |
| `/sidebar` | Live-Seitenleiste ein- oder ausblenden |
| `/select [on\|off]` | Markieren im Chat per Maus umschalten (auch `Alt+S`) |
| `/check` | Diff-Review starten |
| `/commit` | Commit-Message generieren & bestätigen (Enter committet, `P` committet + pusht, `E` bearbeitet, `Esc` bricht ab) |
| `/pr` / `/ship` | Commit, Push & GitHub-PR: Thread + Diff analysieren, Vorschau-Karte, dann ausführen (ohne `gh` landet der PR-Text in der Zwischenablage) |
| `/diff` | Farbiger Unified-Diff aller Änderungen als schwebendes Overlay (scrollbar, `[r]` lädt neu) |
| `/branch <name>` | Thread-Branch: eigenen Git-Branch für den Tab anlegen oder wechseln |
| `/compact` | Langen Verlauf zu einem dichten Kontext-Block zusammenfassen (letzte Turn-Gruppe bleibt frisch) |
| `/harnesses` | Erkannte Abo-CLIs (`opencode`, `claude`, `codex`, `muse`) als Engine wählen |
| `/engine <name>` | Engine des Tabs direkt setzen – `/engine ok` schaltet zurück auf das eingebaute Modell |
| `/race [name] <aufgabe>` | Zwei Agenten parallel auf dieselbe Aufgabe: aktives Modell + Harness-CLI, Ergebnisse nebeneinander |
| `/model` | Alias für `/models` (Model-Hub) |
| `/clear` | Chat-Verlauf zurücksetzen |
| `/copy` | Letzten Codeblock in die Zwischenablage kopieren |
| `/undo` | Letzten Austausch zurücknehmen – inkl. Dateiänderungen des Turns (nach Rückfrage) |
| `/rewind` | Nachrichten-Auswahl: Datei-Änderungen ab einer Nachricht rückgängig machen, bearbeiten, löschen, neu generieren oder kopieren (auch `Ctrl+E` oder `Esc Esc`) |
| `/update` | Auf eine neue openKot-Version aktualisieren – erkennt selbst Git-Checkout (pull, install, build, link) oder globale npm-Installation (`npm install -g openkot@latest`) |
| `/help` | Hilfe anzeigen |
| `/exit` | Beenden |

Tastatur: `Enter` sendet, `Ctrl+J` macht eine neue Zeile, `@` öffnet das Context-Dropdown (Dateien/Ordner + `@diff`, `@staged`, `@log`, `@tree`, `@memory`; `↑↓` wählt, `Tab`/`Enter` hängt an), angehängte Pills lassen sich per Klick auf `[× …]` oder `Backspace` bei leerer Eingabe entfernen. `Ctrl+K` (oder `F1`) öffnet die Palette, `Ctrl+P` die Einstellungen, `Ctrl+T`/`Ctrl+W` öffnet/schließt Tabs, `Alt+1…9`, `Ctrl+Tab`, `Ctrl+PageUp/Down`, `Alt+←/→`, `Shift+Tab` und `/tab 1..9` wechseln (Windows Terminal fängt `Ctrl+Tab` oft selbst ab – die Alternativen funktionieren immer), Text markiert man in Windows Terminal mit `Shift+Maus` (Maus-Tracking bleibt an), `Ctrl+E` (leere Eingabe) öffnet die Nachrichten-Auswahl, `Esc Esc` ebenso. In der Eingabe: `Shift+←/→/↑/↓/Pos1/Ende` markiert, `Ctrl+Shift+←/→` markiert wortweise, `Ctrl+A` alles, `Ctrl+C/X/V` kopieren/ausschneiden/einfügen (mit Auswahl kopiert `Ctrl+C` nur, ohne Auswahl bricht es den laufenden Turn ab), `Ctrl+Z/Y` rückgängig/wiederholen, `Ctrl+Backspace/Entf` löscht Wörter, `Ctrl+U` leert die Zeile, `Alt+S` schaltet das Chat-Markieren um, `Alt+M` (oder `Tab` bei leerer Eingabe) wechselt Build/Plan Mode, `PageUp/PageDown` scrollt im Verlauf. Das Mausrad scrollt den Chat in 6-Zeilen-Schritten (SGR- und X10-Wheel-Codes, auch mit Modifier-Bits; schnelle Pfeilfolgen bei leerem Feld gelten als Mausrad und öffnen nie die History); scrollt man während einer laufenden Antwort nach oben, bleibt die Ansicht an der gelesenen Stelle stehen, bis man wieder ganz nach unten (oder eine neue Nachricht sendet) scrollt. Am rechten Chat-Rand liegt zusätzlich eine klickbare Scrollbar (`▲`/`▼` je 3 Zeilen für Feinsteuerung, Klick auf die Schiene springt an die Position, Thumb lässt sich ziehen) und beim Hochscrollen erscheint unten rechts die Pill `↓ Zum Neuesten` (Klick oder `Ende` bei leerer Eingabe springt sofort zurück). `Ctrl+C` bei leerer Eingabe beendet ok sofort: Raw Mode aus, Maus/Paste/Cursor/Alt-Screen vollständig zurückgesetzt, Prozess beendet – die Shell ist direkt eingabebereit.

## TUI-Workspace

Links: **Top-Bar** (Session-Titel + Git-Branch, rechts der Live-Status), der scrollbare **Chat-Verlauf** und darunter die **Eingabe-Card** (mehrzeilig, goldene Akzentlinie `┃`). Ganz unten die **Footer-Bar**: `~/pfad:branch` links, Token-Auslastung, `Ctrl+P Einstellungen`, `Ctrl+K Befehle` und der Markieren-Umschalter (`[Markieren: AUS]`) rechts. Bei schmalen Fenstern wird der Pfad mit `…` gekürzt, die Shortcuts bleiben sichtbar – nichts überlappt. Palette, Settings, Sessions und die Nachrichten-Auswahl schweben als Karten über dem sichtbaren Startscreen bzw. Chat; Model-Hub, /connect, /mcp und die übrigen Modals liegen blickdicht über dem Layout und maskieren den Hintergrund vollständig. In ihr sind Reiter, jede Optionszeile und der Button `Speichern & Schließen` per Maus klickbar – ein Klick außerhalb der Karte schließt sie. Fließtext und Karten umbrechen an Wortgrenzen und werden hart auf die Chatbreite begrenzt.

Der **Startscreen** (leerer Tab) zentriert Logo, Eingabe-Card (`#18181C`, max. 76 Spalten, 1 Zeile Padding oben/unten, Gold-Kante `┃`) und eine dezente Hinweiszeile (`Ctrl+P Einstellungen · Ctrl+K Befehle · /models Modelle · /connect Provider · @ Datei anhängen`). Im **aktiven Chat** stehen Top-Bar und eine Zeile Luft oben, User-Nachrichten erscheinen als dunkle Karten (`#18181C`) mit Gold-Kante über die volle Panelbreite, Tool-Aufrufe als kompakte Status-Zeilen (`▸ readFile · src/agent/engine.ts · 14 ms`), Agenten-Antworten mit Markdown und Syntax-Highlighting. Bewusst ohne Emojis – nur minimale Geometrie (`▸ • ◆ ─ │`). Das gilt auch für Modell-Antworten: ein Streaming-Filter entfernt Emojis (auch über Chunk-Grenzen gesplittete Surrogate-Pairs), bevor sie im Chat landen – die geometrischen Zeichen bleiben unangetastet.

Rechts (ab **100 Spalten**, `/sidebar` schaltet um) das cleane Panel hinter einer feinen Trennlinie `│`:

| Sektion | Inhalt |
| --- | --- |
| Kontext | Verbrauchte Tokens (`12.4k / 32k`), Prozent, feiner Balken `▰▰▰▱▱` mit Farbampel (Gold → Amber → Korallrot ab 85 %) |
| Speed | Stoppuhr, tok/s live + Sparkline `▁▂▃▅▇█`, TTFT, ETA, Tool-Calls |
| Änderungen | `feat/x → main +142 −38` plus die geänderten Dateien mit `+Added / −Deleted` – live aktualisiert |
| Dienste | `● Ollama verbunden`, `● Git main`, `● Ripgrep`, erkannte Harness-CLIs (`● Claude Code`) … plus MCP-Server aus `~/.openkot/mcp.json` |

Rendering ist vollständig und atomar: Jeder Frame malt den kompletten Viewport von Zeile 1 bis `rows` – jede Zeile absolut adressiert (`\x1b[<row>;1H`), ANSI-aware strikt auf `columns` sichtbare Spalten begrenzt und deckend mit Theme-Hintergrund gefüllt – und wird als **ein** String mit genau einem `process.stdout.write` in Synchronized-Output-Klammern (`\x1b[?2026h … \x1b[?2026l`) geschrieben, beginnend mit explizitem `\x1b[H`. Nach der untersten Zeile folgt nie ein `\n`: Das Terminal kann nicht nach oben scrollen, und selbst wenn ein Resize-Race einen Frame verschiebt, heilt der nächste vollständige Frame den Bildschirm komplett. Gedrosselt auf max. 60 FPS (16 ms) beim Tippen, ~30 FPS beim Streamen. Bei einer Größenänderung wird der Puffer verworfen und der Bildschirm inklusive Scrollback geleert (`\x1b[2J\x1b[3J\x1b[H`) – die Live-Größe liest `readTerminalSize()` bei jedem Frame aktiv über `getWindowSize()` (Fallback `columns`/`rows`) frisch aus dem Terminal. Zusätzlich zum `resize`-Event gibt es ein Nach-Render nach 40 ms und 150 ms sowie einen 120-ms-Watchdog, der Maximieren/Verkleinern auch dann erkennt, wenn Windows Terminal gar kein resize-Event feuert oder die Maße erst nach der Fenster-Animation meldet. Scroll-Frames laufen über einen 16-ms-Scheduler (max. 60 FPS, nie überlappend), und das gesamte Chat-Zeilen-Array liegt pro Log-Inhalt, Chatbreite und Theme im Cache – beim Scrollen wird nur der sichtbare Ausschnitt ausgeschnitten, ohne erneutes Markdown-Parsing, Highlighting oder Umbrechen. Der OSC-Tab-Titel wird nur bei echter Titeländerung gesendet, Maus-Tracking bleibt auf reine Klicks beschränkt (1000/1006); Motion-Events (1002) sind ausschließlich während eines Thumb-Zugs auf der Scrollbar aktiv. Der E2E-Test (`test/e2e/streaming.e2e.test.ts`) simuliert Stream, Spinner-Ticks, Live-Metriken und Resize gegen einen scrollenden ANSI-Screenbuffer und prüft, dass TopBar, Fußzeile und Sidebar-Reihenfolge stabil bleiben. Kein Flackern, kein Lag unter Windows Terminal, auch beim Resize.

## Sessions & Smart Context

- **Sessions**: jeder Chat liegt als JSON unter `~/.openkot/projects/<slug>/sessions/<id>.json` (Verlauf, Transkript, Kennzahlen, Projektordner). `/sessions` (alias `/resume`) lädt frühere Chats des Projekts, `/new` startet frisch, `/rename` gibt ihnen Namen. Gespeichert wird atomar (Temp-Datei + Umbenennen): ein Absturz mitten im Schreiben hinterlässt nie eine halbe Session – `/resume` setzt nahtlos fort.
- **@-Mentions & Context-Pills**: `@AppController.cs` oder `@src/` löst per `git ls-files` auf, hängt den Dateiinhalt als `<smart-context>` an den Prompt und zeigt vorher Größe, Zeilen und Token-Vorschau im Dropdown. Zusätzlich gibt es die Pills `@diff` (Arbeitskopie), `@staged`, `@log` (letzte 10 Commits), `@tree` (Projektstruktur) und `@memory` (Langzeitgedächtnis). Angehängtes steht als entfernbare Pill über der Eingabe (`[× @AppController.cs · 1.2k tok]`).
- **Auto-Kontext**: bei projektbezogenen Fragen werden git status, Diff bzw. Diffstat und geladene Projektregeln automatisch beigelegt – gekappt, damit das Kontextfenster lebt.
- **Kompression**: ab 80 % Kontext-Auslastung werden die ältesten kompletten Turns zusammengefasst, Tool-Call/Ergebnis-Paare bleiben dabei zusammen. `/compact` fasst den Verlauf auf Wunsch sofort zusammen – Entscheidungen, Dateien und offene Aufgaben bleiben erhalten.

## Tools des Agenten

| Tool | Was es tut |
| --- | --- |
| `readFile` | Liest gezielte Zeilenbereiche (`startLine`/`endLine`). Große Dateien (> 200 Zeilen / 8 KB) liefern Struktur-Vorschau + Chunk statt des ganzen Inhalts. Unvollständige Pfade werden automatisch per `git ls-files` gefunden. |
| `writeFile` | Erstellt/schreibt/editiert Dateien (fehlende Unterordner werden angelegt, `~`/absolute Pfade gehen): im Projekt direkt geschrieben, außerhalb je nach Zugriffsstufe mit Diff-Bestätigung (`ask`/`auto` fragen, `full` nicht). |
| `editFile` | Ersetzt exakt `oldText` durch `newText`; bei Abweichung kommen die passenden Zeilen mit Zeilennummern als Hilfe zurück. |
| `deleteFile` | Löscht Dateien nach farbiger Warn-Vorschau – im TUI ohne Rückfrage (journalisiert für `/undo`). |
| `searchCode` | Text/Regex-Suche: `ripgrep` → `git grep` → Node-Fallback. Ignoriert `.git`, `node_modules`, `.tools`, `bin`, `obj`. |
| `findSymbol` | Symbolsuche im nativen Projekt-Index (Funktion, Klasse, Typ, Route) mit Datei und Zeilennummer. |
| `gitInfo` | Lesende Git-Befehle: `status`, `diff`, `diff-staged`, `log -n 10`. |
| `runCommand` | Führt Shell-Befehle aus (Builds, Tests, Dateien öffnen …) – mit farbigem Befehl und hartem Timeout (Standard 25 s, per `timeoutSeconds` bis 600 s). Server und Watcher (`npx serve`, `npm run dev`, `npm start`, `vite`, `next dev`, `python -m http.server`, `uvicorn`, `php -S`, `tsc --watch`, `nodemon` …) erkennt openKot automatisch, startet sie entkoppelt im Hintergrund und gibt nach höchstens 2,5 s die URL plus erste Ausgabe zurück („Server läuft im Hintergrund weiter") – der Turn blockiert nie. Bei normalen Befehlen wird stdin sofort geschlossen und `npx` bekommt `npm_config_yes=true`, damit `(y)`-Rückfragen nicht hängen. Bestätigung `[j]a` / `[a]lle (voller Zugriff speichern)` / `[n]ein`; bei `permissionMode: full` (oder nach `[a]`) läuft es ohne Rückfrage, außer bei extrem destruktiven Befehlen (format, rm -rf /, del /s /q C:\ …). Das Sicherheits-Gate fragt auch bei `git reset --hard`, `git push --force`, `git clean -fdx`, `Remove-Item -Recurse -Force`, `drop database` und Shutdown immer nach. |
| `verifyProject` | Erkennt das Projekt-Setup und führt Typecheck/Build/Tests aus – optional nur eine Prüfung (`typecheck`, `build`, `test`). |
| `remember` | Merkt Fakten in `MEMORY.md` (global/projekt) oder vergisst sie wieder. |
| `updateContext` | Pflegt `CONTEXT.md`: Sektion (`focus`, `done`, `decisions`, `next`, `files`) ergänzen/ersetzen oder kompletten Inhalt übernehmen. |
| `mcp_<server>_<tool>` | Dynamische Tools verbundener MCP-Server – nach Bestätigung (oder `autoApprove`). |
| `configureMcpServer` | Trägt einen MCP-Server (`name`, `command`, `args`, `env?`, `autoApprove?`) in `mcp.json` ein und verbindet ihn sofort. |
| `callMcpTool` | Ruft ein MCP-Tool zur Laufzeit auf – auch eines, das gerade erst verbunden wurde. |
| `generateImage` | Erzeugt ein Bild aus Text (optional Referenzbild) und speichert es unter `./generated/`. |
| `generateAudio` | Erzeugt Sprache/Audio aus Text (Cloud-TTS oder System-TTS) und speichert sie lokal. |
| `generateVideo` | Erzeugt einen kurzen Clip aus Text (optional Startbild) und speichert ihn lokal. |
| `spawnSubAgent` | Startet isolierte Sub-Agents (`role`, `task`, optional `model`) – parallel bei mehreren Calls, Rückgabe nur Endergebnis + geänderte Dateien. |
| `spawnSubagents` | Startet 1–4 Teilaufgaben (`tasks: [{title, prompt, role?}]`) in einem Aufruf parallel – je isolierter Worker, Rückgabe strukturierter Ergebnisse. |
| `manageOllama` | Verwaltet lokale Ollama-Modelle: `ps` (geladen), `list` (installiert), `stop` (VRAM freigeben, optional ein Modell), `warm` (vorladen). |

## Provider

Alle Einstellungen liegen in `~/.openkot/config.json` (vorhandene Inhalte aus `~/.config/openkot`, `~/.config/openkumpel` oder `~/.config/codekumpel` werden beim ersten Start automatisch nach `~/.openkot` übernommen):

```json
{
  "provider": "openai",
  "model": "gpt-4o-mini",
  "providers": {
    "openai": { "apiKey": "sk-…" },
    "anthropic": { "apiKey": "sk-ant-…" },
    "google": { "apiKey": "…" },
    "ollama": { "baseURL": "http://localhost:11434" }
  },
  "permissionMode": "auto",
  "tone": "pro",
  "theme": "amber",
  "autoCompress": true,
  "compressThreshold": 0.5,
  "memoryScope": "global"
}
```

`permissionMode` (default `auto`) steuert den Zugriff: `ask` fragt bei Löschungen, Shell und externen Pfaden nach, `auto` bearbeitet Projektdateien direkt und fragt nur bei Shell/externen Pfaden, `full` führt alles sofort aus (auch über `[A]` im Bestätigungs-Prompt, `Alt+A` oder `Ctrl+P` → Automatik & Gedächtnis); extrem destruktive Befehle fragen trotzdem. `tone` steuert den Umgangston: `pro` (default, sachlich), `balanced` (freundlich) oder `wurst` (Hardcore-Wurst-Koter); live umschaltbar mit `/tone`. `theme` wählt das Farbschema, `autoCompress`/`compressThreshold` (default `0.5`) steuern die rollierende Kontext-Kompression, `memoryScope` die Memory-Isolation (`hybrid`, `project-only`, `global-only`) – alles auch im Settings-Modal (`Ctrl+P`). `effort` (`low`, `medium`, `high`, `max`; Standard `medium`) steuert die Denktiefe für lokale und Cloud-Modelle und ist per `/effort` live umschaltbar.

Ollama läuft über den nativen `/api/chat`-Provider (Kontextfenster, Thinking und `keep_alive` pro Request steuerbar) – einfach in `ok config` „ollama“ wählen. openKot probt den lokalen Dienst auf mehreren Wegen: `OLLAMA_HOST`/`OLLAMA_BASE_URL` (eine Bind-Adresse wie `0.0.0.0:11434` wird automatisch zu `127.0.0.1:11434`), die konfigurierte URL, IPv4 (`127.0.0.1`) und IPv6 (`[::1]`) – parallel mit 2,5 s Timeout. Der erste Endpunkt, der auf `/api/tags` oder `/` mit „Ollama is running“ antwortet, wird für die Session gemerkt und für alle weiteren Aufrufe genutzt; erst wenn keiner antwortet, startet `ok` `ollama serve` im Hintergrund. Ist Port 11434 dabei schon belegt (etwa von der Ollama-Tray-App), bricht openKot nicht sofort ab, sondern pollt bis zu 8 Sekunden weiter, ob das Backend noch hochfährt – danach kommt eine klare deutsche Diagnose mit Tipp zu Taskleiste bzw. Task-Manager. Der Model-Hub (`/models`) listet installierte Modelle über `GET /api/tags` und lädt kuratierte Coding-Modelle mit Live-Fortschritt über `POST /api/pull`.

**OpenCode Free / Zen** ist als Provider `opencode` eingebaut: OpenAI-kompatibel unter `https://opencode.ai/zen/v1`. Free-Modelle (alle `*-free`, z. B. `subq-savant-1.4-free`, und `big-pickle`) laufen **ohne Key** über den öffentlichen Bearer `public` – ein echter Zen-Key ist nur für bezahlte Modelle nötig (`OPENCODE_API_KEY`, `/connect` oder `provider.opencode.options.apiKey` in `opencode.json`). Das interne Passwort aus `~/.config/opencode/service.json` ist bewusst **kein** Zen-API-Key und wird nie verwendet (es führte nur zu `401 Unauthorized`).

Im **Cloud-Tab des Model-Hubs** (`/models`) liest openKot automatisch `~/.config/opencode/opencode.json`, fragt die verfügbaren Modelle asynchron und gecacht über `opencode models` ab und listet sie ganz oben unter **OPENCODE** (Free-Modelle mit Badge `FREE · über OpenCode (0,00 € · regulär ~5–15 $/Mio. Tokens)`). **Enter** auf einem Free-Modell übernimmt Endpoint und startet sofort ohne Key-Abfrage; braucht ein Modell wirklich einen Zen-Key, öffnet sich direkt ein maskiertes In-App-Eingabefeld mit Hinweis auf `https://opencode.ai`. Danach wird die Verbindung getestet und das Modell ohne Neustart aktiviert – Secrets werden nie im Klartext angezeigt.

**Free-Tier-Presets** verbindest du mit `/connect` (in der TUI) oder `ok config` – ein Key genügt, URL und Modellliste kommen automatisch:

- **Groq** (`gsk_…`): `https://api.groq.com/openai/v1`; nach der Key-Eingabe wird `GET /models` abgefragt und die Free-Tier-Modelle landen direkt im `/models`-Hub. Standard ist `openai/gpt-oss-120b`; bei HTTP `429`/TPM-Limit wartet der Router zuerst kurz (Retry-After oder 4 s, Hinweis in der TUI) und wiederholt denselben Schritt. Bei `413`/`Request too large` kürzt openKot Verlauf und System-Kontext aggressiv und wiederholt den Request einmal mit schlankerem Payload. Ausgewichen wird nur auf tool-fähige Modelle aus der dynamischen `/models`-Liste des Keys – Modelle mit sehr engem Request-Fenster (`gpt-oss-20b`) oder ohne Tool-Calling (`allam-2-7b`, TTS/Guard) sind ausgeschlossen, bewährte tool-fähige Modelle (`gpt-oss-120b`, `kimi-k2-instruct`, `qwen3-32b`, `llama-4-scout`) stehen vorn. Antwortet ein Fallback trotzdem mit „tool calling is not supported", wird es für die Session gemerkt und übersprungen. Tool-Beschreibungen sind bewusst knapp, um Schema-Tokens pro Request zu sparen.
- **OpenRouter** (`sk-or-…`): `https://openrouter.ai/api/v1`; `openrouter/free` plus alle `:free`-Modelle aus `GET /models`.
- **Google AI Studio** (`AIza…`): `gemini-2.5-flash` und `gemini-2.5-flash-lite` stehen sofort bereit – inklusive nativer Bild-, Audio- und Video-Eingabe.

Die Keys lassen sich auch per `GROQ_API_KEY`, `OPENROUTER_API_KEY` oder `GEMINI_API_KEY` setzen; beim Start werden sie automatisch in die Config übernommen. „Custom“ deckt weiterhin jede beliebige OpenAI-kompatible Base-URL ab. Die Verbindung wird beim Speichern mit einem echten Mini-Request geprüft, bevor sie aktiv wird.

**Env-Variablen überschreiben die Config:**

| Variable | Wirkung |
| --- | --- |
| `CK_PROVIDER` / `CK_MODEL` | aktiver Provider / Modell |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `OPENCODE_API_KEY` | API-Keys |
| `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY` | Free-Tier-Keys (Auto-Import beim Start) |
| `CK_API_KEY`, `CK_BASE_URL` | OpenAI-kompatibler Key / Endpoint |
| `OLLAMA_BASE_URL` oder `OLLAMA_HOST` | Ollama-URL |

## Multimodale Medien (Input & Output)

Medien werden **nie als Binärdaten im Zustand** gehalten: Anhänge und Generierungen liegen als Datei auf der Platte, die Session speichert nur Pfad-Platzhalter (`stripBinaryContent`). Die TUI zeigt Vorschauen lazy an.

**Input** – unterstützte Endungen:

| Art | Formate |
| --- | --- |
| Bild | `png`, `jpg`, `jpeg`, `webp`, `gif` |
| Audio | `mp3`, `wav`, `m4a`, `ogg`, `flac`, `webm` |
| Video | `mp4`, `mov`, `webm`, `mkv`, `avi` |

Einfügen per Drag & Drop/Copy-Paste eines Pfads, `@datei`, `/attach <pfad>` oder Clipboard-Bild (`Alt+V`, auf Windows als temporäres PNG in `~/.openkot/tmp/`) – die Zwischenablage wird dabei kurz gecacht, damit schnelle `Ctrl+V`-Wiederholungen nicht jedes Mal PowerShell starten; Bracketed Paste nutzt den Text direkt aus dem Terminal-Stream. Jede Datei erscheint als Pill `[× IMG: screenshot.png]` über der Eingabe und als Chat-Karte mit ANSI-Halfblock-Vorschau (`▀` mit TrueColor), Metadaten und `[Öffnen]`.

**Routing**: Kann das aktive Modell das Medium nativ lesen (Gemini, GPT-4o/4.1/5, Claude, Ollama-Vision wie `llava`/`qwen2.5vl`/`gemma3`), geht es als `image`-/`file`-Part direkt mit. Sonst wird automatisch ein konfigurierter Media-Provider beschrieben (`media.imageProvider` etc.) oder – bei Video – per ffmpeg in Keyframes + Audiospur zerlegt und einzeln analysiert. Ohne Backend bleibt ein klarer Hinweis statt eines stillen Fehlers.

**Output** – `generateImage`, `generateAudio`, `generateVideo` (auch als `/image`, `/audio`, `/video`):

- **Bild**: Google `imagen-3.0-generate-002`, OpenAI `gpt-image-1` (inkl. Image-to-Image) oder lokales Automatic1111 (`127.0.0.1:7860`; ComfyUI wird erkannt und sauber erklärt). MCP-Tools (z. B. Blender-Render) bleiben als Backend daneben nutzbar.
- **Audio/TTS**: OpenAI `tts-1` (Stimmen `alloy`, `ash`, `nova`, `onyx`, …), Google Speech oder lokales System-TTS (Windows `System.Speech`, `say`, `espeak`).
- **Video**: Google Veo (`veo-2.0-generate-001`) über das AI SDK mit Polling; Startbild für Image-to-Video möglich.
- Zielordner: `media.outputDir` → sonst `./generated/` im Projekt → sonst `~/.openkot/media/`.

```json
{
  "media": {
    "imageProvider": "google",
    "ttsProvider": "openai",
    "ttsVoice": "nova",
    "videoProvider": "google",
    "outputDir": "./generated"
  }
}
```

`/media` zeigt die letzten Dateien (`[O]` öffnen, `[P]` abspielen, `[D]` aus der Liste) und die Settings (`[S]`, dann `←/→` zum Durchschalten). Unter `DIENSTE` steht `Media` mit den aktiven Backends, ffmpeg und Clipboard-Status.

## MCP-Server (Model Context Protocol)

openKot verbindet MCP-Server aus dem bekannten `mcpServers`-Schema – Configs von Claude Desktop, Cursor oder Blender-MCP lassen sich 1:1 übernehmen. Global: `~/.openkot/mcp.json`; projektlokal: `./.openkot/mcp.json` oder `./mcp.json` (bei gleichem Namen gewinnt das Projekt).

```json
{
  "mcpServers": {
    "blender": { "command": "uvx", "args": ["blender-mcp"], "enabled": true, "autoApprove": false },
    "web": {
      "type": "http",
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer ${MCP_TOKEN}" }
    }
  }
}
```

- Transports: `stdio` (`command`, `args`, `env`, `cwd`), `http` und `sse` (`url`, `headers`). `${VAR}` wird aus der Umgebung ersetzt.
- `enabled: false` schaltet einen Server aus, `autoApprove: true` überspringt die Bestätigung komplett.
- Verbinden läuft non-blocking im Hintergrund; ein Server, der nicht läuft (z. B. Blender noch geschlossen), blockiert die TUI nie. Fehlgeschlagene Server werden bis zu drei Mal mit Backoff neu versucht, `[R]` im Hub verbindet sofort neu.
- Tools heißen `mcp_<server>_<tool>` und landen automatisch im Toolset des Agenten – destruktive/externe Aufrufe fragen vorher nach, inklusive „Für diesen Server in dieser Session immer erlauben“.
- `/mcp` öffnet den Hub: `[Enter]` an/aus, `[R]` reconnect, `[T]` Tools, `[D]` löschen, `[E]` Config im Editor, `[P]` Presets (Blender, Filesystem, Fetch, Playwright, GitHub, Custom), `[B]` verbindet Blender direkt per `uvx blender-mcp` (sucht `uvx` im PATH und unter `%USERPROFILE%\.local\bin\uvx.exe` bzw. `%LOCALAPPDATA%\Programs\uv\uvx.exe`). Direkt gehen `/mcp list`, `/mcp reload`, `/mcp add <name> <command> [args…]` und `/mcp reconnect <name>`.
- Der Agent kann MCP-Server selbst einrichten: `configureMcpServer({name, command, args})` schreibt die Config, verbindet sofort und gibt die neuen Toolnamen zurück; `callMcpTool({name, input})` nutzt sie noch im selben Turn. Der System-Prompt nennt Config-Pfade und Vorgehen, damit „verbinde Blender“ ohne manuelles JSON funktioniert.
- Unter `DIENSTE` steht `MCP (1/2 · 12 Tools)` – gedimmt ohne Config, gold bei Verbindungsfehlern. Beim Beenden werden alle MCP-Clients und Child-Prozesse geschlossen (SIGINT/SIGTERM/exit).

## Zweistufige Memory- & Persona-Architektur: `~/.openkot/` + Projekt

Global (analog zu `~/.claude/` und `~/.codex/`):

```
~/.openkot/
  SOUL.md            # globale Identität, Tonfall & Verhaltensregeln
  MEMORY.md          # globales Langzeitwissen über User, Tech-Stack & Vorlieben
  config.json        # globale Einstellungen (Aussehen, Schreibstil, Gedächtnis …)
  projects/<slug>/   # pro Projekt isoliert: sessions/, MEMORY.md, CONTEXT.md
```

Der Projekt-Slug wird aus Ordnername + 8-Zeichen-Hash des absoluten Pfads gebildet (Windows case-insensitiv) – gleichnamige Projekte kollidieren nie. Alte `~/.config/openkot`- (und `openkumpel`/`codekumpel`-) Inhalte werden beim ersten Start verlustfrei übernommen.

Hierarchische Auflösung (unten nach oben):

1. `~/.openkot/SOUL.md` – globale Seele
2. `~/.openkot/MEMORY.md` – globales Gedächtnis (nur außerhalb von `project-only`)
3. `<projekt>/AGENTS.md` oder `<projekt>/.openkot/SOUL.md` – Projektregeln/Persona (Override-Marker `<!-- soul-mode: override -->` ersetzt die globale Seele)
4. `<projekt>/.openkot/MEMORY.md` bzw. `~/.openkot/projects/<slug>/MEMORY.md` – Projekt-Memories
5. `<projekt>/.openkot/CONTEXT.md` – aktueller Handoff-Stand

- **SOUL.md = wer du bist.** `/soul` zeigt die aktive Fassung, öffnet sie im Editor (`code` / `notepad` / `$EDITOR`) oder legt eine lokale an.
- **AGENTS.md = wie hier gearbeitet wird.** `AGENTS.md` oder `.kotrules` (Legacy `.kumpelrules` geht weiterhin) im Arbeitsverzeichnis und Repo-Root werden als technische Betriebsanleitung geladen.
- **MEMORY.md = was ok sich merkt.** Globales und Projekt-Gedächtnis werden je nach Scope geladen. Der Agent schreibt selbstständig hinein (`remember`-Tool) und bestätigt kurz mit `✓ Gemerkt (global/projekt): …`. `/memory` verwaltet die Einträge, `/remember <fakt>` ist der Schnellbefehl.
- **CONTEXT.md = wo wir stehen.** Persistenter Handoff: `.openkot/CONTEXT.md` vor Repo-Root, sonst Projekt-Store, im Home `~/.openkot/CONTEXT.md`. Das Agent-Tool `updateContext` pflegt ihn, `/context` zeigt/synct/resettet ihn.
- **Gedächtnis-Speicherort** (`Ctrl+P` → Automatik & Gedächtnis, oder `/memory ort …`): `Allgemein + Projekt` (Standard – gemeinsames Wissen plus Projektdetails), `Nur dieses Projekt` (komplett isoliert – die allgemeine MEMORY.md wird weder gelesen noch beschrieben) und `Nur Allgemein` (nur persönliches Wissen). Die Sidebar zeigt den aktiven Ort direkt, z. B. `Gedächtnis  Allgemein + Projekt · 4 Einträge`.
- **Projekt-Profil anlegen**: `/init` (oder `Ctrl+R` im Neuer-Tab-Dialog) legt `.openkot/SOUL.md` (ergänzend oder als Override) und `MEMORY.md` an – oder eine `AGENTS.md`.

Im System-Prompt landen sie getrennt: die Seele im `<soul>`-Block (Identität, Ton, Grenzen), die Projektregeln im `<operating-manual>`-Block (Architektur, Konventionen, Build/Test), das Gedächtnis im `<long-term-memory>`-Block und der Handoff im `<handoff-context>`-Block samt `<context-pflege>`-Regel. Unter `DIENSTE` in der Sidebar siehst du Soul, Agents, Memory und Context inklusive Eintrags-Zahl – der Context-Punkt ist gedimmt, solange kein Stand geladen ist.

## Projektstruktur

```
src/
  index.ts            # Commander-Setup; ohne Args → TUI
  agent/
    config.ts         # Provider/Modell/Keys aus File + Env, Config-Migration
    context.ts        # AGENTS.md / .kotrules laden
    system.ts         # Persönlichkeit + System-Prompt
    engine.ts         # ReAct-Loop (streamText) + AgentSession
    tools.ts          # readFile, writeFile, searchCode, gitInfo, runCommand
    diff.ts           # farbiger Unified-Diff
  commands/           # check, commit, clean, was-macht, config, setup, install-icon
  mcp/                # MCPManager, mcp.json-Config (stdio/http/sse), Presets
  media/              # Medien-Erkennung, Clipboard, ffmpeg, Vorschau, Analyse & Generierung
  tui/                # Vollbild-TUI, Screen/Renderer, Sidebar, Stats, Undo-Journal
  lib/                # git-Helfer, Prompts, UI/Brand, Banner (FIGlet)
assets/               # icon.png, icon.ico, banner.png
test/                 # Self-Tests mit Mock-Modell (npm test)
tools/make-assets.mjs # ASCII-Art → Banner/Icon/ICO
```

## Entwicklung

```sh
npm run dev -- check   # tsx, ohne Build
npm run build          # tsc → dist/
npm test               # Agent-Loop + Tools mit Mock-Modell, Sidebar/Stats-Checks
npm run test:e2e       # echte CLI im simulierten TTY (Start, Resize, Modals, Exit)
npm run audit:self     # Selbst-Audit: Emojis, Prozesse, Timer, UI-Sprache + E2E
npm run preview        # TUI-Frame ohne Terminal rendern (Layout anschauen)
npm run assets         # Banner, Icon und ICO neu generieren
```

Der E2E-Runner startet die gebaute CLI in einem simulierten TTY (ohne `node-pty`): Eine Preload-Datei setzt `isTTY`, Größe, Raw-Mode und eine Resize-Steuerung, ein virtueller ANSI-Screenbuffer wertet Cursor-Positionen, Clears und Zeilenbreiten aus. Geprüft werden Start-Layout, mehrfaches Resize (`80x24` ↔ `160x45` ↔ `100x30`), Modal-Flows (`Ctrl+P`, `Ctrl+T`, `Alt+M`, `/help`, `/ollama`), Stress-Flows (Tippen, mehrzeiliges Paste, Backspace, Cursor-Navigation, Tab-Wechsel mit gleichzeitigem Resize), ein simulierter Prompt-Turn (Spawn-Log: höchstens ein gecachter Subprozess, nie ungeschützt oder mit geerbter Konsole), ein kompletter Coding-Durchlauf mit lokalem Mock-Modell (Text-JSON-Tool-Call-Repair, `updatePlan`, `editFile`, Auto-Verify und `/undo`), unbehandelte Promise-Fehler, das Spawn-Diagnose-Log und ein deterministischer `Ctrl+C`-Exit. `npm run audit:self` scannt zusätzlich den Quelltext nach Emojis, direkten `child_process`-Imports, Timer-Handles ohne Cleanup, toten Importen und englischen Fachbegriffen.

Kindprozesse (Git, Ripgrep, Clipboard, `runCommand`, MCP …) starten ausschließlich über `src/lib/proc.ts` – dort ist unter Windows `windowsHide: true` gesetzt, damit keine leeren Konsolenfenster aufblitzen. CLI-Erkennung läuft ohne Subprozess über `PATH`/`PATHEXT` (`resolveOnPath`), Shell-Befehle starten explizit `cmd.exe` bzw. `/bin/sh` (ohne `shell`-Option), PowerShell-Aufrufe sind immer `-NoProfile -NonInteractive -WindowStyle Hidden`, und Hintergrundarbeit (`background: true`) darf gar keine Shell starten – GPU-Scans nutzen direkt `nvidia-smi`, MCP-`.cmd`-Shims werden auf ihr Node-Skript (`node <cli.js>`) aufgelöst. Beim CLI-Start patcht `procHook.ts` zusätzlich `child_process` global (auch für Pakete aus `node_modules`): `windowsHide`, keine Shell, keine geerbten stdio-Handles, kein `detached` – bis hinunter zu `ChildProcess.prototype.spawn`, damit auch schon vorher gebundene ESM-/CJS-Importe erfasst werden – und protokolliert jeden Start in `~/.openkot/spawn-debug.log` (max. 200 Zeilen), damit im Zweifel sofort sichtbar ist, welches Binary gestartet wurde. Git-Abfragen sind 10 s gecacht (Invalidierung nach Schreibaktionen), MCP-Server werden einmal beim Start verbunden und beim Turn nicht neu gestartet. Tests im Sidebar-Suite stellen sicher, dass kein Modul `node:child_process`/`cross-spawn` direkt importiert und keine dieser Regeln verletzt wird.

## Lizenz

[MIT](LICENSE) – mach was draus, aber behalt den Copyright-Hinweis.
