import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ChildProcess } from "node:child_process";
import { spawn, resolveOnPath, spawnSync } from "../../src/lib/proc.js";
import { MINI_MCP_SERVER_SCRIPT } from "../helpers/miniMcpServer.js";
import { VirtualScreen } from "./virtualScreen.js";

/**
 * E2E-Test der echten gebauten CLI in einem simulierten TTY (ohne node-pty):
 * Die Preload-Datei faked isTTY, Größe und Raw-Mode; ein virtueller
 * ANSI-Screenbuffer wertet die Ausgabe aus. Läuft über `npm run test:e2e`.
 */

let checks = 0;
function check(condition: boolean, label: string): void {
  assert.ok(condition, label);
  checks++;
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const entry = join(root, "dist", "index.js");
const preload = join(root, "test", "e2e", "tty-preload.cjs");

interface Harness {
  child: ChildProcess;
  screen: VirtualScreen;
  home: string;
  /** Arbeitsordner des gestarteten Prozesses (für Datei-Prüfungen). */
  work: string;
  output(): string;
  send(text: string): void;
  resize(columns: number, rows: number): void;
  waitFor(predicate: () => boolean, label: string, timeoutMs?: number): Promise<void>;
  waitExit(timeoutMs?: number): Promise<number | null>;
  cleanup(): void;
}

function launch(
  columns = 80,
  rows = 24,
  options: {
    mcp?: boolean;
    noConfig?: boolean;
    /** Base-URL eines Mock-Ollama-Servers – dann startet ok mit Provider ollama. */
    ollamaMock?: string;
    /** Zusätzliche Felder für die config.json (z. B. Smart-Dual-Slots). */
    config?: Record<string, unknown>;
    /** Zusätzliche PATH-Einträge für den gestarteten Prozess (z. B. Git). */
    extraPath?: string[];
    /** Zusätzliche Umgebungsvariablen (überschreiben die Test-Defaults). */
    extraEnv?: Record<string, string>;
    /** Dateien vor dem Start in den Arbeitsordner legen. */
    prepare?: (work: string) => void;
  } = {},
): Harness {
  const home = mkdtempSync(join(tmpdir(), "ok-e2e-home-"));
  const work = mkdtempSync(join(tmpdir(), "ok-e2e-work-"));
  options.prepare?.(work);
  const resizeFile = join(home, "resize.txt");
  writeFileSync(resizeFile, "");
  // Stiller Resize: nur columns/rows ändern, kein resize-Event (Windows Terminal).
  const silentResizeFile = join(home, "silent-resize.txt");
  writeFileSync(silentResizeFile, "");
  mkdirSync(join(home, ".openkot"), { recursive: true });
  // Dummy-Provider: kein Netzwerk beim Start, kein Setup-Assistent.
  // Ollama zeigt auf einen toten Port, damit /ollama deterministisch testet.
  // noConfig startet wie eine frische Installation (Erststart-Assistent).
  if (!options.noConfig) {
    writeFileSync(
      join(home, ".openkot", "config.json"),
      JSON.stringify({
        provider: options.ollamaMock ? "ollama" : "openai",
        model: options.ollamaMock ? "mock-coder:7b" : "gpt-4o-mini",
        providers: {
          openai: { apiKey: "sk-e2e", baseURL: "http://127.0.0.1:9" },
          ollama: { baseURL: options.ollamaMock ?? "http://127.0.0.1:9" },
        },
        ...(options.config ?? {}),
      }),
    );
  }
  if (options.mcp) {
    // Echter Mini-MCP-Server über stdio: Handshake, Tools und stabile Pipes.
    const serverPath = join(home, ".openkot", "mini-mcp.mjs");
    writeFileSync(serverPath, MINI_MCP_SERVER_SCRIPT);
    writeFileSync(
      join(home, ".openkot", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          "e2e-test": {
            command: process.execPath,
            args: [serverPath],
            enabled: true,
          },
        },
      }),
    );
  }

  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(OPENAI|ANTHROPIC|GOOGLE|GEMINI|GROQ|OPENROUTER|OPENCODE)_API_KEY$/i.test(key)) delete env[key];
  }
  env.USERPROFILE = home;
  env.HOME = home;
  env.NODE_OPTIONS = `--require ${preload}`;
  env.OPENKOT_E2E_COLUMNS = String(columns);
  env.OPENKOT_E2E_ROWS = String(rows);
  env.OPENKOT_E2E_RESIZE_FILE = resizeFile;
  env.OPENKOT_E2E_SILENT_RESIZE_FILE = silentResizeFile;
  // Ollama deterministisch ins Leere zeigen (kein echter Server im Test) –
  // außer ein Mock-Server wurde gestartet.
  env.OLLAMA_BASE_URL = options.ollamaMock ?? "http://127.0.0.1:9";
  // Kein echter Registry-Aufruf im Test – Szenarien mit Update-Hinweis
  // setzen OPENKOT_UPDATE_URL auf einen Mock und OPENKOT_NO_UPDATE_CHECK=0.
  env.OPENKOT_NO_UPDATE_CHECK = "1";
  Object.assign(env, options.extraEnv ?? {});
  // Unbehandelte Promise-Fehler sammelt die Preload-Datei hier.
  const rejectionFile = join(home, "rejections.txt");
  writeFileSync(rejectionFile, "");
  env.OPENKOT_E2E_REJECTION_FILE = rejectionFile;
  // Minimaler PATH: kein Ollama/Git, damit der Test nichts Echtes startet.
  env.PATH = [
    ...(options.extraPath ?? []),
    dirname(process.execPath),
    `${process.env.SystemRoot ?? "C:\\Windows"}\\System32`,
  ].join(delimiter);

  const child = spawn(process.execPath, [entry], {
    cwd: work,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const screen = new VirtualScreen(columns, rows);
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    stdout += text;
    screen.feed(text);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });

  const failedScreens = (): string => `\n--- Screen ---\n${screen.text}\n--- stderr ---\n${stderr}`;

  return {
    child,
    screen,
    home,
    work,
    output: () => stdout + stderr,
    send: (text) => child.stdin?.write(text),
    resize: (nextColumns, nextRows) => {
      screen.resize(nextColumns, nextRows);
      writeFileSync(resizeFile, `${nextColumns}x${nextRows}`);
    },
    waitFor: async (predicate, label, timeoutMs = 10_000) => {
      const started = Date.now();
      while (!predicate()) {
        if (Date.now() - started > timeoutMs) throw new Error(`Timeout: ${label}${failedScreens()}`);
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
      }
    },
    waitExit: (timeoutMs = 5000) =>
      new Promise((resolvePromise) => {
        if (child.exitCode !== null) return resolvePromise(child.exitCode);
        const timer = setTimeout(() => {
          child.kill();
          resolvePromise(null);
        }, timeoutMs);
        child.once("exit", (code) => {
          clearTimeout(timer);
          resolvePromise(code);
        });
      }),
    cleanup: () => {
      if (child.exitCode === null) child.kill();
      for (const dir of [home, work]) {
        try {
          // Windows gibt Handles manchmal erst kurz nach dem Exit frei.
          rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
        } catch {
          // Temp-Ordner bleibt im schlimmsten Fall liegen – kein Testfehler.
        }
      }
    },
  };
}

