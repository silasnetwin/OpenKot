import { isCancel, log, note, outro, select, text } from "@clack/prompts";
import type { LanguageModel } from "ai";
import {
  ConfigError,
  DEFAULT_MODELS,
  PROVIDERS,
  describeModel,
  loadConfig,
  resolveModel,
  saveConfig,
  type CkConfig,
  type ProviderName,
} from "../agent/config.js";
import { AgentSession, runAgentTurn } from "../agent/engine.js";
import { baseSystemPrompt } from "../agent/system.js";
import { createAgentTools, type ToolRuntime } from "../agent/tools.js";
import { runCheck } from "../commands/check.js";
import { runCommit } from "../commands/commit.js";
import { confirmTool } from "../lib/prompt.js";
import { bold, brand, gradient, hint } from "../lib/ui.js";
import { revertFileWrites, WriteJournal } from "./journal.js";
import { createStreamRenderer } from "./render.js";

const CK_ASCII = [
  " ██████╗██╗  ██╗",
  "██╔════╝██║ ██╔╝",
  "██║     █████╔╝ ",
  "██║     ██╔═██╗ ",
  "╚██████╗██║  ██╗",
  " ╚═════╝╚═╝  ╚═╝",
];

export function printBanner(): void {
  console.log(gradient(CK_ASCII).join("\n"));
  console.log(`  ${bold("CodeKumpel")} ${hint("· dein ck im Terminal · openKumpel")}\n`);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.message.toLowerCase().includes("aborted"));
}

function printHelp(): void {
  note(
    [
      "/check   – Änderungen prüfen lassen (Diff-Review)",
      "/commit  – Conventional Commit vorschlagen & bestätigen",
      "/model   – Provider/Modell wechseln",
      "/clear   – Chat-Verlauf zurücksetzen",
      "/undo    – letzten Austausch inkl. Dateiänderungen zurücknehmen",
      "/help    – diese Hilfe",
      "/exit    – beenden",
      "",
      "Alles andere wird einfach gechattet. Ctrl+C bricht eine laufende Antwort ab.",
    ].join("\n"),
    "Befehle",
  );
}

/** Ein einzelner Agent-Turn ohne TUI – für piped stdin (`echo "…" | ck`). */
export async function runChatOnce(prompt: string): Promise<number> {
  const model = resolveModel(loadConfig());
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

export async function startTui(): Promise<void> {
  const cwd = process.cwd();
  let config = loadConfig();
  let activeModel: LanguageModel;
  try {
    activeModel = resolveModel(config);
  } catch (error) {
    if (error instanceof ConfigError) {
      log.error(error.message);
      log.info("Starte `ck config`, um Provider, Modell und API-Key einzurichten.");
      return;
    }
    throw error;
  }

  const journal = new WriteJournal();
  const runtime: ToolRuntime = {
    cwd,
    confirm: (message, options) => confirmTool(message, options),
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

  printBanner();
  log.info(`Modell: ${brand.cyan(describeModel(config))}  ·  ${hint(cwd)}`);
  log.info("Einfach lostippen · /help zeigt Befehle · /exit zum Beenden");

  const chatTurn = async (value: string): Promise<void> => {
    const renderer = createStreamRenderer();
    const controller = new AbortController();
    const onSigint = () => controller.abort();
    process.once("SIGINT", onSigint);
    journal.begin();
    try {
      await session.runTurn(value, {
        onEvent: (event) => renderer.handle(event),
        abortSignal: controller.signal,
      });
    } catch (error) {
      if (isAbortError(error)) log.warn("Abgebrochen – sag einfach, was stattdessen kommen soll.");
      else log.error(errorMessage(error));
    } finally {
      process.removeListener("SIGINT", onSigint);
      renderer.finish();
      journal.commit();
    }
  };

  const switchModel = async (): Promise<void> => {
    const provider = await select({
      message: "Provider",
      options: PROVIDERS.map((name) => ({
        value: name,
        label: name,
        hint: name === "ollama" ? "lokal, kostenlos" : "Cloud",
      })),
      initialValue: config.provider,
    });
    if (isCancel(provider)) return;

    const providerName = provider as ProviderName;
    const suggested = providerName === config.provider ? config.model : DEFAULT_MODELS[providerName];
    const modelName = await text({
      message: `Modell für ${providerName}`,
      placeholder: DEFAULT_MODELS[providerName],
      defaultValue: suggested,
    });
    if (isCancel(modelName)) return;

    const next: CkConfig = { ...config, provider: providerName, model: String(modelName).trim() || DEFAULT_MODELS[providerName] };
    try {
      const nextModel = resolveModel(next);
      saveConfig(next);
      config = next;
      activeModel = nextModel;
      session.setModel(nextModel);
      log.success(`Modell gewechselt: ${describeModel(next)}`);
    } catch (error) {
      log.error(`Konnte das Modell nicht laden: ${errorMessage(error)}`);
      log.info(`Fehlt vielleicht der API-Key? \`ck config\` hilft.`);
    }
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
      case "clear":
        session.clear();
        journal.clear();
        log.success("Chat-Verlauf zurückgesetzt – frischer Start.");
        return "continue";
      case "model":
        await switchModel();
        return "continue";
      case "undo": {
        const writes = journal.undo();
        if (writes && writes.length > 0) {
          const revert = await confirmTool(
            `Auch ${writes.length} Dateiänderung(en) aus dem letzten Austausch zurücksetzen?`,
          );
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
      outro("Bis bald! 🤝");
      return;
    }
    const value = String(input).trim();
    if (!value) continue;

    if (value.startsWith("/")) {
      if ((await handleSlash(value)) === "exit") {
        outro("Bis bald! 🤝");
        return;
      }
      continue;
    }

    await chatTurn(value);
  }
}
