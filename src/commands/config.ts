import { log } from "@clack/prompts";
import type { Command } from "commander";
import { configPath, describeModel, loadConfig, saveConfig } from "../agent/config.js";
import { connectProvider } from "../tui/connect.js";

export async function runConfigWizard(): Promise<number> {
  if (!process.stdin.isTTY) {
    const config = loadConfig();
    log.info(`Config: ${configPath()}`);
    log.info(`Aktiv:  ${describeModel(config)}`);
    log.info("Ohne TTY gibt es keinen Assistenten – nutze CK_PROVIDER, CK_MODEL und die API-Key-Env-Variablen.");
    return 0;
  }

  const current = loadConfig();
  const next = await connectProvider(current);
  if (!next) return 0;

  saveConfig(next);
  log.success(`Config gespeichert – aktiv: ${describeModel(next)}`);
  return 0;
}

export function registerConfigCommand(program: Command): void {
  program
    .command("config")
    .description("Interaktiver Setup-Assistent für Provider, Modell und API-Key (~/.config/openkot/config.json)")
    .action(async () => {
      process.exitCode = await runConfigWizard();
    });
}
