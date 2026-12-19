import chalk from "chalk";
import { bold, brand } from "../lib/ui.js";
import { padAnsi, truncateAnsi } from "./ansi.js";
import { renderBox } from "./box.js";

/** In-App-Verwaltung der Prompt-Warteschlange (kein clack, kein Screen-Clear). */

export interface QueuedPromptView {
  id: number;
  text: string;
  createdAt: number;
}

export interface QueueViewState {
  index: number;
  mode: "list" | "edit";
  draft: string;
  status: string | null;
}

export interface QueueViewInput {
  items: readonly QueuedPromptView[];
  paused: boolean;
  hold: boolean;
  state: QueueViewState;
  width: number;
  height?: number;
}

const hairline = (text: string): string => brand.hairline(text);
const selectionBg = (text: string): string => brand.selection(text);

function headerLine(label: string, right: string, inner: number): string {
  const left = ` ${bold(brand.amber(label))}`;
  const rightText = chalk.gray(right);
  const gap = Math.max(1, inner - left.length - rightText.length - 1);
  return padAnsi(`${left}${" ".repeat(gap)}${rightText} `, inner);
}

/** Rendert das Queue-Modal mit Liste, Editierfeld und Status. */
export function renderQueueBox(input: QueueViewInput): string[] {
  const { items, state, width } = input;
  const boxWidth = Math.min(84, Math.max(56, width - 12));
  const inner = boxWidth - 2;
  const rows: string[] = [];
  const flags = [input.paused ? "PAUSIERT" : "läuft", input.hold ? "ANGEHALTEN" : ""].filter(Boolean).join(" · ");

  rows.push(headerLine(`WARTESCHLANGE (${items.length})`, flags, inner));
  rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));

  const reserved = 4 + (state.mode === "edit" ? 2 : 0) + (state.status ? 2 : 0);
  const budget = Math.max(3, (input.height ?? 30) - 10 - reserved);
  if (items.length === 0) {
    rows.push(padAnsi(chalk.gray(" Keine Nachrichten in der Queue – während einer Antwort einfach tippen und Enter."), inner));
  } else {
    const start = Math.max(0, Math.min(state.index - Math.floor(budget / 2), Math.max(0, items.length - budget)));
    for (const [offset, item] of items.slice(start, start + budget).entries()) {
      const index = start + offset;
      const active = index === state.index && state.mode === "list";
      const marker = active ? brand.amber("▸") : " ";
      const preview = truncateAnsi(item.text.replace(/\s+/g, " "), Math.max(12, inner - 10));
      const line = ` ${marker} ${chalk.gray(`${index + 1}.`)} ${brand.white(preview)}`;
      rows.push(active ? selectionBg(padAnsi(line, inner)) : padAnsi(line, inner));
    }
    if (items.length > budget) {
      rows.push(padAnsi(chalk.gray(`   ${state.index + 1} von ${items.length}`), inner));
    }
  }

  if (state.mode === "edit") {
    rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
    rows.push(padAnsi(` ${brand.amber("›")} ${brand.white(state.draft)}${brand.amber("▏")}`, inner));
    rows.push(padAnsi(chalk.gray(" Enter speichert · Esc bricht ab"), inner));
  }

  if (state.status) {
    rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
    rows.push(padAnsi(` ${brand.sand(truncateAnsi(state.status, Math.max(8, inner - 4)))}`, inner));
  }

  rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
  rows.push(
    padAnsi(
      ` ${brand.amber("[E]")} ${chalk.gray("Bearbeiten")}  ${brand.amber("[K/J]")} ${chalk.gray("Hoch/Runter")}  ${brand.amber("[D]")} ${chalk.gray("Löschen")}  ${brand.amber("[P]")} ${chalk.gray(input.paused ? "Weiter" : "Pause")}  ${brand.amber("[C]")} ${chalk.gray("Leeren")}  ${chalk.gray("[Esc] Schließen")}`,
      inner,
    ),
  );
  return renderBox("PROMPT-QUEUE", rows, boxWidth);
}
