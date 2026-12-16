import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Command } from "commander";
import { resolveModel } from "../agent/config.js";
import { runAgentTurn } from "../agent/engine.js";
import { baseSystemPrompt } from "../agent/system.js";
import { createAgentTools, type ToolRuntime } from "../agent/tools.js";
import { confirmTool } from "../lib/prompt.js";
import { fail, hint, kumpel } from "../lib/ui.js";
import { createStreamRenderer } from "../tui/render.js";
import type { AgentCommandOptions } from "./options.js";

function cleanPrompt(ziel: string, anweisung: string): string {
  return `Räume in diesem Repo auf: ${ziel}
Anweisung: ${anweisung}

Vorgehen:
1. Finde die relevanten Dateien mit searchCode (ripgrep über das Repo – bei Ordnern alle Dateien darunter).
2. Lies sie mit readFile.
3. Ändere sie mit writeFile – jede Änderung wird dem Nutzer als Diff gezeigt und muss bestätigt werden.
4. Führe danach die Tests bzw. den Build mit runCommand aus (z. B. npm test, npm run build – nimm das, was das Projekt hat) und fixe Fehler, bis es grün ist.
5. Fasse am Ende kurz zusammen, was du geändert hast.`;
}

export async function runClean(ziel: string, anweisung: string, options: AgentCommandOptions = {}): Promise<number> {
  const target = resolve(ziel);
  if (!existsSync(target)) {
    console.error(fail(`Finde ich nicht: ${ziel}`));
    return 1;
  }

  const model = options.model ?? resolveModel();
  const runtime: ToolRuntime = {
    cwd: process.cwd(),
    confirm: options.yes ? async () => "yes" : (message, confirmOptions) => confirmTool(message, confirmOptions),
    notify: (message) => console.log(message),
  };
  const renderer = createStreamRenderer();

  console.log(kumpel(`Kumpel räumt auf: ${ziel}`));
  console.log(hint(`Anweisung: ${anweisung}`));
  if (options.yes) console.log(hint("(--yes: Bestätigungen laufen automatisch durch)"));
  console.log("");

  try {
    await runAgentTurn({
      model,
      system: `${baseSystemPrompt(process.cwd())}

In diesem Lauf darfst du Dateien ändern (writeFile) und Befehle ausführen (runCommand) – beides wird dem Nutzer vorher gezeigt.`,
      messages: [{ role: "user", content: cleanPrompt(ziel, anweisung) }],
      tools: createAgentTools("full", runtime),
      maxSteps: 30,
      onEvent: (event) => renderer.handle(event),
    });
    return 0;
  } finally {
    renderer.finish();
  }
}

export function registerCleanCommand(program: Command): void {
  program
    .command("clean")
    .description("Lässt den Kumpel eine Datei oder einen Ordner aufräumen – danach laufen die Tests")
    .argument("<ziel>", "Datei oder Ordner, der aufgeräumt werden soll")
    .argument("<anweisung>", "Was soll der Kumpel konkret machen?")
    .option("-y, --yes", "Bestätigungen automatisch erlauben", false)
    .action(async (ziel: string, anweisung: string, options: { yes: boolean }) => {
      process.exitCode = await runClean(ziel, anweisung, { yes: options.yes });
    });
}
