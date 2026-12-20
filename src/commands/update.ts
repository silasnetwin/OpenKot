import type { Command } from "commander";
import { confirm } from "../lib/prompt.js";
import { accent, bold, fail, hint, kot, ok, warn } from "../lib/ui.js";
import {
  checkForUpdate,
  detectInstallKind,
  runUpdate,
  updateStepsFor,
  type InstallInfo,
  type UpdateStep,
} from "../lib/updater.js";

/**
 * `ok update`: prüft die npm-Registry und aktualisiert openKot – je nach
 * Installationsart per Git (pull, install, build, link) oder per
 * `npm install -g openkot@latest`. Alle Befehle laufen über proc.ts.
 */

function stepLine(step: UpdateStep, phase: "start" | "done" | "failed"): string {
  if (phase === "start") return hint(`  ▸ ${step.label} …`);
  if (phase === "done") return `  ${accent("✓")} ${step.label}`;
  return fail(`  ✗ ${step.label}`);
}

export interface UpdateCommandOptions {
  yes?: boolean;
}

export async function runUpdateCommand(options: UpdateCommandOptions = {}): Promise<number> {
  console.log(hint("  ▸ Prüfe auf Updates …"));
  const info = await checkForUpdate({ useCache: false });
  if (!info.available) {
    console.log(kot(`openKot ist aktuell: v${info.current}.`));
    if (info.error) console.log(hint(`  (Versionscheck: ${info.error})`));
    return 0;
  }

  const install: InstallInfo = detectInstallKind();
  console.log(kot(`Neue Version verfügbar: ${bold(accent(`v${info.current} → v${info.latest}`))}`));
  console.log(hint(`  Erkannt: ${install.detail}`));
  for (const step of updateStepsFor(install)) console.log(hint(`  ▸ ${step.label}`));

  const shouldRun = options.yes || (await confirm(`Jetzt auf v${info.latest} aktualisieren?`, true));
  if (!shouldRun) {
    console.log(hint("Abgebrochen – nichts verändert."));
    return 0;
  }

  console.log(hint("  ▸ Das kann ein bis zwei Minuten dauern …"));
  const result = await runUpdate({
    install,
    onStep: (step, phase) => console.log(stepLine(step, phase)),
  });
  if (!result.ok) {
    const failed = result.steps.at(-1);
    console.log(fail(`Update fehlgeschlagen: ${failed?.label ?? "unbekannt"} (Exit ${failed?.code ?? "?"})`));
    for (const line of (failed?.output ?? "").trim().split(/\r?\n/).slice(-8)) console.log(hint(`  ${line}`));
    console.log(warn("Die bisherige Installation bleibt nutzbar – bitte die Meldung oben prüfen."));
    return 1;
  }
  console.log(ok(`✓ openKot wurde auf v${info.latest} aktualisiert – bitte ok kurz neu starten.`));
  return 0;
}

export function registerUpdateCommand(program: Command): void {
  program
    .command("update")
    .description("openKot auf die neueste Version aktualisieren (Git-Checkout oder globale npm-Installation)")
    .option("-y, --yes", "ohne Rückfrage aktualisieren", false)
    .action(async (options: { yes: boolean }) => {
      process.exitCode = await runUpdateCommand({ yes: options.yes });
    });
}
