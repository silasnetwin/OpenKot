import chalk from "chalk";
import { bold, brand } from "../lib/ui.js";
import { padAnsi, truncateAnsi } from "./ansi.js";
import { renderBox } from "./box.js";

/**
 * Nachrichten-Auswahl (Ctrl+E, /rewind oder Esc Esc): navigierbare Historie
 * mit Aktionen pro Turn – rückgängig, bearbeiten, löschen, neu generieren,
 * kopieren. Die Zeilen kommen fertig aus chat.ts, hier nur Layout & Scroll.
 */

export interface PickerRow {
  /** User-Nachricht (erste Zeile). */
  title: string;
  /** Erste Zeile der Antwort. */
  sub: string;
  /** Kurzinfo, z. B. "#3 · Snapshot" */
  meta: string;
  hasCheckpoint: boolean;
}

export interface MessagePickerState {
  index: number;
}

export function createMessagePicker(index = 0): MessagePickerState {
  return { index };
}

export function moveMessagePicker(state: MessagePickerState, delta: number, count: number): void {
  if (count <= 0) {
    state.index = 0;
    return;
  }
  state.index = (state.index + delta + count) % count;
}

/** Rendert die Nachrichtenliste als schwebende Box. */
export function renderMessagePicker(
  rows: readonly PickerRow[],
  state: MessagePickerState,
  width: number,
  height = 30,
): string[] {
  const boxWidth = Math.min(84, Math.max(52, width - 12));
  const inner = boxWidth - 2;
  const lines: string[] = [];

  if (rows.length === 0) {
    lines.push(padAnsi(chalk.gray(" Noch keine Nachrichten in diesem Tab."), inner));
  }

  // Platz für Rahmen, Footer und zwei Action-Zeilen.
  const budget = Math.max(3, height - 10);
  const start = Math.max(0, Math.min(state.index - Math.floor(budget / 2), Math.max(0, rows.length - budget)));
  const visible = rows.slice(start, start + budget);

  for (const [offset, row] of visible.entries()) {
    const index = start + offset;
    const active = index === state.index;
    const marker = active ? brand.amber("▸") : " ";
    const title = active ? bold(brand.white(row.title)) : brand.white(row.title);
    const snapshot = row.hasCheckpoint ? brand.sand(" Snapshot") : "";
    lines.push(padAnsi(` ${marker} ${chalk.gray(row.meta)} ${title}`, inner));
    lines.push(
      padAnsi(`     ${chalk.gray("↳")} ${chalk.gray(truncateAnsi(row.sub, Math.max(8, inner - 18)))}${snapshot}`, inner),
    );
  }

  if (rows.length > budget) {
    lines.push(padAnsi(chalk.gray(`   ${state.index + 1} von ${rows.length}`), inner));
  }

  lines.push(brand.hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
  lines.push(
    padAnsi(
      ` ${brand.amber("Enter")} ${chalk.gray("rückgängig")}  ${brand.amber("e")} ${chalk.gray("bearbeiten")}  ${brand.amber("d")} ${chalk.gray("löschen")}  ${brand.amber("r")} ${chalk.gray("neu")}  ${brand.amber("c")} ${chalk.gray("kopieren")}`,
      inner,
    ),
  );
  lines.push(padAnsi(chalk.gray(" ↑↓ wählen · Esc schließt"), inner));
  return renderBox(" NACHRICHTEN ", lines, boxWidth);
}