interface MockOllama {
  url: string;
  /** Wie oft das Modell befragt wurde (Chat-Requests). */
  chatCalls: () => number;
  /** Welche Modelle per /api/chat angefragt wurden (in Reihenfolge). */
  chatModels: () => string[];
  /** Rohe /api/chat-Requests (JSON) – zeigt, was im Prompt ankam. */
  prompts: () => string[];
  /** /api/generate-Aufrufe (Vorladen/Entladen) mit Modell und keep_alive. */
  generateCalls: () => Array<{ model?: string; keepAlive?: unknown }>;
  /** Geladene Modelle für die nächste /api/ps-Antwort setzen. */
  setRunning: (models: string[]) => void;
  close: () => Promise<void>;
}

/**
 * Mini-Ollama als lokaler HTTP-Server für einen kompletten, deterministischen
 * Coding-Durchlauf: Das "Modell" schreibt seinen ersten Tool-Aufruf als
 * JSON-Block in den Text (updatePlan + editFile) und antwortet danach fertig.
 * Alle anderen Endpunkte (/api/tags, /api/ps, /api/show) sind belegt.
 */
function startMockOllama(): Promise<MockOllama> {
  let chatCalls = 0;
  const chatModels: string[] = [];
  const prompts: string[] = [];
  const generateCalls: Array<{ model?: string; keepAlive?: unknown }> = [];
  let running: string[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      let body: { model?: string; keep_alive?: unknown; messages?: Array<{ role?: string; content?: unknown }> } = {};
      try {
        body = chunks.length > 0 ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as typeof body) : {};
      } catch {
        body = {};
      }
      const json = (payload: unknown): void => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(payload));
      };
      if (request.url === "/api/tags") {
        return json({
          models: [
            { name: "mock-coder:7b", size: 1 },
            { name: "mock-planner:3b", size: 1 },
          ],
        });
      }
      if (request.url === "/api/ps") {
        return json({ models: running.map((name) => ({ name, size: 1, size_vram: 1 })) });
      }
      if (request.url === "/api/show") return json({ details: { family: "qwen2", parameter_size: "7B" } });
      if (request.url === "/api/generate") {
        generateCalls.push({ model: body.model, keepAlive: body.keep_alive });
        return json({});
      }
      if (request.url === "/api/chat") {
        chatCalls++;
        chatModels.push(body.model ?? "");
        prompts.push(JSON.stringify(body));
        const messages = body.messages ?? [];
        const lastUserIndex = messages.findLastIndex((message) => message.role === "user");
        const lastUser = messages[lastUserIndex];
        const userText = typeof lastUser?.content === "string" ? lastUser.content : "";
        const sinceLastUser = JSON.stringify(messages.slice(Math.max(0, lastUserIndex)));
        const answer = (content: string): void => {
          response.writeHead(200, { "content-type": "application/x-ndjson" });
          response.write(`${JSON.stringify({ message: { role: "assistant", content }, done: false })}\n`);
          response.end(`${JSON.stringify({ done: true, done_reason: "stop", prompt_eval_count: 10, eval_count: 5 })}\n`);
        };
        // Einfache Textaufträge (Begrüßung, Commit-Message) ohne Tool-Loop beantworten.
        // Wichtig: nicht auf "commit" allein matchen – der Git-Status im
        // Auto-Kontext enthält "No commits yet".
        const commitPrompt = /conventional[- ]commit[- ]message/i.test(userText);
        if (/hallo/i.test(userText) || commitPrompt) {
          return answer(commitPrompt ? "feat(e2e): Commit aus dem Smart-Git-Assistenten" : "Hallo! Kurz und knapp.");
        }
        // Planer-Modell: schlichte Textantwort – kein Tool-Loop nötig.
        if (body.model === "mock-planner:3b") return answer("Plan: erst lesen, dann ändern.");
        // Projekt-Symbol finden: einmal findSymbol, danach die Antwort.
        if (/finde|symbol/i.test(userText)) {
          return answer(
            sinceLastUser.includes("findSymbol")
              ? "Gefunden: add in app.ts."
              : [
                  "Ich suche das Symbol.",
                  "```json",
                  JSON.stringify([{ name: "findSymbol", arguments: { query: "add" } }]),
                  "```",
                ].join("\n"),
          );
        }
        // Rückfrage-Karte: askUser-Tool-Call, danach die Bestätigung.
        if (/frag/i.test(userText)) {
          return answer(
            sinceLastUser.includes("askUser")
              ? "Danke für die Antwort."
              : [
                  "Ich frage kurz nach.",
                  "```json",
                  JSON.stringify([
                    {
                      name: "askUser",
                      arguments: {
                        questions: [{ question: "Welche Sprache?", options: ["Deutsch", "Englisch"] }],
                        allowCustom: false,
                      },
                    },
                  ]),
                  "```",
                ].join("\n"),
          );
        }
        // Datei schreiben: relativer Pfad wird gegen das Tab-cwd aufgelöst.
        if (/schreibe|write/i.test(userText)) {
          return answer(
            sinceLastUser.includes("writeFile")
              ? "Fertig: hello.txt ist geschrieben."
              : [
                  "Ich schreibe die Datei.",
                  "```json",
                  JSON.stringify([{ name: "writeFile", arguments: { path: "hello.txt", content: "hallo von tab 2\n" } }]),
                  "```",
                ].join("\n"),
          );
        }
        // Datei bearbeiten: Text-JSON-Tool-Call (wird vom Repair zu echten Calls).
        if (/bearbeite|edit/i.test(userText)) {
          return answer(
            sinceLastUser.includes("editFile")
              ? "Fertig 🌭: app.ts ist bearbeitet – schön für äöü ß."
              : [
                  "Ich plane kurz und bearbeite dann die Datei. Fang an:",
                  "```json",
                  JSON.stringify([
                    { name: "updatePlan", arguments: { tasks: [{ title: "app.ts bearbeiten", status: "active" }] } },
                    { name: "editFile", arguments: { path: "app.ts", oldText: "const a = 1;", newText: "const a = 2;" } },
                  ]),
                  "```",
                ].join("\n"),
          );
        }
        return answer("Kurz.");
      }
      json({});
    });
  });
  return new Promise((resolvePromise) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolvePromise({
        url: `http://127.0.0.1:${port}`,
        chatCalls: () => chatCalls,
        chatModels: () => chatModels,
        prompts: () => prompts,
        generateCalls: () => generateCalls,
        setRunning: (models) => {
          running = models;
        },
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

interface MockRegistry {
  /** Vollständige URL für OPENKOT_UPDATE_URL. */
  url: string;
  requests: () => number;
  close: () => Promise<void>;
}

/** Mini-npm-Registry: meldet für jede Anfrage die angegebene Version. */
function startMockRegistry(version: string): Promise<MockRegistry> {
  let requests = 0;
  const server = createServer((_request, response) => {
    requests++;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ name: "openkot", version }));
  });
  return new Promise((resolvePromise) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolvePromise({
        url: `http://127.0.0.1:${port}/openkot/latest`,
        requests: () => requests,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

if (!existsSync(entry)) {
  console.error(`Fehlt: ${entry} – bitte zuerst "npm run build" ausführen.`);
  process.exit(1);
}

const startupStarted = Date.now();
const harness = launch(80, 24, { mcp: true });
try {
  // a) Start: alle Bereiche gerendert, nichts breiter als columns.
  await harness.waitFor(() => harness.screen.text.includes("Frage, Aufgabe"), "Startscreen gerendert", 15_000);
  const startupMs = Date.now() - startupStarted;
  console.log(`  Startzeit bis zum ersten Frame: ${startupMs} ms`);
  check(startupMs < 10_000, `CLI startet zügig (${startupMs} ms)`);
  check(harness.screen.text.includes("Build Mode"), "Mode-Pill ist gerendert");
  check(harness.screen.lines.every((line) => line.length === 80), "Jede Zeile ist exakt 80 Zeichen breit");
  check(harness.screen.overflow === 0, "Nichts wird über die Terminalbreite hinaus geschrieben");
  check(harness.output().includes("\x1b[?1049h"), "TUI betritt den Alternate Screen Buffer");
  check(harness.output().includes("\x1b[24;1H"), "Die unterste Zeile (24) wird beschrieben");

  // b) Resize-Stress: 80x24 -> 160x45 -> 100x30 -> 80x24.
  for (const [columns, rows] of [
    [160, 45],
    [100, 30],
    [80, 24],
  ] as const) {
    harness.resize(columns, rows);
    await harness.waitFor(
      () => harness.screen.lines.every((line) => line.length === columns) && harness.screen.text.includes("Frage, Aufgabe"),
      `Render nach Resize ${columns}x${rows}`,
      6000,
    );
    harness.screen.resetOverflow();
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
    check(harness.screen.overflow === 0, `Keine alten Zeichen nach Resize ${columns}x${rows}`);
  }
  check(harness.output().includes("\x1b[2J\x1b[3J\x1b[H"), "Resize leert Bildschirm und Scrollback");
  check(harness.output().includes("\x1b[45;1H"), "Nach dem Resize wird auch die neue unterste Zeile (45) beschrieben");

  // b2) Stiller Resize wie beim Maximieren unter Windows Terminal: columns/rows
  //     ändern sich OHNE resize-Event – der Watchdog muss das Layout trotzdem
  //     innerhalb eines Ticks komplett auf die neue Größe ziehen. Mehrere
  //     Wechsel direkt hintereinander und ein kurzes Zeitlimit stellen sicher,
  //     dass nicht ein zufälliger Hintergrund-Refresh den Test besteht.
  {
    const silentResize = async (columns: number, rows: number): Promise<void> => {
      harness.screen.resize(columns, rows);
      writeFileSync(join(harness.home, "silent-resize.txt"), `${columns}x${rows}`);
      const before = harness.output().length;
      await harness.waitFor(
        () =>
          harness.screen.text.includes("Frage, Aufgabe") &&
          harness.screen.lines.every((line) => line.length === columns),
        `Stiller Resize ${columns}x${rows} wird ohne Event übernommen`,
        1500,
      );
      check(
        harness.output().slice(before).includes(`\x1b[${rows};1H`),
        `Stiller Resize ${columns}x${rows}: unterste Zeile wird neu beschrieben`,
      );
      check(
        harness.output().slice(before).includes("\x1b[2J\x1b[3J\x1b[H"),
        `Stiller Resize ${columns}x${rows}: Bildschirm wird vor dem Reflow geleert`,
      );
    };
    for (const [columns, rows] of [
      [100, 30],
      [80, 24],
      [120, 32],
      [80, 24],
    ] as const) {
      await silentResize(columns, rows);
    }
  }

  // c) Tasten- und Modal-Flows.
  harness.send("/help\r");
  await harness.waitFor(() => harness.screen.text.includes("/exit"), "/help ausführen");
  check(harness.screen.text.includes("[Markieren: AUS]"), "Fußzeile ist im Chat-Modus gerendert");

  // Sidebar erscheint im Chat-Modus ab 100 Spalten (Live-Resize).
  harness.resize(160, 45);
  await harness.waitFor(() => harness.screen.text.includes("KONTEXT"), "Sidebar erscheint bei 160x45", 6000);
  harness.resize(80, 24);
  await harness.waitFor(() => harness.screen.lines.every((line) => line.length === 80), "Zurück auf 80x24", 6000);

  harness.send("\x10"); // Ctrl+P
  await harness.waitFor(() => harness.screen.text.includes("EINSTELLUNGEN"), "Einstellungen öffnen");
  harness.send("\x1b");
  await harness.waitFor(() => !harness.screen.text.includes("EINSTELLUNGEN"), "Einstellungen schließen");

  harness.send("\x14"); // Ctrl+T
  await harness.waitFor(() => harness.screen.text.includes("NEUER TAB"), "Neuer-Tab-Dialog öffnen");
  harness.send("\x1b");
  await harness.waitFor(() => !harness.screen.text.includes("NEUER TAB"), "Neuer-Tab-Dialog schließen");

  harness.send("\x1bm"); // Alt+M
  await harness.waitFor(() => harness.screen.text.includes("Plan Mode"), "Plan Mode umschalten");
  harness.send("\x1bm");
  await harness.waitFor(() => harness.screen.text.includes("Build Mode"), "Zurück zu Build Mode");

  harness.send("/ollama\r");
  await harness.waitFor(() => harness.screen.text.includes("Ollama nicht erreichbar"), "/ollama ohne Server meldet sauber");
  check(harness.child.exitCode === null, "Kein Crash durch /ollama");

  // /diff läuft deterministisch: im Testordner ohne Git-Repo klare Meldung.
  harness.send("/diff\r");
  await harness.waitFor(() => harness.screen.text.includes("Kein Git-Repo"), "/diff meldet sauber ohne Repo", 6000);

  // c2) Stress: Tippen, mehrzeiliges Paste, Backspace, Cursor-Navigation.
  harness.send("Hallo Welt");
  await harness.waitFor(() => harness.screen.text.includes("Hallo Welt"), "Tippen erscheint in der Eingabe");
  harness.send("\x1b[D\x1b[D");
  harness.send("!");
  await harness.waitFor(
    () => harness.screen.text.includes("Hallo We!lt"),
    "Cursor-Navigation fügt an der richtigen Stelle ein",
  );
  harness.send("\x7f\x7f");
  await harness.waitFor(() => !harness.screen.text.includes("Hallo We!lt"), "Backspace löscht Zeichen");
  harness.send("\x1b[200~const a = 1;\nconst b = 2;\x1b[201~");
  await harness.waitFor(
    () => harness.screen.text.includes("const a = 1;") && harness.screen.text.includes("const b = 2;"),
    "Mehrzeiliges Paste landet in der Eingabe",
  );
  harness.send("\x03"); // leert die Eingabe (Text vorhanden -> kein Exit)
  await harness.waitFor(() => !harness.screen.text.includes("const a = 1;"), "Ctrl+C leert die Eingabe");

  // c3) Tabs umschalten und gleichzeitig das Fenster ändern.
  harness.send("\x14"); // Ctrl+T
  await harness.waitFor(() => harness.screen.text.includes("NEUER TAB"), "Neuer-Tab-Dialog");
  harness.send("\r");
  await harness.waitFor(() => !harness.screen.text.includes("NEUER TAB"), "Zweiter Tab angelegt");
  harness.resize(120, 30);
  harness.send("\x1b1"); // Alt+1
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 200));
  harness.send("\x1b2"); // Alt+2
  harness.resize(80, 24);
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 300));
  harness.send("\x17"); // Ctrl+W schließt den aktiven Tab
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 300));
  check(harness.child.exitCode === null, "Tab- und Resize-Flows laufen ohne Crash");
  // Nach dem letzten Resize erst einschwingen lassen, dann Überläufe prüfen
  // (kurz nach dem Resize darf noch ein Frame in alter Breite unterwegs sein).
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
  harness.screen.resetOverflow();
  harness.send("\x1b[D\x1b[C"); // harmlose Bewegung erzwingt einen frischen Frame
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
  check(harness.screen.overflow === 0, "Keine Schreibvorgänge über die Terminalbreite nach den Stress-Flows");
  const borderline = readFileSync(join(harness.home, "rejections.txt"), "utf8").trim();
  check(borderline === "", `Keine unbehandelten Promise-Fehler: ${borderline.slice(0, 120)}`);

  // d) Subprozess-Check: simulierter Prompt-Turn + Spawn-Diagnose.
  const logPath = join(harness.home, ".openkot", "spawn-debug.log");
  const logLines = (): string[] =>
    existsSync(logPath) ? readFileSync(logPath, "utf8").trim().split(/\r?\n/).filter(Boolean) : [];
  const mcpLines = (): number => logLines().filter((line) => line.includes("mini-mcp.mjs")).length;
  // MCP-Server wird EINMAL beim Start verbunden, nicht bei jedem Turn.
  await harness.waitFor(() => mcpLines() >= 1, "MCP-Server wird beim Start gestartet", 8000);
  // Echter Handshake über stdio-Pipes: der Server erscheint verbunden im Hub.
  harness.send("/mcp\r");
  await harness.waitFor(() => harness.screen.text.includes("MCP-HUB"), "/mcp öffnet den Hub", 8000);
  await harness.waitFor(() => harness.screen.text.includes("1/1 verbunden"), "MCP-Server ist im Hub verbunden", 10_000);
  harness.send("\x1b");
  await harness.waitFor(() => !harness.screen.text.includes("MCP-HUB"), "MCP-Hub schließt", 8000);
  const mcpBefore = mcpLines();
  const beforeTurn = logLines().length;
  harness.send("Prüfe kurz das Projekt\r");
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 2500));
  check(harness.child.exitCode === null, "Prompt-Turn läuft ohne Crash");
  const lines = logLines();
  const newLines = Math.max(0, lines.length - beforeTurn);
  check(mcpLines() === mcpBefore, "MCP-Server wird beim Turn-Start nicht neu gestartet");
  check(newLines <= 1, `Turn-Start startet höchstens einen Subprozess (war: ${newLines})`);
  check(lines.every((line) => !line.includes("hide=aus")), "Kein Subprozess startet ohne windowsHide");
  check(lines.every((line) => !line.includes("stdio=inherit")), "Kein Subprozess erbt die Konsole");

  // e) Deterministisches Beenden: laufenden Turn ggf. abbrechen, dann beenden.
  harness.send("\x03");
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 300));
  const started = Date.now();
  harness.send("\x03");
  const code = await harness.waitExit(5000);
  const elapsed = Date.now() - started;
  check(code === 0, "Ctrl+C beendet mit Exit-Code 0");
  check(elapsed < 1000, "Beenden dauert unter 1000 ms");
  check(harness.output().includes("\x1b[?1049l"), "Alternate Screen wird verlassen");
  check(harness.output().includes("\x1b[?25h"), "Cursor wird wieder sichtbar");
} finally {
  harness.cleanup();
}

