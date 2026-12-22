import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { experimental_createSteering } from "ai";
import { MockLanguageModelV4, convertArrayToReadableStream } from "ai/test";
import type { AgentEvent } from "../src/agent/events.js";
import { renderDiff } from "../src/agent/diff.js";
import { AgentSession, PLAN_MODE_TOOLS, runAgentTurn, slimMessagesForRetry } from "../src/agent/engine.js";
import {
  createSubAgentGate,
  formatSubAgentResult,
  runSubAgent,
  type SubAgentEvent,
} from "../src/agent/subAgent.js";
import { isRetryableGroqError, withModelFallback } from "../src/agent/opencodeRouter.js";
import { extractQuestionsFromAssistantText } from "../src/agent/askParser.js";
import { detectPlanInText } from "../src/agent/plan.js";
import {
  createAgentTools,
  isCatastrophicCommand,
  type ConfirmChoice,
  type ToolRuntime,
} from "../src/agent/tools.js";
import { projectSlug } from "../src/agent/config.js";
import { isLongRunningCommand } from "../src/lib/proc.js";

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

function finish(unified: "stop" | "tool-calls") {
  return { type: "finish" as const, usage, finishReason: { unified, raw: undefined } };
}

function textStream(text: string) {
  return {
    stream: convertArrayToReadableStream([
      { type: "text-start" as const, id: "t1" },
      { type: "text-delta" as const, id: "t1", delta: text },
      { type: "text-end" as const, id: "t1" },
      finish("stop"),
    ]),
  };
}

function toolStream(name: string, input: unknown, id = "call-1") {
  return {
    stream: convertArrayToReadableStream([
      { type: "tool-call" as const, toolCallId: id, toolName: name, input: JSON.stringify(input) },
      finish("tool-calls"),
    ]),
  };
}

let checks = 0;
function check(condition: boolean, label: string): void {
  assert.ok(condition, label);
  checks++;
}

async function runWithTool(
  tools: ReturnType<typeof createAgentTools>,
  name: string,
  input: unknown,
): Promise<{ prompt: string; events: AgentEvent[] }> {
  const model = new MockLanguageModelV4({ doStream: [toolStream(name, input), textStream("fertig")] });
  const events: AgentEvent[] = [];
  await runAgentTurn({
    model,
    system: "test",
    messages: [{ role: "user", content: `nutze ${name}` }],
    tools,
    maxSteps: 4,
    onEvent: (event) => events.push(event),
  });
  return { prompt: JSON.stringify(model.doStreamCalls[1]?.prompt ?? []), events };
}

const dir = mkdtempSync(join(tmpdir(), "ck-test-"));
const previousCwd = process.cwd();
process.chdir(dir);

