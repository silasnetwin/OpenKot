import type { Command } from "commander";
import { loadConfig, ollamaBaseURL } from "../agent/config.js";
import { formatGB, recommendModel, scanHardware } from "../lib/hardwareScan.js";
import { startTui } from "../tui/app.js";

/**
 * `ok setup`: im Terminal der volle Setup-Assistent (TUI-Modal), ohne TTY
 * nur der Hardware-Scan als Bericht.
 */
export async function runSetupCommand(): Promise<number> {
  if (process.stdin.isTTY && process.stdout.isTTY) {
    await startTui({ openSetup: true });
    return 0;
  }

  const config = loadConfig();
  const hardware = await scanHardware(ollamaBaseURL(config));
  const recommendation = recommendModel(hardware);
  const memory = hardware.gpu.vramBytes !== null ? formatGB(hardware.gpu.vramBytes) : null;
  const lines = [
    `System-Scan (${hardware.platformLabel})`,
    `  CPU     ${hardware.cpu} · ${hardware.cores} Kerne · ${hardware.arch}`,
    `  GPU     ${hardware.gpu.name}${memory ? ` · ${memory} ${hardware.appleSilicon ? "Unified Memory" : "VRAM"}` : ""}`,
    `  RAM     ${formatGB(hardware.totalRam)} · frei ${formatGB(hardware.freeRam)}`,
    `  Disk    ${formatGB(hardware.freeDisk)} frei`,
    `  Ollama  ${hardware.ollama.installed ? (hardware.ollama.running ? `läuft · ${hardware.ollama.models.length} Modelle` : "installiert · Dienst aus") : "nicht installiert"}`,
    "",
    `Empfehlung: ${recommendation.model} (~${recommendation.sizeGB} GB)`,
    `  ${recommendation.reason}`,
    "",
    "Im Terminal startet `ok setup` den interaktiven Assistenten.",
  ];
  console.log(lines.join("\n"));
  return 0;
}

export function registerSetupCommand(program: Command): void {
  program
    .command("setup")
    .description("Hardware-Scan & Auto-Setup: Ollama installieren/starten und das empfohlene Modell laden")
    .action(async () => {
      process.exitCode = await runSetupCommand();
    });
}