// g) Erststart ohne config.json: Willkommens-Karte und Slash-Menü.
const fresh = launch(80, 24, { noConfig: true });
try {
  await fresh.waitFor(() => fresh.screen.text.includes("WILLKOMMEN"), "Erststart-Assistent erscheint", 15_000);
  fresh.send("\x1b");
  await fresh.waitFor(() => !fresh.screen.text.includes("WILLKOMMEN"), "Assistent lässt sich überspringen", 8000);
  fresh.send("/pl");
  await fresh.waitFor(
    () => fresh.screen.text.includes("/plan") && fresh.screen.text.includes("nur analysieren"),
    "Slash-Menü zeigt Befehle mit Erklärung",
    6000,
  );
  fresh.send("\x7f\x7f\x7f"); // "/pl" löschen
  fresh.send("/plan\r");
  await fresh.waitFor(() => fresh.screen.text.includes("Plan Mode"), "/plan schaltet in den Plan Mode", 6000);
  fresh.send("/build\r");
  await fresh.waitFor(() => fresh.screen.text.includes("Build Mode"), "/build schaltet zurück", 6000);
  fresh.send("@");
  await fresh.waitFor(() => fresh.screen.text.includes("@diff"), "@-Menü zeigt Kontext-Vorschläge", 6000);
  fresh.send("\x1b");
  // Mehrfach Ctrl+C: erst Eingabe leeren, dann beenden (robust gegen Restzustand).
  for (let i = 0; i < 5 && fresh.child.exitCode === null; i++) {
    fresh.send("\x03");
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 200));
  }
  check((await fresh.waitExit(5000)) === 0, "Erststart-Flow endet sauber");
} finally {
  fresh.cleanup();
}