try {
  execFileSync("git", ["init", "-q"], { cwd: dir });
  writeFileSync("fixture.txt", "Zeile 1\nZeile 2 mit Fixture\n", "utf8");
  mkdirSync(join("sub", "deep"), { recursive: true });
  writeFileSync(join("sub", "deep", "needle.txt"), "tief versteckt\n", "utf8");

  let choice: ConfirmChoice = "yes";
  let confirmCalls = 0;
  const notifications: string[] = [];
  const writes: Array<{ path: string; before: string | null }> = [];
  const asks: Array<{
    questions: Array<{ question: string; options: Array<{ label: string; description?: string }> }>;
    allowCustom?: boolean;
  }> = [];
  const runtime: ToolRuntime = {
    cwd: dir,
    confirm: async () => {
      confirmCalls++;
      return choice;
    },
    notify: (message) => notifications.push(message),
    onFileWrite: (path, before) => writes.push({ path, before }),
    askUser: async (input) => {
      asks.push(input);
      return input.questions[0]?.options[1]?.label ?? "frei geantwortet";
    },
  };
  const tools = createAgentTools("full", runtime);

  // 1) ReAct-Loop: Tool-Call → Tool-Ergebnis → Antwort
  {
    const model = new MockLanguageModelV4({
      doStream: [toolStream("readFile", { path: "fixture.txt" }), textStream("Fertig gelesen.")],
    });
    const events: AgentEvent[] = [];
    const result = await runAgentTurn({
      model,
      system: "test",
      messages: [{ role: "user", content: "lies fixture.txt" }],
      tools,
      maxSteps: 4,
      onEvent: (event) => events.push(event),
    });
    check(result.text === "Fertig gelesen.", "Finaler Text kommt an");
    check(events.some((e) => e.type === "tool-start" && e.name === "readFile"), "tool-start-Event");
    check(events.some((e) => e.type === "tool-end" && e.name === "readFile" && e.ok), "tool-end-Event");
    const secondPrompt = JSON.stringify(model.doStreamCalls[1]?.prompt ?? []);
    check(secondPrompt.includes("Zeile 2 mit Fixture"), "Tool-Ergebnis landet im Modell-Prompt");
  }

  // 1b) Unvollständiger Pfad wird per git ls-files gefunden
  {
    const { prompt } = await runWithTool(tools, "readFile", { path: "needle.txt" });
    check(prompt.includes("tief versteckt"), "readFile findet unvollständigen Pfad über git ls-files");
  }

  // 1c) 413 "Request too large": Verlauf kürzen und einmal schlanker wiederholen.
  {
    let calls = 0;
    const flaky = new MockLanguageModelV4({
      doStream: () => {
        calls++;
        if (calls === 1) throw new Error("413 Request too large for model 'openai/gpt-oss-20b'");
        return textStream("nach dem Retry");
      },
    });
    const session = new AgentSession({ model: flaky, system: "test-system" });
    const answer = await session.runTurn("lange frage");
    check(answer === "nach dem Retry", "413 wird nach dem Retry beantwortet");
    check(calls === 2, "413 löst genau einen Retry mit schlankerem Payload aus");

    const slimmed = slimMessagesForRetry([
      { role: "user", content: "alt" },
      {
        role: "tool",
        content: [
          { type: "tool-result", toolCallId: "x", toolName: "readFile", output: { type: "text", value: "y".repeat(5000) } },
        ],
      },
      { role: "user", content: "turn 2" },
      { role: "user", content: "turn 3" },
    ]);
    const slimJson = JSON.stringify(slimmed);
    check(!slimJson.includes("y".repeat(400)), "Alte Tool-Ausgaben werden für den Retry stark gekürzt");
    check(slimJson.includes("turn 3"), "Die letzten Turns bleiben für den Retry vollständig");
  }

  // 2) writeFile außerhalb des Projekts: Ja / Nein / Alle in dieser Session
  {
    const outside = join(dir, "..", `confirm-${process.pid}`);
    const outsideFile = join(outside, "neu.txt");
    mkdirSync(outside, { recursive: true });
    try {
      choice = "yes";
      const before = confirmCalls;
      await runWithTool(tools, "writeFile", { path: outsideFile, content: "hallo\nwelt\n" });
      check(readFileSync(outsideFile, "utf8") === "hallo\nwelt\n", "writeFile speichert nach Ja");
      check(confirmCalls === before + 1, "Außerhalb des Projekts fragt writeFile nach");
      check(writes.length === 1 && writes[0].before === null, "onFileWrite meldet neue Datei");
      check(notifications.some((n) => n.includes("+welt")), "Diff-Vorschau wird angezeigt");

      choice = "no";
      writeFileSync(outsideFile, "alt", "utf8");
      await runWithTool(tools, "writeFile", { path: outsideFile, content: "neu" });
      check(readFileSync(outsideFile, "utf8") === "alt", "writeFile respektiert Nein");

      choice = "always";
      await runWithTool(tools, "writeFile", { path: join(outside, "immer.txt"), content: "eins\n" });
      check(existsSync(join(outside, "immer.txt")), "writeFile speichert nach 'Alle'");

      choice = "no";
      const beforeAlways = confirmCalls;
      await runWithTool(tools, "writeFile", { path: join(outside, "immer2.txt"), content: "zwei\n" });
      check(existsSync(join(outside, "immer2.txt")), "Session-Erlaubnis gilt weiter");
      check(confirmCalls === beforeAlways, "keine erneute Nachfrage nach Session-Erlaubnis");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  }

  // 2b) writeFile legt Unterordner an; deleteFile fragt im ask-Modus nach
  {
    const askTools = createAgentTools("full", { ...runtime, permissionMode: "ask" });
    choice = "yes";
    await runWithTool(askTools, "writeFile", { path: "tief/neu/ordner/datei.txt", content: "x\n" });
    check(
      readFileSync(join(dir, "tief", "neu", "ordner", "datei.txt"), "utf8") === "x\n",
      "writeFile legt fehlende Unterordner automatisch an",
    );

    const beforeDelete = confirmCalls;
    await runWithTool(askTools, "deleteFile", { path: "tief/neu/ordner/datei.txt" });
    check(!existsSync(join(dir, "tief", "neu", "ordner", "datei.txt")), "deleteFile löscht die Datei nach Ja");
    check(confirmCalls === beforeDelete + 1, "Im ask-Modus fragt deleteFile nach");
    check(notifications.some((n) => n.includes("LÖSCHEN")), "deleteFile zeigt eine Warn-Vorschau");

    writeFileSync("behalten.txt", "bleibt", "utf8");
    choice = "no";
    await runWithTool(askTools, "deleteFile", { path: "behalten.txt" });
    check(existsSync("behalten.txt"), "deleteFile respektiert Nein");
    choice = "yes";
  }

  // 2b2) autoApprove (TUI-Default): Datei-Tools laufen ohne Rückfrage durch.
  {
    const autoRuntime: ToolRuntime = {
      ...runtime,
      permissionMode: "auto",
      confirm: async () => {
        throw new Error("Auto-Modus darf im Projekt nicht nachfragen");
      },
    };
    const autoTools = createAgentTools("full", autoRuntime);
    await runWithTool(autoTools, "writeFile", { path: "auto.txt", content: "automatisch\n" });
    check(readFileSync(join(dir, "auto.txt"), "utf8") === "automatisch\n", "autoApprove schreibt ohne Bestätigung");
    check(
      notifications.some((entry) => entry.includes("Erstellt: auto.txt")),
      "Auto-Accept protokolliert kompakt (✓ Erstellt: …)",
    );
    await runWithTool(autoTools, "deleteFile", { path: "auto.txt" });
    check(!existsSync(join(dir, "auto.txt")), "autoApprove löscht ohne Bestätigung");
  }

  // 2b3) autoApprove gilt nur im Projektordner – außerhalb wird gefragt.
  {
    let asked = 0;
    const outsideRuntime: ToolRuntime = {
      ...runtime,
      permissionMode: "auto",
      confirm: async () => {
        asked++;
        return "yes";
      },
    };
    const outsideTools = createAgentTools("full", outsideRuntime);
    const outsidePath = join(dir, "..", `aussen-${process.pid}.txt`);
    try {
      await runWithTool(outsideTools, "writeFile", { path: outsidePath, content: "draußen\n" });
      check(asked === 1, "Außerhalb des Projekts wird trotz Auto-Accept gefragt");
      check(existsSync(outsidePath), "Nach Bestätigung wird auch außerhalb geschrieben");
    } finally {
      rmSync(outsidePath, { force: true });
    }
  }

  // 2b4) updatePlan meldet die Task-Liste an die Sidebar.
  {
    const planUpdates: Array<Array<{ title: string; status?: string }>> = [];
    const planRuntime: ToolRuntime = { ...runtime, onPlanUpdate: (tasks) => planUpdates.push(tasks) };
    const planTools = createAgentTools("full", planRuntime);
    await runWithTool(planTools, "updatePlan", {
      tasks: [
        { title: "Analyse", status: "done" },
        { title: "Umsetzung", status: "active" },
        { title: "Test", status: "open" },
      ],
    });
    check(planUpdates.length === 1 && planUpdates[0].length === 3, "updatePlan reicht die Tasks weiter");
  }

  // 2b5) readFile: große Datei wird gechunkt mit Struktur-Vorschau geliefert.
  {
    const bigLines: string[] = [];
    for (let i = 1; i <= 400; i++) {
      if (i === 10) bigLines.push("export function wichtigeFunktion(): void {");
      else if (i === 120) bigLines.push("export class WichtigeKlasse {");
      else bigLines.push(`filler(${i});`);
    }
    writeFileSync("gross.ts", `${bigLines.join("\n")}\n`, "utf8");

    const full = await runWithTool(tools, "readFile", { path: "gross.ts" });
    check(full.prompt.includes("Struktur (Auszug)"), "Große Datei zeigt eine Struktur-Vorschau");
    check(full.prompt.includes("wichtigeFunktion"), "Struktur zeigt Funktions-Signaturen");
    check(full.prompt.includes("WichtigeKlasse"), "Struktur zeigt Klassen-Signaturen");
    check(full.prompt.includes("Ausschnitt Zeilen 1–150"), "Ohne Bereich kommt der Standard-Chunk (150 Zeilen)");
    check(!full.prompt.includes("zeile400"), "Große Datei wird nie komplett geladen");
    check(/2\d\d weitere Zeilen/.test(full.prompt), "Rest wird als Hinweis angezeigt");

    const targeted = await runWithTool(tools, "readFile", { path: "gross.ts", startLine: 118, endLine: 124 });
    check(
      targeted.prompt.includes("filler(121)") && targeted.prompt.includes("WichtigeKlasse"),
      "Gezielter Bereich liefert die gewünschten Zeilen",
    );
    check(!targeted.prompt.includes("    1  filler(1);"), "Gezielter Bereich lädt nicht den Dateianfang");

    const huge = await runWithTool(tools, "readFile", { path: "gross.ts", startLine: 1, endLine: 401 });
    check(huge.prompt.includes("Ausschnitt Zeilen 1–400"), "Riesen-Bereich wird auf das Chunk-Limit (400) gekappt");
    check(huge.prompt.includes("1 weitere Zeilen"), "Gekappter Bereich verweist auf den Rest");
  }

  // 2c) remember: global/projekt merken und wieder vergessen
  {
    const home = join(dir, "home");
    mkdirSync(home, { recursive: true });
    runtime.home = home;

    await runWithTool(tools, "remember", { fact: "mag kurze Antworten", scope: "global", action: "add" });
    const globalFile = join(home, ".openkot", "MEMORY.md");
    check(
      existsSync(globalFile) && readFileSync(globalFile, "utf8").includes("mag kurze Antworten"),
      "remember schreibt ins globale Gedächtnis",
    );

    await runWithTool(tools, "remember", { fact: "nutzt pnpm", scope: "project", action: "add" });
    const projectFile = join(home, ".openkot", "projects", projectSlug(dir), "MEMORY.md");
    check(
      existsSync(projectFile) && readFileSync(projectFile, "utf8").includes("nutzt pnpm"),
      "remember schreibt ins Projekt-Gedächtnis (isolierter Store)",
    );

    await runWithTool(tools, "remember", { fact: "mag kurze Antworten", scope: "global", action: "remove" });
    check(
      !readFileSync(globalFile, "utf8").includes("mag kurze Antworten"),
      "remember entfernt den Fakt wieder",
    );
  }

  // 3) searchCode (ripgrep)
  {
    const { prompt } = await runWithTool(tools, "searchCode", { pattern: "Fixture" });
    check(prompt.includes("fixture.txt:2"), "searchCode findet Treffer mit Zeilennummer");

    // Kein Schema-Maximum mehr: große maxResults werden intern geklemmt statt abgelehnt.
    const oversized = await runWithTool(tools, "searchCode", { pattern: "Fixture", maxResults: 5000 });
    check(oversized.prompt.includes("fixture.txt:2"), "searchCode akzeptiert maxResults über dem alten Schema-Limit");
  }

  // 3b) askUser: Rückfrage an die TUI, Antwort geht zurück ans Modell.
  {
    asks.length = 0;
    const { prompt } = await runWithTool(tools, "askUser", {
      questions: [
        {
          question: "Welches Design?",
          options: ["Schlicht", { label: "Verspielt", description: "mit Farbe" }],
        },
      ],
    });
    check(
      asks.length === 1 &&
        asks[0].questions[0]?.options.length === 2 &&
        asks[0].questions[0]?.options[1]?.label === "Verspielt" &&
        asks[0].questions[0]?.options[1]?.description === "mit Farbe",
      "askUser reicht die Rückfrage an die TUI",
    );
    check(prompt.includes("Verspielt"), "Antwort der Rückfrage landet im Modell-Prompt");

    // Alt-Schema (einzelne question) bleibt abwärtskompatibel.
    asks.length = 0;
    await runWithTool(tools, "askUser", { question: "Alt?", options: ["A", "B"] });
    check(asks[0]?.questions[0]?.question === "Alt?", "Einzelne question bleibt abwärtskompatibel");
  }

  // 4) runCommand
  {
    choice = "yes";
    const { prompt } = await runWithTool(tools, "runCommand", { command: "node --version" });
    check(prompt.includes("Exit-Code: 0"), "runCommand liefert Exit-Code");
    check(/v\d+\.\d+\.\d+/.test(prompt), "runCommand liefert die Ausgabe");

    choice = "no";
    const denied = await runWithTool(tools, "runCommand", { command: "node --version" });
    check(denied.prompt.includes("Abgelehnt"), "runCommand respektiert Ablehnung");
  }

  // 4b) runCommand: „Immer erlauben“ persistiert, destruktive Befehle bleiben geschützt.
  {
    let confirms = 0;
    let persisted = 0;
    const alwaysRuntime: ToolRuntime = {
      ...runtime,
      confirm: async (_message, options) => {
        confirms++;
        return options?.allowAlways ? "always" : "yes";
      },
      onPermissionEscalate: () => {
        persisted++;
      },
    };
    const alwaysTools = createAgentTools("full", alwaysRuntime);
    await runWithTool(alwaysTools, "runCommand", { command: "node --version" });
    check(persisted === 1, "Immer erlauben wird dauerhaft gespeichert");
    const beforeSecond = confirms;
    await runWithTool(alwaysTools, "runCommand", { command: "node --version" });
    check(confirms === beforeSecond, "Nach dem Speichern läuft der nächste Befehl ohne Rückfrage");

    check(isCatastrophicCommand("rm -rf /"), "rm -rf / gilt als destruktiv");
    check(isCatastrophicCommand("del /s /q C:\\"), "del /s /q C:\\ gilt als destruktiv");
    check(isCatastrophicCommand("format C:"), "format gilt als destruktiv");
    check(isCatastrophicCommand("git reset --hard HEAD~3"), "git reset --hard gilt als destruktiv");
    check(isCatastrophicCommand("git push --force origin main"), "git push --force gilt als destruktiv");
    check(isCatastrophicCommand("git clean -fdx"), "git clean -fdx gilt als destruktiv");
    check(
      isCatastrophicCommand('Remove-Item -Recurse -Force C:\\Users\\silas\\alt'),
      "Remove-Item -Recurse -Force gilt als destruktiv",
    );
    check(isCatastrophicCommand("psql -c 'drop database prod'"), "drop database gilt als destruktiv");
    check(!isCatastrophicCommand("npm test"), "Normale Befehle sind nicht destruktiv");
    check(!isCatastrophicCommand("git push origin main"), "Normales Push ist nicht destruktiv");

    let guardConfirms = 0;
    const guardedRuntime: ToolRuntime = {
      ...runtime,
      permissionMode: "full",
      confirm: async () => {
        guardConfirms++;
        return "no";
      },
    };
    const guardedTools = createAgentTools("full", guardedRuntime);
    const blocked = await runWithTool(guardedTools, "runCommand", { command: "rm -rf /" });
    check(
      guardConfirms === 1 && blocked.prompt.includes("Abgelehnt"),
      "Destruktiver Befehl fragt trotz Vollzugriff nach",
    );
    await runWithTool(guardedTools, "runCommand", { command: "node --version" });
    check(guardConfirms === 1, "Harmlose Befehle laufen im Vollzugriff ohne Rückfrage");
  }

  // 4c) runCommand: Server/Watcher laufen im Hintergrund statt den Turn zu blockieren.
  {
    check(isLongRunningCommand("npx serve ."), "npx serve . gilt als Hintergrund-Server");
    check(isLongRunningCommand("npm run dev"), "npm run dev gilt als Hintergrund-Server");
    check(isLongRunningCommand("python -m http.server 8000"), "python -m http.server gilt als Hintergrund-Server");
    check(isLongRunningCommand("vite"), "vite gilt als Hintergrund-Server");
    check(isLongRunningCommand("tsc --watch"), "tsc --watch gilt als Hintergrund-Server");
    check(!isLongRunningCommand("npm test"), "npm test ist kein Hintergrund-Server");
    check(!isLongRunningCommand("vite build"), "vite build ist kein Hintergrund-Server");
    check(!isLongRunningCommand("node --version"), "node --version ist kein Hintergrund-Server");

    // Fake-Server auf dem PATH: Die Skripte geben sofort eine URL aus und
    // laufen danach noch 8 s weiter – genau wie ein echter Dev-Server.
    const binDir = join(dir, "fake-bin");
    mkdirSync(binDir, { recursive: true });
    const fake = (name: string, body: string): void => {
      if (process.platform === "win32") {
        writeFileSync(join(binDir, `${name}.cmd`), body, "utf8");
      } else {
        writeFileSync(join(binDir, name), body, { encoding: "utf8", mode: 0o755 });
      }
    };
    fake(
      "npx",
      process.platform === "win32"
        ? [
            "@echo off",
            'if "%1"=="serve" (',
            "  echo Accepting connections at http://localhost:3456",
            "  ping -n 9 127.0.0.1 >nul",
            "  exit /b 0",
            ")",
            "echo npm_config_yes=%npm_config_yes%",
            "set /p antwort=Weiter?",
            "echo antwort:%antwort%",
            "",
          ].join("\r\n")
        : [
            "#!/bin/sh",
            'if [ "$1" = "serve" ]; then',
            '  echo "Accepting connections at http://localhost:3456"',
            "  sleep 8",
            "  exit 0",
            "fi",
            'echo "npm_config_yes=$npm_config_yes"',
            'printf "Weiter?"',
            'antwort=""; read antwort || antwort=""',
            'echo "antwort:$antwort"',
            "",
          ].join("\n"),
    );
    fake(
      "python",
      process.platform === "win32"
        ? ["@echo off", "echo Serving HTTP on 0.0.0.0 port 8765", "ping -n 9 127.0.0.1 >nul", ""].join("\r\n")
        : ["#!/bin/sh", 'echo "Serving HTTP on 0.0.0.0 port 8765"', "sleep 8", ""].join("\n"),
    );

    const originalPath = process.env.PATH ?? "";
    process.env.PATH = `${binDir}${process.platform === "win32" ? ";" : ":"}${originalPath}`;
    try {
      // Eigener Projektordner + Home: Die Hintergrund-Server halten ihr cwd
      // unter Windows gesperrt – der Haupt-Testordner bleibt so aufräumbar.
      const serverHome = mkdtempSync(join(tmpdir(), "ck-server-"));
      const serverProject = mkdtempSync(join(tmpdir(), "ck-serve-"));
      const serverTools = createAgentTools("full", { ...runtime, cwd: serverProject, home: serverHome });
      choice = "yes";

      const serveStart = Date.now();
      const serve = await runWithTool(serverTools, "runCommand", { command: "npx serve ." });
      const serveMs = Date.now() - serveStart;
      check(serve.prompt.includes("Server läuft im Hintergrund weiter"), "npx serve blockiert den Turn nicht");
      check(serve.prompt.includes("http://localhost:3456"), "npx serve meldet die URL");
      check(serveMs < 6000, `npx serve kehrt schnell zurück (${serveMs} ms)`);

      const pythonStart = Date.now();
      const python = await runWithTool(serverTools, "runCommand", { command: "python -m http.server" });
      check(python.prompt.includes("port 8765"), "python -m http.server wird im Hintergrund gestartet");
      check(Date.now() - pythonStart < 6000, "python -m http.server blockiert nicht");

      // npm run dev: echtes npm mit einem dev-Skript, das einen Server simuliert.
      const webapp = join(serverProject, "webapp");
      mkdirSync(webapp, { recursive: true });
      writeFileSync(
        join(webapp, "package.json"),
        JSON.stringify({ name: "webapp", version: "1.0.0", scripts: { dev: "node dev-server.mjs" } }),
        "utf8",
      );
      writeFileSync(
        join(webapp, "dev-server.mjs"),
        'console.log("Local: http://localhost:5173/");\nsetTimeout(() => process.exit(0), 8000);\n',
        "utf8",
      );
      const npmStart = Date.now();
      const npmRun = await runWithTool(serverTools, "runCommand", { command: "npm run dev", cwd: "webapp" });
      check(npmRun.prompt.includes("http://localhost:5173"), "npm run dev meldet die Dev-Server-URL");
      check(Date.now() - npmStart < 6000, "npm run dev blockiert nicht");

      // (b) npx bekommt npm_config_yes und stdin ist sofort zu – kein Hängen an (y).
      const npxStart = Date.now();
      const npx = await runWithTool(serverTools, "runCommand", { command: "npx --version" });
      check(npx.prompt.includes("npm_config_yes=true"), "npx bekommt npm_config_yes=true");
      check(npx.prompt.includes("antwort:"), "stdin ist geschlossen – npx wartet nicht auf eine Eingabe");
      check(Date.now() - npxStart < 10_000, "npx --version kehrt ohne Eingabe zurück");
    } finally {
      process.env.PATH = originalPath;
    }
  }

  // 5) gitInfo
  {
    writeFileSync("tracked.txt", "eins\nzwei\n", "utf8");
    execFileSync("git", ["add", "tracked.txt"], { cwd: dir });
    const status = await runWithTool(tools, "gitInfo", { command: "status" });
    check(status.prompt.includes("tracked.txt"), "gitInfo status zeigt Änderungen");
    const staged = await runWithTool(tools, "gitInfo", { command: "diff-staged" });
    check(staged.prompt.includes("+eins"), "gitInfo diff-staged zeigt den Diff");
    const log = await runWithTool(tools, "gitInfo", { command: "log" });
    check(log.prompt.includes("Exit-Code") === false, "gitInfo log liefert Ausgabe");
  }

  // 6) AgentSession: Verlauf, Undo, Clear, Modellwechsel
  {
    const sessionModel = new MockLanguageModelV4({ doStream: [textStream("Antwort 1"), textStream("Antwort 2")] });
    const session = new AgentSession({ model: sessionModel, system: "test" });
    await session.runTurn("eins");
    await session.runTurn("zwei");
    check(session.history.length === 4, "Verlauf sammelt beide Turns");
    check(session.undo(), "undo klappt");
    check(session.history.length === 2, "undo entfernt den letzten Austausch");
    session.truncate(1);
    check(session.history.length === 1, "truncate schneidet den Verlauf zurück");
    session.clear();
    check(session.history.length === 0, "clear leert den Verlauf");
  }

  // 6b) Mehrstufiger Tool-Workflow: lesen, schreiben, Befehl, Antwort
  {
    const chainDir = mkdtempSync(join(tmpdir(), "ok-chain-"));
    try {
      writeFileSync(join(chainDir, "kette.ts"), "export const wert = 1;\n");
      const runtime = {
        cwd: chainDir,
        confirm: async () => "yes" as const,
        notify: () => undefined,
      } as unknown as ToolRuntime;
      const chainTools = createAgentTools("full", runtime);
      const chainModel = new MockLanguageModelV4({
        doStream: [
          toolStream("readFile", { path: "kette.ts" }, "call-1"),
          toolStream("writeFile", { path: "kette.ts", content: "export const wert = 2;\n" }, "call-2"),
          toolStream("runCommand", { command: 'node -e "process.exit(0)"' }, "call-3"),
          textStream("Kette fertig."),
        ],
      });
      const chainSession = new AgentSession({ model: chainModel, system: "test", tools: chainTools });
      const chainAnswer = await chainSession.runTurn("mach die Kette");
      check(chainAnswer === "Kette fertig.", "Mehrstufiger Workflow endet mit der Modellantwort");
      check(
        readFileSync(join(chainDir, "kette.ts"), "utf8") === "export const wert = 2;\n",
        "Mehrstufiger Workflow schreibt die Datei",
      );
      const toolResults = chainSession.history.filter((message) => message.role === "tool");
      check(toolResults.length >= 3, "Alle Tool-Ergebnisse bleiben im Verlauf");
    } finally {
      rmSync(chainDir, { recursive: true, force: true });
    }
  }

  // 7) Diff-Renderer
  {
    const diff = renderDiff("x.txt", "a\nb\nc\n", "a\nB\nc\nd\n");
    check(diff.includes("-b") && diff.includes("+B") && diff.includes("+d"), "Diff zeigt Änderungen");
    check(diff.includes(" a"), "Diff zeigt unveränderte Zeilen als Kontext");
  }

  // 8) Steering: Zwischenanweisung landet im nächsten Step-Prompt.
  {
    const model = new MockLanguageModelV4({
      doStream: [toolStream("gitInfo", { command: "status" }, "steer-1"), textStream("fertig")],
    });
    const steering = experimental_createSteering();
    let outcomePromise: ReturnType<typeof steering.steer> | null = null;
    await runAgentTurn({
      model,
      system: "test",
      messages: [{ role: "user", content: "starte" }],
      tools,
      maxSteps: 4,
      steering,
      onEvent: (event) => {
        if (event.type === "tool-start" && !outcomePromise) {
          outcomePromise = steering.steer("STEUER-HINWEIS: bleib auf main");
        }
      },
    });
    const outcome = await outcomePromise!;
    check(outcome.type === "delivered", "Steering wird zugestellt");
    const secondPrompt = JSON.stringify(model.doStreamCalls[1]?.prompt ?? []);
    check(secondPrompt.includes("STEUER-HINWEIS"), "Steering landet im nächsten Step-Prompt");
  }

  // 9) Sub-Agent: isolierter Verlauf, Ereignisse und Ergebnisformat.
  {
    const subModel = new MockLanguageModelV4({ doStream: [textStream("Sub-Ergebnis: 3 Dateien geprüft")] });
    const events: string[] = [];
    const result = await runSubAgent({
      id: 99,
      role: "research",
      task: "Prüfe die MCP-Dateien",
      model: subModel,
      cwd: dir,
      runtime,
      onEvent: (event) => events.push(event.type),
    });
    check(result.ok && result.summary.includes("Sub-Ergebnis"), "Sub-Agent liefert sein Ergebnis");
    check(events.includes("start") && events.includes("done"), "Sub-Agent meldet Start und Ende");
    const firstPrompt = JSON.stringify(subModel.doStreamCalls[0]?.prompt ?? []);
    check(firstPrompt.includes("Prüfe die MCP-Dateien"), "Sub-Agent bekommt seine Aufgabe");
    const formatted = formatSubAgentResult(result);
    check(formatted.includes("<sub-agent") && formatted.includes("research"), "Ergebnis ist für den Haupt-Agenten formatiert");

    // Tool-Wiring: ohne Runner sauberer Fehler, mit Runner das Endergebnis.
    const unavailable = await runWithTool(tools, "spawnSubAgent", { role: "general", task: "x" });
    check(unavailable.prompt.includes("nicht verfügbar"), "Ohne Runner meldet spawnSubAgent das sauber");
    const subRuntime: ToolRuntime = {
      ...runtime,
      runSubAgent: async ({ role, task }) => `Sub [${role}]: ${task} erledigt`,
    };
    const wired = await runWithTool(createAgentTools("full", subRuntime), "spawnSubAgent", {
      role: "research",
      task: "prüfe x",
    });
    check(wired.prompt.includes("Sub [research]: prüfe x erledigt"), "spawnSubAgent reicht an den Runner durch");

    // spawnSubagents: 1–4 Teilaufgaben in einem Aufruf, parallel ausgeführt.
    let active = 0;
    let peak = 0;
    const started: string[] = [];
    const multiRuntime: ToolRuntime = {
      ...runtime,
      runSubAgent: async ({ task }) => {
        const title = task.split("\n")[0];
        started.push(title);
        active++;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 10));
        active--;
        return `ergebnis: ${title}`;
      },
    };
    const multiTools = createAgentTools("full", multiRuntime);
    const multi = await runWithTool(multiTools, "spawnSubagents", {
      tasks: [
        { title: "HTML eins", prompt: "Baue Seite eins" },
        { title: "HTML zwei", prompt: "Baue Seite zwei" },
      ],
    });
    check(started.join(",") === "HTML eins,HTML zwei", "Beide Teilaufgaben werden gestartet");
    check(peak === 2, "Teilaufgaben laufen parallel");
    check(
      multi.prompt.includes("ergebnis: HTML eins") && multi.prompt.includes("ergebnis: HTML zwei"),
      "Beide Ergebnisse gehen an den Hauptagenten",
    );
    started.length = 0;
    await runWithTool(multiTools, "spawnSubagents", {
      tasks: [1, 2, 3, 4, 5].map((n) => ({ title: `T${n}`, prompt: `P${n}` })),
    });
    check(started.length === 4, "Mehr als 4 Teilaufgaben werden auf 4 begrenzt");
  }

  // 10) MCP-Selbstkonfiguration als Agent-Tools
  {
    const mcpRuntime: ToolRuntime = {
      ...runtime,
      configureMcpServer: async ({ name, command, args }) => `konfiguriert: ${name} ${command} ${args.join(" ")}`,
      callMcpTool: async (name, input) => `aufgerufen: ${name} ${JSON.stringify(input)}`,
    };
    const mcpTools = createAgentTools("full", mcpRuntime);
    const configured = await runWithTool(mcpTools, "configureMcpServer", {
      name: "blender",
      command: "uvx",
      args: ["blender-mcp"],
      autoApprove: false,
    });
    check(
      configured.prompt.includes("konfiguriert: blender uvx blender-mcp"),
      "configureMcpServer reicht an die MCP-Verwaltung durch",
    );
    const called = await runWithTool(mcpTools, "callMcpTool", { name: "mcp_blender_x", input: { a: 1 } });
    check(called.prompt.includes("aufgerufen: mcp_blender_x"), "callMcpTool reicht an den MCP-Manager durch");
    const noMcp = await runWithTool(tools, "configureMcpServer", { name: "x", command: "y", autoApprove: false });
    check(noMcp.prompt.includes("nicht verfügbar"), "Ohne MCP-Runtime bleibt configureMcpServer sauber");
  }

  // 11) Subagenten: Erfolg, Rate-Limit-Fallback, Gate und Ergebnis-Rückgabe.
  {
    const subModel = new MockLanguageModelV4({
      doStream: async () => textStream("Subagent fertig: nichts geändert."),
    });
    const events: SubAgentEvent[] = [];
    const result = await runSubAgent({
      id: 1,
      role: "research",
      task: "Prüfe die API-Routen",
      model: subModel,
      cwd: dir,
      runtime,
      onEvent: (event) => events.push(event),
    });
    check(result.ok && result.summary.includes("Subagent fertig"), "Subagent liefert eine Zusammenfassung");
    check(
      events.some((event) => event.type === "start") && events.some((event) => event.type === "done"),
      "Subagent meldet Start und Ende",
    );
    const formatted = formatSubAgentResult(result);
    check(
      formatted.includes("<sub-agent") && formatted.includes('rolle="research"'),
      "Ergebnis ist strukturiert für den Hauptagenten",
    );

    // Rate-Limit: Subagent nutzt dieselbe Fallback-Kette wie der Hauptagent.
    const limited = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error("429 Too Many Requests");
      },
    });
    const working = new MockLanguageModelV4({ doStream: async () => textStream("vom Fallback") });
    const routed = withModelFallback(limited, {
      current: "openai/gpt-oss-120b",
      candidates: ["qwen/qwen3-32b"],
      create: () => working,
      isRetryable: isRetryableGroqError,
    });
    const fallbackResult = await runSubAgent({
      id: 2,
      role: "research",
      task: "Rate-Limit-Test",
      model: routed,
      cwd: dir,
      runtime,
    });
    check(
      fallbackResult.ok && fallbackResult.summary.includes("vom Fallback"),
      "Subagent nutzt die Fallback-Kette bei 429",
    );

    // Datei-Erstellung: der Subagent nutzt seine Arbeits-Tools.
    const coderModel = new MockLanguageModelV4({
      doStream: [
        toolStream("writeFile", { path: "sub-agent.txt", content: "vom subagent\n" }),
        textStream("Datei erstellt."),
      ],
    });
    const fileResult = await runSubAgent({
      id: 3,
      role: "coder",
      task: "Datei anlegen",
      model: coderModel,
      cwd: dir,
      runtime,
    });
    check(fileResult.ok && existsSync(join(dir, "sub-agent.txt")), "Subagent erstellt Dateien über seine Tools");

    // Gemeinsame Grenze: Cloud-Aufrufe laufen seriell, nie alle gleichzeitig.
    let running = 0;
    let peak = 0;
    const gate = createSubAgentGate(1);
    await Promise.all(
      [0, 1, 2].map((index) =>
        gate.run(async () => {
          running++;
          peak = Math.max(peak, running);
          await new Promise((resolve) => setTimeout(resolve, 5 + index));
          running--;
        }),
      ),
    );
    check(peak === 1, "Subagenten-Gate hält Cloud-Aufrufe seriell");
  }

  // 12) Text-Rückfragen werden automatisch zur askUser-Karte.
  {
    const parsed = extractQuestionsFromAssistantText(
      `1. Welcher Name soll das Café haben?\nOptionen:\n* "Café Bella"\n* "Café Morgenstunde"\n* Dein eigener Vorschlag\n\n2. Welche Öffnungszeiten?\nOptionen:\n* 8–16 Uhr\n* 10–18 Uhr`,
    );
    check(parsed?.length === 2, "Zwei Text-Rückfragen werden erkannt");
    check(parsed?.[0].options.length === 2, "Generische Option (eigener Vorschlag) wird entfernt");
    check(parsed?.[0].options[0].label === "Café Bella", "Anführungszeichen werden aus Optionen entfernt");
    check(parsed?.[1].options[1].label === "10–18 Uhr", "Optionen bleiben in Reihenfolge");

    const askCalls: Array<{ questions: Array<{ question: string; options: Array<{ label: string }> }> }> = [];
    const askModel = new MockLanguageModelV4({
      doStream: [
        textStream(
          `1. Welcher Name?\nOptionen:\n* "Café Bella"\n* "Café Morgenstunde"\n* Dein eigener Vorschlag`,
        ),
        textStream("Alles klar, ich baue das Café."),
      ],
    });
    const askSession = new AgentSession({ model: askModel, system: "test" });
    const answer = await askSession.runTurn("Stell mir erst 3 kurze Rückfragen", {
      askUser: async (input) => {
        askCalls.push(input);
        return "<antworten>\n1. Welcher Name?\n   → Café Bella\n</antworten>";
      },
    });
    check(askCalls.length === 1, "askUser wird bei Text-Rückfragen automatisch ausgelöst");
    check(askCalls[0].questions[0].options[0].label === "Café Bella", "Geparste Optionen gehen an die Karte");
    check(answer === "Alles klar, ich baue das Café.", "Nach den Antworten läuft der nächste Modell-Schritt");
    const secondPrompt = JSON.stringify(askModel.doStreamCalls[1]?.prompt ?? []);
    check(secondPrompt.includes("Café Bella"), "Die Antworten gehen an das Modell zurück");

    // Screenshot-Format: nummerierte Zeile ohne "?" mit Bullet-Optionen.
    const screenshot = extractQuestionsFromAssistantText(
      `Verwende Code mit Vorsicht.\n1. Design/Look & Feel\n• Minimalistisch & clean?\n• Warm & gemütlich (Holztöne, Beiges)?\n• Modern & frisch (helle Farbtöne, klare Typografie)?\n2. Zielgruppe\n• Entwickler\n• Endnutzer`,
      true,
    );
    check(screenshot?.length === 2, "Nummerierte Blöcke ohne ? werden bei Rückfrage-Wunsch erkannt");
    check(screenshot?.[0].options.length === 3, "Bullet-Optionen werden der Frage zugeordnet");
    check(
      extractQuestionsFromAssistantText("Hier sind meine Fragen:\n1. Design\n* A\n* B")?.length === 1,
      "Einleitung mit Fragen lockert die Erkennung",
    );
    check(
      extractQuestionsFromAssistantText("Verwende Code mit Vorsicht.\n1. Schritt eins\n* Detail a\n* Detail b") === null,
      "Ohne Frage-Kontext bleibt eine nummerierte Liste Prosa",
    );

    // Markdown-Betonung aus Frage und Optionen entfernen.
    const styledQuestions = extractQuestionsFromAssistantText(
      "Hier sind meine Fragen:\n1. **Design-Stil:**\n* *Minimalistisch & clean*:\n* **Warm & gemütlich**\n* `Modern`",
    );
    check(styledQuestions?.[0].question === "Design-Stil", "Sternchen in der Frage werden entfernt");
    check(styledQuestions?.[0].options[0].label === "Minimalistisch & clean", "Kursiv-Sternchen in Optionen werden entfernt");
    check(styledQuestions?.[0].options[1].label === "Warm & gemütlich", "Fett-Markierung wird entfernt");
    check(styledQuestions?.[0].options[2].label === "Modern", "Backticks werden entfernt");
    check(
      detectPlanInText("1. Design/Look & Feel\n• Minimalistisch?\n• Warm?\n2. Zielgruppe\n• Dev\n• User") === null,
      "Rückfrage-Listen landen nicht als TASKS in der Sidebar",
    );
    check(detectPlanInText("1. Datei lesen\n2. Datei schreiben")?.length === 2, "Echte Schritte bleiben Tasks");
  }

  // 13) Plan Mode: nur Lese-Tools, kein Schreiben, Plan-Regeln im Prompt.
  {
    check(
      PLAN_MODE_TOOLS.includes("readFile") &&
        PLAN_MODE_TOOLS.includes("askUser") &&
        PLAN_MODE_TOOLS.includes("findSymbol") &&
        !PLAN_MODE_TOOLS.includes("writeFile") &&
        !PLAN_MODE_TOOLS.includes("verifyProject"),
      "Plan Mode erlaubt nur Lesen, Symbolsuche und Rückfragen",
    );
    const planTools = createAgentTools("full", runtime);
    const planModel = new MockLanguageModelV4({
      doStream: [
        toolStream("writeFile", { path: "plan-mode.txt", content: "darf nicht\n" }),
        textStream("Plan fertig."),
      ],
    });
    const planSession = new AgentSession({ model: planModel, system: "test", tools: planTools });
    try {
      await planSession.runTurn("plane die umsetzung", { mode: "plan" });
    } catch {
      // Ohne writeFile darf der Tool-Call fehlschlagen – entscheidend ist die Datei.
    }
    check(!existsSync(join(dir, "plan-mode.txt")), "Plan Mode blockiert writeFile");

    const readModel = new MockLanguageModelV4({
      doStream: [toolStream("readFile", { path: "fixture.txt" }), textStream("gelesen")],
    });
    const readSession = new AgentSession({ model: readModel, system: "test", tools: planTools });
    await readSession.runTurn("lies fixture", { mode: "plan" });
    check(
      JSON.stringify(readModel.doStreamCalls[1]?.prompt ?? []).includes("Zeile 2 mit Fixture"),
      "Plan Mode erlaubt readFile",
    );
    check(
      JSON.stringify(planModel.doStreamCalls[0]?.prompt ?? []).includes("Plan Mode"),
      "Plan Mode steht im System-Prompt",
    );
  }

  // 14) Projekt-Symbolsuche und Auto-Verify als Agent-Tools.
  {
    writeFileSync("symbols.ts", "export function berechneSumme() {}\nexport class Rechner {}\n", "utf8");
    const symbols = await runWithTool(tools, "findSymbol", { query: "berechne" });
    check(symbols.prompt.includes("symbols.ts:1"), "findSymbol liefert Datei und Zeile");
    const missing = await runWithTool(tools, "findSymbol", { query: "gibtsnicht123" });
    check(missing.prompt.includes("Kein Symbol gefunden"), "findSymbol meldet leere Treffer");

    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } }),
      "utf8",
    );
    const verified = await runWithTool(tools, "verifyProject", { only: "test" });
    check(verified.prompt.includes("✓ test"), "verifyProject meldet grüne Tests");
  }

  console.log(`\n✓ ${checks} Checks bestanden`);
} finally {
  process.chdir(previousCwd);
  rmSync(dir, { recursive: true, force: true });
}
