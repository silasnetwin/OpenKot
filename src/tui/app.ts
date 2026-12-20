import { isCancel, log, note, outro, text } from "@clack/prompts";
import type { LanguageModel } from "ai";
import {
  ConfigError,
  compressThreshold,
  describeModel,
  loadConfig,
  resolveModel,
  saveConfig,
  type CkConfig,
} from "../agent/config.js";
import { applyTheme } from "../ui/themes.js";
import { ensureGlobalBase } from "../agent/context.js";
import { AgentSession, runAgentTurn } from "../agent/engine.js";
import { ensureProviderEnvSetup } from "../agent/providerPresets.js";
import { describeAgentError, isAbortError } from "../agent/errors.js";
import type { AgentEvent } from "../agent/events.js";
import { baseSystemPrompt } from "../agent/system.js";
import { createAgentTools, type ToolRuntime } from "../agent/tools.js";
import { runCheck } from "../commands/check.js";
import { runCommit } from "../commands/commit.js";
import { openKotBanner } from "../lib/banner.js";
import { ensureDefaultMcpConfig } from "../mcp/config.js";
import { confirmTool } from "../lib/prompt.js";
import { bold, brand, hint } from "../lib/ui.js";
import { ensureOpenCodeAutoSetup } from "./opencodeImport.js";
import { revertFileWrites, WriteJournal } from "./journal.js";
import { createStreamRenderer } from "./render.js";
import { needsFirstRunSetup, pickModel, prepareOllama, runClassicSetup } from "./setup.js";
import { renderStatsReport } from "./sidebar.js";
import { SessionStats } from "./stats.js";

export function printBanner(): void {
  console.log(openKotBanner());
  console.log(`  ${bold("openKot")} ${hint("· ok – openKot im Terminal")}\n`);
}

export interface StartTuiOptions {
  /** Setup-Assistent direkt öffnen (ok setup). */
  openSetup?: boolean;
}

/** Startet die TUI – Vollbild mit Sidebar im Terminal, sonst der klassische Prompt-Flow. */
export async function startTui(options: StartTuiOptions = {}): Promise<void> {
  // Beim ersten Start ~/.openkot/ sicherstellen: SOUL.md, MEMORY.md,
  // config.json und projects/ (idempotent, migriert alte ~/.config/openkot-Inhalte).
  ensureGlobalBase();
  // Leere Standard-mcp.json, damit Server direkt eingetragen werden können.
  ensureDefaultMcpConfig();
  // Zero-Setup: GROQ_API_KEY, OPENROUTER_API_KEY und GEMINI_API_KEY aus der
  // Umgebung in die Config übernehmen (bewusste Auswahl bleibt unangetastet).
  ensureProviderEnvSetup();
  // Zero-Setup: vorhandene OpenCode-Credentials übernehmen, Free-Modell aktivieren.
  ensureOpenCodeAutoSetup();
  if (process.stdin.isTTY && process.stdout.isTTY) {
    // Erst hier laden: andere CLI-Befehle zahlen den TUI-Import nicht mit.
    const { runChatTui } = await import("./chat.js");
    await runChatTui({ openSetup: options.openSetup });
    return;
  }
  await startClassicTui(options);
}

/** Ein einzelner Agent-Turn ohne TUI – für piped stdin (`echo "…" | ok`). */
export async function runChatOnce(prompt: string): Promise<number> {
  ensureGlobalBase();
  const config = loadConfig();
  await prepareOllama(config, false);
  const model = resolveModel(config);
  const runtime: ToolRuntime = {
    cwd: process.cwd(),
    confirm: async () => "no",
    notify: (message) => console.log(message),
  };
  const renderer = createStreamRenderer();

  try {
    await runAgentTurn({
      model,
      system: baseSystemPrompt(process.cwd()),
      messages: [{ role: "user", content: prompt }],
      tools: createAgentTools("review", runtime),
      maxSteps: 15,
      onEvent: (event) => renderer.handle(event),
    });
    return 0;
  } finally {
    renderer.finish();
  }
}