// g2) /effort: Stufen direkt setzen, Auswahlkarte per Ziffer bedienen, Config prüfen.
{
  const effort = launch(100, 30, { config: { think: false, model: "qwen3:8b" } });
  try {
    await effort.waitFor(() => effort.screen.text.includes("Frage, Aufgabe"), "Effort-Chat startet", 15_000);
    const storedEffort = (): string | undefined => {
      try {
        const raw = JSON.parse(readFileSync(join(effort.home, ".openkot", "config.json"), "utf8")) as {
          effort?: string;
        };
        return raw.effort;
      } catch {
        return undefined;
      }
    };
    const storedThink = (): boolean | undefined => {
      try {
        const raw = JSON.parse(readFileSync(join(effort.home, ".openkot", "config.json"), "utf8")) as {
          think?: boolean;
        };
        return raw.think;
      } catch {
        return undefined;
      }
    };
    effort.send("/effort low\r");
    await effort.waitFor(
      () => effort.screen.text.includes("Denktiefe gesetzt: Schnell (low)"),
      "/effort low bestätigt",
      8000,
    );
    check(storedEffort() === "low", "/effort low speichert die Stufe in der Config");
    check(storedThink() === false, "/effort low schaltet Think in der Config ab");

    effort.send("/effort high\r");
    await effort.waitFor(
      () => effort.screen.text.includes("Denktiefe gesetzt: Gründlich (high)"),
      "/effort high bestätigt",
      8000,
    );
    check(storedEffort() === "high", "/effort high speichert die Stufe");
    check(storedThink() === true, "/effort high aktiviert Think bei Reasoning-Modellen (auch nach think:false)");

    effort.send("/effort\r");
    await effort.waitFor(
      () => effort.screen.text.includes("DENKTIEFE") && effort.screen.text.includes("Maximum (max)"),
      "/effort öffnet die Auswahlkarte",
      8000,
    );
    effort.send("4");
    await effort.waitFor(
      () => effort.screen.text.includes("Denktiefe gesetzt: Maximum (max)"),
      "Ziffer 4 wählt Maximum",
      8000,
    );
    check(storedEffort() === "max", "/effort-Auswahl speichert Maximum");

    // Pfeiltasten + Enter: zurück auf Ausgewogen.
    effort.send("/effort\r");
    await effort.waitFor(() => effort.screen.text.includes("DENKTIEFE"), "Auswahlkarte erneut offen", 8000);
    effort.send("\x1b[A\x1b[A");
    effort.send("\r");
    await effort.waitFor(
      () => effort.screen.text.includes("Denktiefe gesetzt: Ausgewogen (medium)"),
      "Pfeile + Enter wählen Ausgewogen",
      8000,
    );
    check(storedEffort() === "medium", "Auswahlkarte schreibt die gewählte Stufe");

    for (let i = 0; i < 5 && effort.child.exitCode === null; i++) {
      effort.send("\x03");
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 200));
    }
    check((await effort.waitExit(5000)) === 0, "Effort-Flow endet sauber");
  } finally {
    effort.cleanup();
  }
}

