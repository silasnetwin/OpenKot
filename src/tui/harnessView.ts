import chalk from "chalk";
import type { DetectedHarness, HarnessId } from "../agent/harness.js";
import { bold, brand } from "../lib/ui.js";
import { padAnsi } from "./ansi.js";
import { renderBox } from "./box.js";

/**
 * /harnesses: erkannte Abo-CLIs als Engine für den aktuellen Tab wählen.
 * openKot selbst steht als erster Eintrag in der Liste.
 */

export interface HarnessViewState {
  index: number;
  status: string | null;
}

export interface HarnessEntry {
  /** null = openKot (eingebautes Modell). */
  id: HarnessId | null;
  name: string;
  description: string;
  installed: boolean;
}

/** openKot zuerst, dann alle erkannten Harness-CLIs. */
export function harnessEntries(harnesses: readonly DetectedHarness[]): HarnessEntry[] {
  return [
    { id: null, name: "openKot", description: "eingebautes Modell & Tools", installed: true },
    ...harnesses.map((harness) => ({
      id: harness.id,
      name: harness.name,
      description: harness.description,
      installed: harness.installed,
    })),
  ];
}

export function renderHarnessBox(
  harnesses: readonly DetectedHarness[],
  activeEngine: HarnessId | null,
  state: HarnessViewState,
  width: number,
): string[] {
  const boxWidth = Math.min(80, Math.max(52, width - 12));
  const inner = boxWidth - 2;
  const entries = harnessEntries(harnesses);
  const rows: string[] = [
    padAnsi(` ${brand.amber("◆")} ${brand.white("Bring dein eigenes Abo mit")} ${chalk.gray("– erkannte CLI-Agenten")}`, inner),
    chalk.hex("#3B342B")(` ${"─".repeat(Math.max(0, inner - 2))}`),
  ];

  entries.forEach((entry, index) => {
    const active = (entry.id ?? null) === (activeEngine ?? null);
    const selected = index === state.index;
    const marker = active ? brand.amber("◆") : selected ? brand.amber("▸") : " ";
    const dot = entry.installed ? chalk.green("●") : chalk.red("●");
    const name = selected ? bold(brand.white(entry.name)) : entry.installed ? brand.white(entry.name) : chalk.gray(entry.name);
    const detail = entry.installed ? chalk.gray(entry.description) : chalk.gray("nicht installiert");
    const line = ` ${marker} ${dot} ${name}  ${detail}`;
    rows.push(selected ? chalk.bgHex("#221F1A")(padAnsi(line, inner)) : padAnsi(line, inner));
  });

  if (state.status) {
    rows.push(chalk.hex("#3B342B")(` ${"─".repeat(Math.max(0, inner - 2))}`));
    rows.push(padAnsi(` ${brand.sand(state.status)}`, inner));
  }
  rows.push(chalk.hex("#3B342B")(` ${"─".repeat(Math.max(0, inner - 2))}`));
  rows.push(padAnsi(chalk.gray(" ↑↓ wählen · Enter als Engine setzen · Esc schließt"), inner));
  return renderBox(" HARNESSES ", rows, boxWidth);
}
