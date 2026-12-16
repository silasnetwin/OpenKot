#!/usr/bin/env node
import { Command, CommanderError } from "commander";
import { createRequire } from "node:module";
import { ConfigError } from "./agent/config.js";
import { registerCheckCommand } from "./commands/check.js";
import { registerCleanCommand } from "./commands/clean.js";
import { registerCommitCommand } from "./commands/commit.js";
import { registerConfigCommand } from "./commands/config.js";
import { registerInstallIconCommand } from "./commands/installIcon.js";
import { registerWasMachtCommand } from "./commands/wasMacht.js";
import { openKumpelBanner } from "./lib/banner.js";
import { fail, hint } from "./lib/ui.js";
import { runChatOnce, startTui } from "./tui/app.js";

const require = createRequire(import.meta.url);
const pkg = require("../package.json") as { version: string };

const program = new Command();

program
  .name("ck")
  .description(
    "CodeKumpel – dein interaktiver AI-Agent im Terminal: chatten, Code prüfen, committen, aufräumen (ck ohne Argumente startet die TUI)",
  )
  .version(pkg.version, "-v, --version", "Version anzeigen")
  .helpOption("-h, --help", "Hilfe anzeigen")
  .addHelpText("before", () => `\n${openKumpelBanner()}\n`);

registerCheckCommand(program);
registerCommitCommand(program);
registerCleanCommand(program);
registerWasMachtCommand(program);
registerConfigCommand(program);
registerInstallIconCommand(program);

for (const command of program.commands) {
  command.helpOption("-h, --help", "Hilfe anzeigen");
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

program.action(async () => {
  // Kein Argument: TUI im Terminal, sonst eine Runde über piped stdin.
  if (!process.stdin.isTTY) {
    const input = await readStdin();
    if (input.trim()) {
      process.exitCode = await runChatOnce(input.trim());
      return;
    }
    program.outputHelp();
    return;
  }
  await startTui();
});

program.parseAsync(process.argv).catch((error: unknown) => {
  if (error instanceof CommanderError && error.exitCode === 0) return;

  if (error instanceof ConfigError) {
    const [first, ...rest] = error.message.split("\n");
    console.error(fail(first));
    for (const line of rest) console.error(hint(line));
    process.exitCode = 1;
    return;
  }

  const message = error instanceof Error ? error.message : String(error);
  console.error(fail(`Ups, da ist was schiefgelaufen: ${message}`));
  process.exitCode = 1;
});