// h) Kompletter Nutzer-Durchlauf mit lokalem Mock-Modell: Text-JSON-Tool-Call
//    wird repariert, das Projekt-Symbol gefunden, die Datei geändert (Live-Diff),
//    Auto-Verify geprüft, /undo zurückgesetzt, erneut editiert, /commit
//    ausgeführt und die Sitzung per /resume wiederhergestellt.
const mock = await startMockOllama();
const codingGit = resolveOnPath("git");
const coding = launch(100, 30, {
  ollamaMock: mock.url,
  extraPath: codingGit ? [dirname(codingGit)] : [],
  prepare: (work) => {
    writeFileSync(join(work, "app.ts"), "const a = 1;\n\nexport function add(x: number, y: number) {\n  return x + y;\n}\n");
    writeFileSync(
      join(work, "package.json"),
      JSON.stringify({ name: "e2e-projekt", scripts: { test: 'node -e "process.exit(0)"' } }),
    );
    if (!codingGit) return;
    const git = (args: string[]): void => {
      spawnSync(codingGit, args, { cwd: work, stdio: "ignore" });
    };
    git(["init", "-q"]);
    git(["config", "user.name", "E2E Test"]);
    git(["config", "user.email", "e2e@example.test"]);
    // Langer Branch-Name für den Footer-Überlappungstest.
    git(["checkout", "-q", "-b", "feature/sehr-langer-branch-name-fuer-den-footer"]);
  },
});
try {
  await coding.waitFor(() => coding.screen.text.includes("Frage, Aufgabe"), "Coding-Chat startet", 15_000);
  // Projekt-Symbol über den nativen Index finden (findSymbol-Tool).
  coding.send("Bitte finde das Symbol add\r");
  await coding.waitFor(() => coding.screen.text.includes("findSymbol"), "Mock-Modell ruft findSymbol auf", 15_000);

  // Footer-Überlappung: langer Branch + Sidebar dürfen die Pills nicht verdrängen.
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 300));
  coding.screen.resetOverflow();
  coding.send("\x1b[D\x1b[C"); // harmlose Bewegung erzwingt einen frischen Frame
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
  check(coding.screen.overflow === 0, "Footer mit langem Branch läuft nicht über");
  check(coding.screen.text.includes("[Markieren: AUS]"), "Markieren-Pill bleibt im Footer sichtbar");

  // Mehrstufige Rückfrage-Karte (askUser) erscheint und wird beantwortet.
  coding.send("Bitte frag mich nach der Sprache\r");
  await coding.waitFor(
    () => coding.screen.text.includes("Welche Sprache?") && coding.screen.text.includes("Überspringen"),
    "Rückfrage-Karte erscheint",
    15_000,
  );
  coding.send("\r");
  await coding.waitFor(
    () => coding.screen.text.includes("Danke für die Antwort"),
    "Antwort geht zurück ans Modell",
    15_000,
  );

  // Plan Mode mit fertigem Plan: [Plan umsetzen] setzt ihn per Klick im Build Mode um.
  coding.send("/plan\r");
  await coding.waitFor(() => coding.screen.text.includes("Plan Mode"), "/plan schaltet den Plan Mode", 8000);
  coding.send("Wie ist der Stand?\r");
  await coding.waitFor(() => coding.screen.text.includes("Plan umsetzen"), "Pill [Plan umsetzen] erscheint", 15_000);
  const pillRow = coding.screen.lines.findIndex((line) => line.includes("Plan umsetzen"));
  if (pillRow >= 0) {
    const pillColumn = coding.screen.lines[pillRow].indexOf("Plan umsetzen");
    // Linksklick (SGR-Maus) mitten auf die Pill.
    coding.send(`\x1b[<0;${pillColumn + 2};${pillRow + 1}M\x1b[<0;${pillColumn + 2};${pillRow + 1}m`);
  }
  await coding.waitFor(
    () => coding.screen.text.includes("Setze diesen Plan um"),
    "Klick auf [Plan umsetzen] startet den Plan im Build Mode",
    8000,
  );
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 700));

  // @-Datei-Erwähnung: Tab übernimmt den Pfad, der Inhalt landet im Prompt.
  const promptCountBefore = mock.prompts().length;
  coding.send("@app");
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 400));
  coding.send("\t");
  await coding.waitFor(() => coding.screen.text.includes("@app.ts"), "Tab übernimmt app.ts", 8000);
  coding.send(" Bitte bearbeite app.ts\r");
  await coding.waitFor(
    () => mock.prompts().slice(promptCountBefore).some((prompt) => prompt.includes("export function add")),
    "@-Datei landet als Kontext im Prompt",
    15_000,
  );
  await coding.waitFor(
    () => readFileSync(join(coding.work, "app.ts"), "utf8").includes("const a = 2;"),
    "Mock-Modell bearbeitet app.ts über den Text-Tool-Call",
    15_000,
  );
  await coding.waitFor(() => coding.screen.text.includes("app.ts bearbeiten"), "updatePlan füllt die Task-Liste", 8000);
  // Live-Diff unter der Tool-Karte: alte Zeile rot, neue Zeile grün.
  await coding.waitFor(
    () => coding.screen.text.includes("- const a = 1;") && coding.screen.text.includes("+ const a = 2;"),
    "Live-Diff zeigt die Änderung",
    8000,
  );
  // Text vor und nach dem Tool-Call bleibt getrennt, Emojis sind gefiltert.
  check(!coding.screen.text.includes("Fang an:Fertig"), "Text vor und nach dem Tool klebt nicht zusammen");
  check(coding.screen.text.includes("Fang an:"), "Text vor dem Tool-Call ist sichtbar");
  check(!coding.screen.text.includes("🌭"), "Emoji aus der Modell-Antwort wird gefiltert");
  const codingSpawnLog = join(coding.home, ".openkot", "spawn-debug.log");
  await coding.waitFor(
    () => existsSync(codingSpawnLog) && readFileSync(codingSpawnLog, "utf8").includes("npm test"),
    "Auto-Verify führt die Projekt-Tests aus",
    15_000,
  );
  // Auf das Ende des Verify-Laufs warten, bevor /undo den Turn abbaut.
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 1200));

  // [Kopieren]-Pill: der echte Nachrichtentext landet in der Zwischenablage.
  if (process.platform === "win32") {
    const copyRow = coding.screen.lines.findLastIndex((line) => line.includes("[Kopieren]"));
    check(copyRow >= 0, "Antwort-Pills sind gerendert");
    if (copyRow >= 0) {
      const copyColumn = coding.screen.lines[copyRow].indexOf("Kopieren");
      // Linksklick (SGR-Maus) mitten auf die Pill.
      coding.send(`\x1b[<0;${copyColumn + 2};${copyRow + 1}M\x1b[<0;${copyColumn + 2};${copyRow + 1}m`);
    }
    await coding.waitFor(() => coding.screen.text.includes("✓ Kopiert"), "Kopieren wird bestätigt", 8000);
    const powershell = join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    // Über eine UTF-8-Datei lesen: PowerShell-stdout würde Umlaute verfälschen.
    const clipFile = join(coding.home, "clipboard.txt");
    spawnSync(
      powershell,
      ["-NoProfile", "-NonInteractive", "-Command", `Get-Clipboard | Out-File -Encoding utf8 '${clipFile}'`],
      { encoding: "utf8" },
    );
    const clipboardText = existsSync(clipFile) ? readFileSync(clipFile, "utf8") : "";
    check(clipboardText.includes("app.ts ist bearbeitet"), "Kopierte Antwort liegt wirklich in der Zwischenablage");
    check(clipboardText.includes("schön für äöü ß"), "Umlaute kommen verlustfrei an");
  }

  coding.send("/undo\r");
  await coding.waitFor(() => coding.screen.text.includes("Dateiänderung"), "/undo fragt nach Datei-Rücksetzung", 8000);
  coding.send("\r");
  await coding.waitFor(
    () => readFileSync(join(coding.work, "app.ts"), "utf8").includes("const a = 1;"),
    "/undo stellt app.ts wieder her",
    8000,
  );
  // Erneut editieren – der Verlauf ist zurückgesetzt, der Tool-Call läuft wieder.
  coding.send("Bitte bearbeite app.ts\r");
  await coding.waitFor(
    () => readFileSync(join(coding.work, "app.ts"), "utf8").includes("const a = 2;"),
    "Erneutes Editieren nach /undo",
    15_000,
  );
  // Turn abwarten: Slash-Befehle während eines Laufs landen sonst in der Queue.
  await coding.waitFor(() => coding.screen.text.includes("● Bereit"), "Turn ist abgeschlossen", 20_000);
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));

  // /commit: Message erzeugen, Karte bestätigen, echten Git-Commit prüfen.
  if (codingGit) {
    coding.send("/commit\r");
    await coding.waitFor(
      () => coding.screen.text.includes("COMMIT") && coding.screen.text.includes("feat(e2e)"),
      "/commit zeigt die Bestätigungskarte",
      15_000,
    );
    coding.send("\r");
    await coding.waitFor(
      () => {
        try {
          return readFileSync(join(coding.work, ".git", "COMMIT_EDITMSG"), "utf8").includes("feat(e2e)");
        } catch {
          return false;
        }
      },
      "/commit führt den Commit aus",
      15_000,
    );
    // Karte räumt sich nach dem Erfolg selbst weg (kurz "Commit erledigt.").
    await coding.waitFor(() => !coding.screen.text.includes("COMMIT"), "Commit-Karte schließt", 8000);
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 300));
  }

  // Sitzung wiederherstellen: /resume listet sie, Enter lädt sie zurück.
  coding.send("/resume\r");
  await coding.waitFor(() => coding.screen.text.includes("SESSIONS"), "/resume öffnet die Session-Auswahl", 8000);
  coding.send("\r");
  await coding.waitFor(() => coding.screen.text.includes("geladen"), "/resume stellt die Sitzung wieder her", 8000);

  check(mock.chatCalls() >= 4, "Mock-Modell wurde für den Tool-Loop mehrfach befragt");
  check(!/\p{Emoji_Presentation}/u.test(coding.screen.text), "Keine Emojis im Coding-Durchlauf");
  const codingLog = readFileSync(codingSpawnLog, "utf8");
  check(!codingLog.includes("hide=aus"), "Coding-Durchlauf ohne ungeschützten Subprozess");
  coding.send("\x03");
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 300));
  coding.send("\x03");
  check((await coding.waitExit(5000)) === 0, "Coding-Durchlauf endet sauber");
} finally {
  coding.cleanup();
  await mock.close();
}

