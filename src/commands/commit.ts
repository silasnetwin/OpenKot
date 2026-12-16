import type { Command } from "commander";
import { resolveModel } from "../agent/config.js";
import { runAgentTurn } from "../agent/engine.js";
import { baseSystemPrompt } from "../agent/system.js";
import { createAgentTools, type ToolRuntime } from "../agent/tools.js";
import { commitWithMessage, ensureGitRepo, stagedDiff } from "../lib/git.js";
import { confirm, confirmTool } from "../lib/prompt.js";
import { accent, bold, fail, hint, kumpel, ok, startSpinner, warn } from "../lib/ui.js";
import { createCollector } from "../tui/render.js";
import type { AgentCommandOptions } from "./options.js";

const COMMIT_PROMPT = `Hier ist mein staged Git-Diff. Hol ihn dir mit gitInfo({ command: "diff-staged" }) (und schau bei Bedarf mit readFile in die Dateien).
Schlage eine präzise Conventional-Commit-Message vor (z. B. feat:, fix:, refactor:, docs:, chore:, test: …).
Antworte AUSSCHLIESSLICH mit der Commit-Message in einer einzigen Zeile – ohne Erklärungen, ohne Backticks, ohne Anführungszeichen.`;

const ANSI = /\x1b\[[0-9;]*[a-zA-Z]/g;

/** Nimmt die letzte brauchbare Zeile aus der Modell-Antwort und räumt sie auf. */
export function extractCommitMessage(raw: string): string | null {
  const lines = raw
    .replace(ANSI, "")
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("```"));

  const cleaned = lines
    .map((line) =>
      line
        .replace(/^[-*]\s+/, "")
        .replace(/^commit message:\s*/i, "")
        .replace(/^["'`]+|["'`]+$/g, "")
        .trim(),
    )
    .filter((line) => line.length > 0);

  const conventional = [...cleaned]
    .reverse()
    .find((line) =>
      /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([^)]+\))?!?:\s+\S/.test(line),
    );

  return conventional ?? cleaned.at(-1) ?? null;
}

export async function runCommit(options: AgentCommandOptions = {}): Promise<number> {
  ensureGitRepo();

  if (!stagedDiff()) {
    console.log(warn("Nichts staged – ich habe nichts zu analysieren."));
    console.log(hint("Mach erst `git add <dateien>`, dann nochmal `ck commit`."));
    return 1;
  }

  const model = options.model ?? resolveModel();
  const runtime: ToolRuntime = {
    cwd: process.cwd(),
    confirm: (message, options) => confirmTool(message, options),
    notify: (message) => console.log(message),
  };
  const collector = createCollector();
  const spinner = startSpinner("Kumpel überlegt sich eine Commit-Message…");

  try {
    await runAgentTurn({
      model,
      system: baseSystemPrompt(process.cwd()),
      messages: [{ role: "user", content: COMMIT_PROMPT }],
      tools: createAgentTools("review", runtime),
      maxSteps: 8,
      onEvent: (event) => collector.handle(event),
    });
  } finally {
    spinner.stop();
  }

  const message = extractCommitMessage(collector.text);
  if (!message) {
    console.error(fail("Ich konnte keine Commit-Message aus der Antwort ziehen. Sorry!"));
    console.error(hint(collector.text.trim()));
    return 1;
  }

  console.log(kumpel("Mein Vorschlag:"));
  console.log(`\n  ${accent(bold(message))}\n`);

  const shouldCommit = options.yes || (await confirm("Soll ich das direkt committen?", false));
  if (!shouldCommit) {
    console.log(hint("Kein Ding, dann halt nicht. Message steht ja oben zum Kopieren."));
    return 0;
  }

  try {
    commitWithMessage(message);
    console.log(ok("Commit ist drin. 🤝"));
    return 0;
  } catch {
    console.error(fail("git commit ist fehlgeschlagen – hat ein Hook gemeckert?"));
    return 1;
  }
}

export function registerCommitCommand(program: Command): void {
  program
    .command("commit")
    .description("Schlägt aus deinem staged Diff eine Commit-Message vor und committet auf Wunsch direkt")
    .option("-y, --yes", "ohne Rückfrage committen", false)
    .action(async (options: { yes: boolean }) => {
      process.exitCode = await runCommit({ yes: options.yes });
    });
}