/** Zeilenbasierter Fallback ohne Vollbild (stdout ist kein TTY). */
async function startClassicTui(options: StartTuiOptions = {}): Promise<void> {
  const cwd = process.cwd();
  let config: CkConfig = loadConfig();
  applyTheme(config.theme);
  await prepareOllama(config);

  // First-Run im klassischen Modus: ohne Modell und ohne Cloud-Key direkt fragen.
  if (options.openSetup || (process.stdin.isTTY && (await needsFirstRunSetup(config)))) {
    const next = await runClassicSetup(config);
    if (next) {
      saveConfig(next);
      config = next;
    }
  }

  let activeModel: LanguageModel;
  try {
    activeModel = resolveModel(config);
  } catch (error) {
    if (error instanceof ConfigError) {
      log.error(error.message);
      log.info("Starte `ok config`, um Provider, Modell und API-Key einzurichten.");
      return;
    }
    throw error;
  }

  const stats = new SessionStats({ provider: config.provider, model: config.model });
  const journal = new WriteJournal();
  const runtime: ToolRuntime = {
    cwd,
    confirm: async () => "no",
    notify: (message) => {
      process.stdout.write(`${message}\n`);
    },
    onFileWrite: (path, before) => journal.record({ path, before }),
  };

  const session = new AgentSession({
    model: activeModel,
    system: baseSystemPrompt(cwd),
    tools: createAgentTools("full", runtime),
    maxSteps: 15,
  });

  const noteStats = (event: AgentEvent): void => {
    switch (event.type) {
      case "text":
        stats.noteText(event.text);
        break;
      case "tool-start":
        stats.noteToolStart(event.name);
        break;
      case "tool-end":
        stats.noteToolEnd();
        break;
      case "usage":
        stats.noteUsage(event);
        break;
      default:
        break;
    }
  };

  printBanner();
  log.info(`Modell: ${brand.amber(describeModel(config))}  ·  ${hint(cwd)}`);
  log.info("Einfach lostippen · /help zeigt Befehle · /exit zum Beenden");

  const chatTurn = async (value: string): Promise<void> => {
    const renderer = createStreamRenderer();
    const controller = new AbortController();
    const onSigint = () => controller.abort();
    process.once("SIGINT", onSigint);
    journal.begin();
    stats.beginTurn();
    try {
      await session.runTurn(value, {
        onEvent: (event) => {
          noteStats(event);
          renderer.handle(event);
        },
        abortSignal: controller.signal,
        contextWindow: stats.contextMax,
        compressThreshold: compressThreshold(config),
      });
    } catch (error) {
      if (isAbortError(error)) log.warn("Abgebrochen – sag einfach, was stattdessen kommen soll.");
      else log.error(describeAgentError(error));
    } finally {
      process.removeListener("SIGINT", onSigint);
      renderer.finish();
      stats.endTurn();
      session.pruneHistory();
      journal.commit();
    }
  };

  const switchModel = async (): Promise<void> => {
    const next = await pickModel(config);
    if (!next) return;
    try {
      if (next.provider === "ollama") await prepareOllama(next);
      const nextModel = resolveModel(next);
      saveConfig(next);
      config = next;
      activeModel = nextModel;
      session.setModel(nextModel);
      stats.setModel({ provider: next.provider, model: next.model });
      log.success(`Modell gewechselt: ${describeModel(next)}`);
    } catch (error) {
      log.error(`Konnte das Modell nicht laden: ${error instanceof Error ? error.message : String(error)}`);
      log.info("Fehlt vielleicht der API-Key? `ok config` hilft.");
    }
  };

  const printHelp = (): void => {
    note(
      [
        "/stats   – detaillierte Session-Statistik",
        "/sidebar – Sidebar (nur in der Vollbild-TUI)",
        "/check   – Änderungen prüfen lassen (Diff-Review)",
        "/commit  – Conventional Commit vorschlagen & bestätigen",
        "/model   – Provider/Modell wechseln",
        "/setup   – Hardware-Scan & Auto-Setup (Ollama + empfohlenes Modell)",
        "/clear   – Chat-Verlauf zurücksetzen",
        "/undo    – letzten Austausch inkl. Dateiänderungen zurücknehmen",
        "/help    – diese Hilfe",
        "/exit    – beenden",
        "",
        "Alles andere wird einfach gechattet. Ctrl+C bricht eine laufende Antwort ab.",
      ].join("\n"),
      "Befehle",
    );
  };

  const handleSlash = async (value: string): Promise<"continue" | "exit"> => {
    const name = value.slice(1).trim().split(/\s+/)[0]?.toLowerCase() ?? "";
    switch (name) {
      case "exit":
      case "quit":
      case "q":
        return "exit";
      case "help":
        printHelp();
        return "continue";
      case "stats":
        for (const line of renderStatsReport(stats)) console.log(line);
        return "continue";
      case "sidebar":
        note("Die Live-Sidebar gibt es in der Vollbild-TUI (TTY, mindestens 100 Spalten).", "Sidebar");
        return "continue";
      case "clear":
        session.clear();
        journal.clear();
        log.success("Chat-Verlauf zurückgesetzt – frischer Start.");
        return "continue";
      case "model":
      case "models":
        await switchModel();
        return "continue";
      case "setup": {
        const next = await runClassicSetup(config);
        if (next) {
          try {
            if (next.provider === "ollama") await prepareOllama(next, false);
            const nextModel = resolveModel(next);
            saveConfig(next);
            config = next;
            activeModel = nextModel;
            session.setModel(nextModel);
            stats.setModel({ provider: next.provider, model: next.model });
            log.success(`Aktiv: ${describeModel(next)}`);
          } catch (error) {
            log.error(`Konnte das Modell nicht laden: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        return "continue";
      }
      case "undo": {
        const writes = journal.undo();
        if (writes && writes.length > 0) {
          const revert = await confirmTool(`Auch ${writes.length} Dateiänderung(en) aus dem letzten Austausch zurücksetzen?`);
          if (revert !== "no") {
            const result = revertFileWrites(writes);
            if (result.failed.length > 0) {
              log.warn(`${result.failed.length} Datei(en) nicht zurückgesetzt: ${result.failed.join(", ")}`);
            }
            log.success(`${result.reverted} Datei(en) zurückgesetzt.`);
          }
        }
        log.success(session.undo() ? "Letzten Austausch zurückgenommen." : "Nichts zum Zurücknehmen da.");
        return "continue";
      }
      case "check": {
        const code = await runCheck({ model: activeModel });
        if (code !== 0) log.warn(`check ist mit Code ${code} rausgegangen.`);
        return "continue";
      }
      case "commit": {
        const code = await runCommit({ model: activeModel });
        if (code !== 0) log.warn(`commit ist mit Code ${code} rausgegangen.`);
        return "continue";
      }
      default:
        log.warn(`Unbekannter Befehl: /${name} – /help zeigt, was geht.`);
        return "continue";
    }
  };

  for (;;) {
    const input = await text({ message: "Du", placeholder: "Frage, Aufgabe oder /command …" });
    if (isCancel(input)) {
      outro("Bis bald!");
      return;
    }
    const value = String(input).trim();
    if (!value) continue;

    if (value.startsWith("/")) {
      if ((await handleSlash(value)) === "exit") {
        outro("Bis bald!");
        return;
      }
      continue;
    }

    await chatTurn(value);
  }
}