// i) Smart-Dual-Modus: Planer-/Coder-Modell je Arbeitsmodus, VRAM-Freigabe
//    beim Wechsel und /resume als Alias für die Session-Auswahl.
const dualMock = await startMockOllama();
const dual = launch(100, 30, {
  ollamaMock: dualMock.url,
  config: {
    planner: { provider: "ollama", model: "mock-planner:3b" },
    coder: { provider: "ollama", model: "mock-coder:7b" },
  },
});
try {
  await dual.waitFor(() => dual.screen.text.includes("Frage, Aufgabe"), "Smart-Dual-Chat startet", 15_000);

  // Einstellungen zeigen beide Smart-Dual-Slots.
  dual.send("\x10");
  await dual.waitFor(
    () => dual.screen.text.includes("Planer-Modell") && dual.screen.text.includes("Coder-Modell"),
    "Einstellungen zeigen Planer und Coder",
    8000,
  );
  dual.send("\x1b");
  await dual.waitFor(() => !dual.screen.text.includes("EINSTELLUNGEN"), "Einstellungen schließen", 8000);

  // Plan Mode: Planer-Modell wird aktiv, das Coder-Modell gibt sein VRAM frei.
  dualMock.setRunning(["mock-coder:7b"]);
  const generateBefore = dualMock.generateCalls().length;
  dual.send("/plan\r");
  await dual.waitFor(() => dual.screen.text.includes("mock-planner:3b"), "Plan Mode meldet das Planer-Modell", 8000);
  await dual.waitFor(
    () =>
      dualMock
        .generateCalls()
        .slice(generateBefore)
        .some((call) => call.model === "mock-coder:7b" && call.keepAlive === 0),
    "Planer-Wechsel entlädt das Coder-Modell aus dem VRAM",
    8000,
  );
  const chatsBefore = dualMock.chatModels().length;
  dual.send("Plane kurz\r");
  await dual.waitFor(
    () => dualMock.chatModels().slice(chatsBefore).includes("mock-planner:3b"),
    "Plan-Turn nutzt das Planer-Modell",
    15_000,
  );

  // Zurück in den Build Mode: Coder-Modell wird wieder aktiv.
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 600));
  dualMock.setRunning(["mock-planner:3b"]);
  const generateBack = dualMock.generateCalls().length;
  dual.send("/build\r");
  await dual.waitFor(() => dual.screen.text.includes("mock-coder:7b"), "Build Mode meldet das Coder-Modell", 8000);
  await dual.waitFor(
    () =>
      dualMock
        .generateCalls()
        .slice(generateBack)
        .some((call) => call.model === "mock-planner:3b" && call.keepAlive === 0),
    "Build-Wechsel entlädt das Planer-Modell aus dem VRAM",
    8000,
  );

  // /resume öffnet die gespeicherten Sessions (Alias für /sessions).
  dual.send("/resume\r");
  await dual.waitFor(() => dual.screen.text.includes("SESSIONS"), "/resume öffnet die Session-Auswahl", 8000);
  dual.send("\x1b");
  await dual.waitFor(() => !dual.screen.text.includes("SESSIONS"), "Session-Auswahl schließt mit Esc", 8000);

  check(!/\p{Emoji_Presentation}/u.test(dual.screen.text), "Keine Emojis im Smart-Dual-Durchlauf");
  dual.send("\x03");
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 300));
  dual.send("\x03");
  check((await dual.waitExit(5000)) === 0, "Smart-Dual-Durchlauf endet sauber");
} finally {
  dual.cleanup();
  await dualMock.close();
}

