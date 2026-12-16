import type { Command } from "commander";
import { resolveModel } from "../agent/config.js";
import { runAgentTurn } from "../agent/engine.js";
import { baseSystemPrompt } from "../agent/system.js";
import { createAgentTools, type ToolRuntime } from "../agent/tools.js";
import { currentDiff, ensureGitRepo } from "../lib/git.js";
import { confirmTool } from "../lib/prompt.js";
import { hint, kumpel } from "../lib/ui.js";
import { createStreamRenderer } from "../tui/render.js";
import type { AgentCommandOptions } from "./options.js";

const CHECK_PROMPT = `Prüfe meine aktuellen Änderungen in diesem Repo.
Rufe zuerst gitInfo mit command "status" und "diff" auf, um Status und Diff zu holen.
Schau dir betroffene Dateien bei Bedarf mit readFile an.
Antworte auf Deutsch mit:
1. Kurzfazit (1–2 Sätze),
2. konkreten Findings sortiert nach Schwere (Blocker / wichtig / nitpick), jeweils mit Datei:Zeile und Vorschlag,
3. was vor dem Commit noch fehlt.
Sei ehrlich, aber nett – und erfinde keine Probleme.`;

export async function runCheck(options: AgentCommandOptions = {}): Promise<number> {
  ensureGitRepo();

  if (!currentDiff()) {
    console.log(kumpel("Nichts zu prüfen – keine Änderungen im Working Tree. Sauberer Laden!"));
    return 0;
  }

  console.log(kumpel("Kumpel schaut sich deine Änderungen an…"));
  console.log(hint("(Agent mit readFile, searchCode und gitInfo)\n"));

  const model = options.model ?? resolveModel();
  const runtime: ToolRuntime = {
    cwd: process.cwd(),
    confirm: (message, options) => confirmTool(message, options),
    notify: (message) => console.log(message),
  };
  const renderer = createStreamRenderer();

  try {
    await runAgentTurn({
      model,
      system: baseSystemPrompt(process.cwd()),
      messages: [{ role: "user", content: CHECK_PROMPT }],
      tools: createAgentTools("review", runtime),
      maxSteps: 16,
      onEvent: (event) => renderer.handle(event),
    });
    return 0;
  } finally {
    renderer.finish();
  }
}

export function registerCheckCommand(program: Command): void {
  program
    .command("check")
    .description("Lässt den Kumpel deine Änderungen prüfen (staged diff, sonst unstaged)")
    .action(async () => {
      process.exitCode = await runCheck();
    });
}
