import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { autocomplete, isCancel } from "@clack/prompts";
import type { Command } from "commander";
import { resolveModel } from "../agent/config.js";
import { runAgentTurn } from "../agent/engine.js";
import { baseSystemPrompt } from "../agent/system.js";
import { createAgentTools, type ToolRuntime } from "../agent/tools.js";
import { listRepoFiles } from "../lib/git.js";
import { confirmTool } from "../lib/prompt.js";
import { fail, kumpel } from "../lib/ui.js";
import { createStreamRenderer } from "../tui/render.js";
import type { AgentCommandOptions } from "./options.js";

const MAX_FILE_SIZE = 5 * 1024 * 1024;

async function pickRepoFile(): Promise<string | null> {
  const files = listRepoFiles();
  if (files.length === 0) {
    console.error(fail("Keine Dateien im Repo gefunden (git ls-files) – gib mir die Datei direkt."));
    return null;
  }
  const picked = await autocomplete({
    message: "Welche Datei soll ich erklären?",
    options: files.map((file) => ({ value: file, label: file })),
    maxItems: 10,
  });
  if (isCancel(picked)) return null;
  return String(picked);
}

export async function runWasMacht(datei: string | undefined, options: AgentCommandOptions = {}): Promise<number> {
  let file = datei;

  if (!file) {
    if (!process.stdin.isTTY) {
      console.error(fail("Gib mir eine Datei: ck was-macht <datei>"));
      return 1;
    }
    const picked = await pickRepoFile();
    if (!picked) return 0;
    file = picked;
  }

  const resolved = resolve(file);
  if (!existsSync(resolved)) {
    console.error(fail(`Finde ich nicht: ${file}`));
    return 1;
  }
  if (statSync(resolved).isDirectory()) {
    console.error(fail(`Das ist ein Ordner: ${file} – gib mir eine Datei.`));
    return 1;
  }
  if (statSync(resolved).size > MAX_FILE_SIZE) {
    console.error(fail("Die Datei ist mir zu groß zum Erklären (> 5 MB)."));
    return 1;
  }

  const model = options.model ?? resolveModel();
  const runtime: ToolRuntime = {
    cwd: process.cwd(),
    confirm: (message, options) => confirmTool(message, options),
    notify: (message) => console.log(message),
  };
  const renderer = createStreamRenderer();

  console.log(kumpel(`Kumpel liest ${file}…\n`));

  try {
    await runAgentTurn({
      model,
      system: baseSystemPrompt(process.cwd()),
      messages: [
        {
          role: "user",
          content: `Erkläre kurz und verständlich auf Deutsch, was die Datei ${file} macht und welche Abhängigkeiten (Imports, Module, externe Pakete) sie hat.
Lies sie zuerst mit readFile; schau dir Imports bei Bedarf mit searchCode an. Kompakt halten, keine Code-Änderungen.`,
        },
      ],
      tools: createAgentTools("review", runtime),
      maxSteps: 10,
      onEvent: (event) => renderer.handle(event),
    });
    return 0;
  } finally {
    renderer.finish();
  }
}

export function registerWasMachtCommand(program: Command): void {
  program
    .command("was-macht")
    .description("Erklärt dir kurz und verständlich, was eine Datei tut und wovon sie abhängt")
    .argument("[datei]", "Die Datei, die der Kumpel erklären soll – ohne Angabe: Auswahl aus dem Repo")
    .action(async (datei: string | undefined) => {
      process.exitCode = await runWasMacht(datei);
    });
}