// j) Projektregeln & Smart-Git: /init legt OK.md an, OK.md landet im
//    System-Prompt und /commit committet die vorgeschlagene Nachricht.
const gitBinary = resolveOnPath("git");
const rulesMock = await startMockOllama();
const rules = launch(100, 30, {
  ollamaMock: rulesMock.url,
  extraPath: gitBinary ? [dirname(gitBinary)] : [],
  prepare: (work) => {
    writeFileSync(join(work, "app.ts"), "const a = 1;\n");
    if (!gitBinary) return;
    const git = (args: string[]): void => {
      spawnSync(gitBinary, args, { cwd: work, stdio: "ignore" });
    };
    git(["init", "-q"]);
    git(["config", "user.name", "E2E Test"]);
    git(["config", "user.email", "e2e@example.test"]);
  },
});
try {
  await rules.waitFor(() => rules.screen.text.includes("Frage, Aufgabe"), "Projektregeln-Chat startet", 15_000);

  // /init: erste Option legt eine maßgeschneiderte OK.md an.
  rules.send("/init\r");
  await rules.waitFor(() => rules.screen.text.includes("PROJEKT INITIALISIEREN"), "/init öffnet das Projekt-Menü", 8000);
  rules.send("\r");
  await rules.waitFor(() => existsSync(join(rules.work, "OK.md")), "/init legt OK.md an", 8000);
  await rules.waitFor(() => rules.screen.text.includes("OK.md angelegt"), "/init meldet die angelegte OK.md", 8000);
  rules.send("\x1b");
  await rules.waitFor(() => !rules.screen.text.includes("PROJEKT INITIALISIEREN"), "/init-Menü schließt", 8000);

  // OK.md-Auto-Loader: der Marker steht im nächsten Modell-Request.
  writeFileSync(join(rules.work, "OK.md"), "# OK.md\n\n- MARKER-E2E: Antworte immer auf Deutsch.\n", "utf8");
  const promptCount = rulesMock.prompts().length;
  rules.send("Hallo\r");
  await rules.waitFor(
    () => rulesMock.prompts().slice(promptCount).some((prompt) => prompt.includes("MARKER-E2E")),
    "OK.md-Regeln landen im System-Prompt",
    15_000,
  );

  // /commit: Diff analysieren, Message vorschlagen, nach Bestätigung committen.
  if (gitBinary) {
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 600));
    rules.send("/commit\r");
    await rules.waitFor(
      () => rules.screen.text.includes("COMMIT") && rules.screen.text.includes("feat(e2e)"),
      "/commit zeigt die Bestätigungskarte mit der Message",
      15_000,
    );
    rules.send("\r");
    await rules.waitFor(
      () => {
        try {
          return readFileSync(join(rules.work, ".git", "COMMIT_EDITMSG"), "utf8").includes("feat(e2e)");
        } catch {
          return false;
        }
      },
      "/commit führt den Commit aus",
      15_000,
    );
  }

  check(!/\p{Emoji_Presentation}/u.test(rules.screen.text), "Keine Emojis im Projektregeln-Durchlauf");
  rules.send("\x03");
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 300));
  rules.send("\x03");
  check((await rules.waitExit(5000)) === 0, "Projektregeln-Durchlauf endet sauber");
} finally {
  rules.cleanup();
  await rulesMock.close();
}

// k) Update-Hinweis & /update: Registry-Mock meldet eine neue Version,
//    der Startscreen und Footer zeigen sie, /update erkennt die
//    Installationsart und lässt sich sauber abbrechen.
const registry = await startMockRegistry("9.9.9");
const updates = launch(100, 30, {
  extraEnv: { OPENKOT_NO_UPDATE_CHECK: "0", OPENKOT_UPDATE_URL: registry.url },
});
try {
  await updates.waitFor(() => updates.screen.text.includes("Frage, Aufgabe"), "Update-Chat startet", 15_000);
  await updates.waitFor(
    () =>
      updates.screen.text.includes("Neue Version verfügbar (v9.9.9)") &&
      updates.screen.text.includes("/update zum Aktualisieren"),
    "Startscreen meldet die neue Version",
    10_000,
  );
  // Bei 160 Spalten ist Platz für den dezenten Footer-Hinweis.
  updates.resize(160, 45);
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 400));
  updates.send("/update\r");
  await updates.waitFor(
    () => updates.screen.text.includes("installieren?") && updates.screen.text.includes("v9.9.9"),
    "/update fragt vor dem Aktualisieren",
    10_000,
  );
  check(updates.screen.text.includes("▸ v9.9.9"), "Footer zeigt die neue Version dezent");
  updates.send("n");
  await updates.waitFor(() => updates.screen.text.includes("Update übersprungen"), "Update lässt sich abbrechen", 8000);
  check(updates.child.exitCode === null, "Update-Abbruch läuft ohne Crash");
  check(registry.requests() >= 1, "Registry wurde nach der neuesten Version gefragt");
  updates.send("\x03");
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 300));
  updates.send("\x03");
  check((await updates.waitExit(5000)) === 0, "Update-Durchlauf endet sauber");
} finally {
  updates.cleanup();
  await registry.close();
}

