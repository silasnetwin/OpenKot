#!/usr/bin/env node
// WICHTIG: allererster Import – patcht child_process, bevor andere Pakete laden.
import "./lib/procHookInstall.js";
import { Command, CommanderError } from "commander";
import { createRequire } from "node:module";
import { ConfigError } from "./agent/config.js";
import { describeAgentError } from "./agent/errors.js";
import { registerCheckCommand } from "./commands/check.js";
import { registerCleanCommand } from "./commands/clean.js";
import { registerCommitCommand } from "./commands/commit.js";
import { registerConfigCommand } from "./commands/config.js";
import { registerInstallIconCommand } from "./commands/installIcon.js";
import { registerSetupCommand } from "./commands/setup.js";
import { registerUpdateCommand } from "./commands/update.js";
import { registerWasMachtCommand } from "./commands/wasMacht.js";
import { openKotBanner } from "./lib/banner.js";
import { fail, hint } from "./lib/ui.js";
import { runChatOnce, startTui } from "./tui/app.js";
import { installTerminalGuards } from "./tui/term.js";

const require = createRequire(import.meta.url);
const pkg = require("../package.json") as { version: string };

// Bei Ctrl+C, SIGTERM, Crash oder process.exit verlässt das Terminal immer
// sauber den Alt-Screen (Maus aus, Paste aus, Cursor sichtbar, Raw Mode aus).
installTerminalGuards();

const program = new Command();

program
  .name("ok")
  .description(
    "openKot – dein interaktiver AI-Agent im Terminal: chatten, Code prüfen, committen, aufräumen (ok ohne Argumente startet die TUI)",
  )
  .version(pkg.version, "-v, --version", "Version anzeigen")
  .helpOption("-h, --help", "Hilfe anzeigen")
  .addHelpText("before", () => `\n${openKotBanner()}\n`);

registerCheckCommand(program);
registerCommitCommand(program);
registerCleanCommand(program);
registerWasMachtCommand(program);
registerConfigCommand(program);
registerSetupCommand(program);
registerUpdateCommand(program);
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

  const message = describeAgentError(error);
  console.error(fail(`Ups, da ist was schiefgelaufen: ${message}`));
  process.exitCode = 1;
});
