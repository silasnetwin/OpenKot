import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ChildProcess } from "node:child_process";
import { spawn } from "../../src/lib/proc.js";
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
    /** Dateien vor dem Start in den Arbeitsordner legen. */
    prepare?: (work: string) => void;
  } = {},
): Harness {
  const home = mkdtempSync(join(tmpdir(), "ok-e2e-home-"));
  const work = mkdtempSync(join(tmpdir(), "ok-e2e-work-"));
  options.prepare?.(work);
  const resizeFile = join(home, "resize.txt");
  writeFileSync(resizeFile, "");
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
      }),
    );
  }
  if (options.mcp) {
    // Mini-stdio-Server: bleibt am Leben, damit kein Reconnect-Sturm entsteht.
    writeFileSync(
      join(home, ".openkot", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          "e2e-test": {
            command: process.execPath,
            args: ["-e", "process.stdin.resume()"],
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
  // Ollama deterministisch ins Leere zeigen (kein echter Server im Test) –
  // außer ein Mock-Server wurde gestartet.
  env.OLLAMA_BASE_URL = options.ollamaMock ?? "http://127.0.0.1:9";
  // Unbehandelte Promise-Fehler sammelt die Preload-Datei hier.
  const rejectionFile = join(home, "rejections.txt");
  writeFileSync(rejectionFile, "");
  env.OPENKOT_E2E_REJECTION_FILE = rejectionFile;
  // Minimaler PATH: kein Ollama/Git, damit der Test nichts Echtes startet.
  env.PATH = `${dirname(process.execPath)}${delimiter}${process.env.SystemRoot ?? "C:\\Windows"}\\System32`;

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
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      let body: { messages?: Array<{ role?: string }> } = {};
      try {
        body = chunks.length > 0 ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as typeof body) : {};
      } catch {
        body = {};
      }
      const json = (payload: unknown): void => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(payload));
      };
      if (request.url === "/api/tags") return json({ models: [{ name: "mock-coder:7b", size: 1 }] });
      if (request.url === "/api/ps") return json({ models: [] });
      if (request.url === "/api/show") return json({ details: { family: "qwen2", parameter_size: "7B" } });
      if (request.url === "/api/generate") return json({});
      if (request.url === "/api/chat") {
        chatCalls++;
        const messages = body.messages ?? [];
        const hasToolResult = messages.some((message) => message.role === "tool");
        const hasAssistant = messages.some((message) => message.role === "assistant");
        const content = hasToolResult
          ? "Fertig: app.ts ist bearbeitet."
          : hasAssistant
            ? "Kurz."
            : [
                "Ich plane kurz und bearbeite dann die Datei.",
                "```json",
                JSON.stringify([
                  { name: "updatePlan", arguments: { tasks: [{ title: "app.ts bearbeiten", status: "active" }] } },
                  { name: "editFile", arguments: { path: "app.ts", oldText: "const a = 1;", newText: "const a = 2;" } },
                ]),
                "```",
              ].join("\n");
        response.writeHead(200, { "content-type": "application/x-ndjson" });
        response.write(`${JSON.stringify({ message: { role: "assistant", content }, done: false })}\n`);
        response.end(`${JSON.stringify({ done: true, done_reason: "stop", prompt_eval_count: 10, eval_count: 5 })}\n`);
        return;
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
  const mcpLines = (): number => logLines().filter((line) => line.includes("stdin.resume")).length;
  // MCP-Server wird EINMAL beim Start verbunden, nicht bei jedem Turn.
  await harness.waitFor(() => mcpLines() >= 1, "MCP-Server wird beim Start gestartet", 8000);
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

// h) Kompletter Coding-Durchlauf mit lokalem Mock-Modell: Text-JSON-Tool-Call
//    wird repariert, updatePlan + editFile laufen, Auto-Verify prüft das
//    Projekt und /undo stellt die Datei wieder her.
const mock = await startMockOllama();
const coding = launch(100, 30, {
  ollamaMock: mock.url,
  prepare: (work) => {
    writeFileSync(join(work, "app.ts"), "const a = 1;\n");
    writeFileSync(
      join(work, "package.json"),
      JSON.stringify({ name: "e2e-projekt", scripts: { test: 'node -e "process.exit(0)"' } }),
    );
  },
});
try {
  await coding.waitFor(() => coding.screen.text.includes("Frage, Aufgabe"), "Coding-Chat startet", 15_000);
  coding.send("Bitte bearbeite app.ts\r");
  await coding.waitFor(
    () => readFileSync(join(coding.work, "app.ts"), "utf8").includes("const a = 2;"),
    "Mock-Modell bearbeitet app.ts über den Text-Tool-Call",
    15_000,
  );
  await coding.waitFor(() => coding.screen.text.includes("app.ts bearbeiten"), "updatePlan füllt die Task-Liste", 8000);
  const codingSpawnLog = join(coding.home, ".openkot", "spawn-debug.log");
  await coding.waitFor(
    () => existsSync(codingSpawnLog) && readFileSync(codingSpawnLog, "utf8").includes("npm test"),
    "Auto-Verify führt die Projekt-Tests aus",
    15_000,
  );
  // Auf das Ende des Verify-Laufs warten, bevor /undo den Turn abbaut.
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 1200));
  coding.send("/undo\r");
  await coding.waitFor(() => coding.screen.text.includes("Dateiänderung"), "/undo fragt nach Datei-Rücksetzung", 8000);
  coding.send("\r");
  await coding.waitFor(
    () => readFileSync(join(coding.work, "app.ts"), "utf8").includes("const a = 1;"),
    "/undo stellt app.ts wieder her",
    8000,
  );
  check(mock.chatCalls() >= 2, "Mock-Modell wurde für den Tool-Loop mehrfach befragt");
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

console.log(`\n✓ ${checks} E2E-Checks bestanden`);