// l) Unterordner im Eltern-Repo: Sidebar zeigt nur eigene Dateien und die
//    Werkzeuge arbeiten exakt im Tab-Ordner (nie im übergeordneten Repo).
const scopeGit = resolveOnPath("git");
if (scopeGit) {
  const scopeMock = await startMockOllama();
  const scope = launch(100, 30, {
    ollamaMock: scopeMock.url,
    extraPath: [dirname(scopeGit)],
    prepare: (work) => {
      const parent = join(work, "eltern");
      const sub = join(parent, "unterordner");
      mkdirSync(sub, { recursive: true });
      writeFileSync(join(parent, "aussen.txt"), "alt\n");
      writeFileSync(join(parent, "app.ts"), "const eltern = 1;\n");
      writeFileSync(join(sub, "innen.txt"), "alt\n");
      writeFileSync(join(sub, "app.ts"), "const a = 1;\n");
      const git = (args: string[]): void => {
        spawnSync(scopeGit, args, { cwd: parent, stdio: "ignore" });
      };
      git(["init", "-q"]);
      git(["config", "user.name", "E2E Test"]);
      git(["config", "user.email", "e2e@example.test"]);
      git(["add", "-A"]);
      git(["commit", "-qm", "init"]);
      // Beide Ebenen ändern – nur der Unterordner darf seine sehen.
      writeFileSync(join(parent, "aussen.txt"), "neu von aussen\n");
      writeFileSync(join(sub, "innen.txt"), "neu innen\n");
    },
  });
  try {
    await scope.waitFor(() => scope.screen.text.includes("Frage, Aufgabe"), "Unterordner-Chat startet", 15_000);

    // Neuer Ordner: Git-Repo wird standardmäßig gleich mit angelegt.
    scope.send("/new\r");
    await scope.waitFor(() => scope.screen.text.includes("NEUER TAB"), "Neuer-Tab-Dialog öffnet", 8000);
    scope.send("\x15"); // Ctrl+U leert den Pfad
    scope.send(join(scope.work, "frisches-projekt") + "\r");
    await scope.waitFor(
      () => existsSync(join(scope.work, "frisches-projekt", ".git")),
      "Neuer Ordner bekommt ein eigenes Git-Repo",
      10_000,
    );

    // Unterordner eines Eltern-Repos als Tab öffnen.
    scope.send("/new\r");
    await scope.waitFor(() => scope.screen.text.includes("NEUER TAB"), "Neuer-Tab-Dialog erneut", 8000);
    scope.send("\x15");
    scope.send(join(scope.work, "eltern", "unterordner") + "\r");
    await scope.waitFor(() => scope.screen.text.includes("unterordner"), "Unterordner-Tab ist aktiv", 10_000);
    // Erst eine Nachricht: die Sidebar mit ▸ ÄNDERUNGEN gibt es nur in der Chat-Ansicht.
    scope.send("Hallo\r");
    await scope.waitFor(() => scope.screen.text.includes("KONTEXT"), "Chat-Ansicht zeigt die Sidebar", 10_000);
    await scope.waitFor(
      () => scope.screen.text.includes("innen.txt"),
      "Sidebar zeigt die Änderung des Unterordners",
      10_000,
    );
    check(!scope.screen.text.includes("aussen.txt"), "Sidebar zeigt keine Dateien aus dem Eltern-Repo");

    // editFile arbeitet im Unterordner – die Eltern-Datei bleibt unberührt.
    scope.send("Bitte bearbeite app.ts\r");
    await scope.waitFor(
      () => readFileSync(join(scope.work, "eltern", "unterordner", "app.ts"), "utf8").includes("const a = 2;"),
      "editFile arbeitet im Unterordner",
      15_000,
    );
    check(
      readFileSync(join(scope.work, "eltern", "app.ts"), "utf8").includes("const eltern = 1;"),
      "Eltern-Datei bleibt unverändert",
    );

    scope.send("\x03");
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 300));
    scope.send("\x03");
    check((await scope.waitExit(5000)) === 0, "Unterordner-Durchlauf endet sauber");
  } finally {
    scope.cleanup();
    await scopeMock.close();
  }
}

// m) Zwei Tabs im selben Eltern-Repo: Tab 2 schreibt mit relativem Pfad exakt
//    in den Unterordner – und die Sidebar zeigt keine Eltern-Dateien.
const nestedGit = resolveOnPath("git");
if (nestedGit) {
  const nestedMock = await startMockOllama();
  const nested = launch(100, 30, {
    ollamaMock: nestedMock.url,
    extraPath: [dirname(nestedGit)],
    prepare: (work) => {
      const parent = join(work, "eltern");
      const child = join(parent, "kind");
      mkdirSync(child, { recursive: true });
      writeFileSync(join(parent, "aussen.txt"), "alt\n");
      const git = (args: string[]): void => {
        spawnSync(nestedGit, args, { cwd: parent, stdio: "ignore" });
      };
      git(["init", "-q"]);
      git(["config", "user.name", "E2E Test"]);
      git(["config", "user.email", "e2e@example.test"]);
      git(["add", "-A"]);
      git(["commit", "-qm", "init"]);
      writeFileSync(join(parent, "aussen.txt"), "neu von aussen\n");
    },
  });
  try {
    await nested.waitFor(() => nested.screen.text.includes("Frage, Aufgabe"), "Zwei-Tab-Chat startet", 15_000);
    // Tab 2 im Unterordner öffnen (Tab 1 läuft im Elternordner).
    nested.send("/new\r");
    await nested.waitFor(() => nested.screen.text.includes("NEUER TAB"), "Neuer-Tab-Dialog öffnet", 8000);
    nested.send("\x15");
    nested.send(join(nested.work, "eltern", "kind") + "\r");
    await nested.waitFor(() => nested.screen.text.includes("kind"), "Unterordner-Tab ist aktiv", 10_000);

    const promptCount = nestedMock.prompts().length;
    nested.send("Bitte schreibe hello.txt\r");
    await nested.waitFor(
      () => existsSync(join(nested.work, "eltern", "kind", "hello.txt")),
      "writeFile schreibt relativ in den Tab-Ordner",
      15_000,
    );
    check(!existsSync(join(nested.work, "eltern", "hello.txt")), "writeFile legt nichts im Eltern-Ordner an");
    await nested.waitFor(() => nestedMock.prompts().length > promptCount, "Modell wurde befragt", 8000);
    const normalizedPrompts = nestedMock
      .prompts()
      .slice(promptCount)
      .map((prompt) => prompt.replace(/\\\\/g, "\\"));
    check(
      normalizedPrompts.some((prompt) =>
        prompt.includes(`Aktuelles Projektverzeichnis: ${join(nested.work, "eltern", "kind")}`),
      ),
      "System-Prompt nennt das Projektverzeichnis des aktiven Tabs",
    );
    await nested.waitFor(() => nested.screen.text.includes("KONTEXT"), "Chat-Ansicht zeigt die Sidebar", 10_000);
    await nested.waitFor(() => nested.screen.text.includes("hello.txt"), "Sidebar zeigt die neue Datei", 10_000);
    check(!nested.screen.text.includes("aussen.txt"), "Sidebar zeigt keine Dateien aus dem Eltern-Repo");

    nested.send("\x03");
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 300));
    nested.send("\x03");
    check((await nested.waitExit(5000)) === 0, "Zwei-Tab-Durchlauf endet sauber");
  } finally {
    nested.cleanup();
    await nestedMock.close();
  }
}

console.log(`\n✓ ${checks} E2E-Checks bestanden`);
