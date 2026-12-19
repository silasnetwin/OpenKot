import chalk from "chalk";
import { relativeTime, type ContextFileInfo } from "../agent/contextFile.js";
import { bold, brand } from "../lib/ui.js";
import { padAnsi, truncateAnsi } from "./ansi.js";
import { renderBox } from "./box.js";

/** Schwebendes In-App-Modal für CONTEXT.md – ohne Screen-Clear, ohne Emojis. */

export interface ContextViewState {
  scroll: number;
  status: string | null;
  syncing: boolean;
}

const hairline = (text: string): string => brand.hairline(text);

function styleLine(line: string): string {
  if (/^#\s/.test(line)) return bold(brand.amber(line));
  if (/^##\s/.test(line)) return bold(brand.sand(line));
  if (/^>\s?/.test(line)) return chalk.gray(line);
  if (/^[-*]\s/.test(line)) return brand.white(line);
  return chalk.gray(line);
}

export function renderContextBox(
  info: ContextFileInfo,
  displayPath: string,
  state: ContextViewState,
  width: number,
  height = 30,
): string[] {
  const boxWidth = Math.min(92, Math.max(56, width - 12));
  const inner = boxWidth - 2;
  const rows: string[] = [];
  const scope = info.location.scope === "global" ? "global (Fallback)" : "Projekt";

  rows.push(
    padAnsi(` ${brand.amber("◆")} ${brand.white(displayPath)}  ${chalk.gray(scope)}`, inner),
  );
  rows.push(
    padAnsi(
      ` ${chalk.gray(
        info.exists
          ? `aktualisiert ${relativeTime(info.updatedAt ?? Date.now())} · ${info.content.split(/\r?\n/).length} Zeilen`
          : "noch nicht angelegt – [I] legt die Vorlage an",
      )}`,
      inner,
    ),
  );
  rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));

  const reserved = 6 + (state.status ? 2 : 0) + (state.syncing ? 1 : 0);
  const budget = Math.max(4, height - 8 - reserved);
  const lines = info.content ? info.content.replace(/\r\n/g, "\n").split("\n") : [];
  const maxScroll = Math.max(0, lines.length - budget);
  const scroll = Math.min(Math.max(0, state.scroll), maxScroll);
  if (lines.length === 0) {
    rows.push(padAnsi(chalk.gray(" (leer) – [I] legt die Vorlage an."), inner));
  } else {
    for (const line of lines.slice(scroll, scroll + budget)) {
      rows.push(padAnsi(` ${truncateAnsi(styleLine(line), Math.max(8, inner - 2))}`, inner));
    }
    if (lines.length > budget) {
      rows.push(
        padAnsi(chalk.gray(`   ${scroll + 1}–${Math.min(lines.length, scroll + budget)} von ${lines.length} Zeilen`), inner),
      );
    }
  }

  if (state.syncing) {
    rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
    rows.push(padAnsi(` ${brand.amber("▏")} ${chalk.gray("Analysiere den Chat-Verlauf …")}`, inner));
  }
  if (state.status) {
    rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
    rows.push(padAnsi(` ${brand.sand(truncateAnsi(state.status, Math.max(8, inner - 4)))}`, inner));
  }

  rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
  rows.push(
    padAnsi(
      ` ${brand.amber("[E]")} ${chalk.gray("Bearbeiten")}  ${brand.amber("[U]")} ${chalk.gray("Jetzt aus Chat aktualisieren")}`,
      inner,
    ),
  );
  rows.push(
    padAnsi(
      ` ${brand.amber("[R]")} ${chalk.gray("Zurücksetzen")}  ${chalk.gray("↑↓ scrollen · [Esc] Schließen")}`,
      inner,
    ),
  );
  return renderBox("PROJEKT-KONTEXT · CONTEXT.md", rows, boxWidth);
}
