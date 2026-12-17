import chalk from "chalk";
import { bold, brand } from "../lib/ui.js";
import { padAnsi, truncateAnsi } from "./ansi.js";
import { renderBox } from "./box.js";

/**
 * Schwebender Inline-Diff-Viewer für /diff: farbiger Unified-Diff aller
 * Änderungen im Arbeitsbaum, scrollbar direkt in der TUI.
 */

export interface DiffViewState {
  lines: string[];
  scroll: number;
  /** Quelle für [r] neu laden (Arbeitskopie/Staged). */
  title: string;
}

const MAX_DIFF_LINES = 5000;

/** Färbt einen Unified-Diff edel ein: + grün, − korall, @@ amber, Header sand. */
export function colorizeDiff(diff: string): string[] {
  const out: string[] = [];
  for (const line of diff.split(/\r?\n/)) {
    if (out.length >= MAX_DIFF_LINES) {
      out.push(chalk.gray("… (Diff gekürzt)"));
      break;
    }
    if (/^diff --git/.test(line)) out.push(bold(brand.white(line)));
    else if (/^(index |--- |\+\+\+ |new file|deleted file|similarity|rename |old mode|new mode)/.test(line)) out.push(brand.sand(line));
    else if (line.startsWith("@@")) out.push(brand.amber(line));
    else if (line.startsWith("+")) out.push(chalk.green(line));
    else if (line.startsWith("-")) out.push(brand.coral(line));
    else out.push(chalk.gray(line));
  }
  return out;
}

export function createDiffView(diff: string, title = "Arbeitskopie"): DiffViewState {
  return { lines: colorizeDiff(diff || "(keine Änderungen)"), scroll: 0, title };
}

/** Sichtbarer Zeilenbereich bei gegebener Boxhöhe – auch fürs Scroll-Klemmen. */
export function diffVisibleRows(state: DiffViewState, height = 30): { start: number; end: number; budget: number } {
  const budget = Math.max(6, height - 9);
  const maxScroll = Math.max(0, state.lines.length - budget);
  const start = Math.max(0, Math.min(state.scroll, maxScroll));
  return { start, end: Math.min(state.lines.length, start + budget), budget };
}

export function scrollDiffView(state: DiffViewState, delta: number, height = 30): void {
  const { budget } = diffVisibleRows(state, height);
  const maxScroll = Math.max(0, state.lines.length - budget);
  state.scroll = Math.max(0, Math.min(maxScroll, state.scroll + delta));
}

/** Rendert den Diff als Box mit Scroll-Fenster und Positionsanzeige. */
export function renderDiffView(state: DiffViewState, width: number, height = 30): string[] {
  const boxWidth = Math.min(120, Math.max(56, width - 8));
  const inner = boxWidth - 2;
  const { start, end } = diffVisibleRows(state, height);
  const maxScroll = Math.max(0, state.lines.length - Math.max(6, height - 9));
  const more = start > 0 ? [`${chalk.gray(`  ↑ ${start} weitere`)}`] : [];
  const rest = end < state.lines.length ? [`${chalk.gray(`  ↓ ${state.lines.length - end} weitere`)}`] : [];
  const rows = [
    ...more,
    ...state.lines.slice(start, end).map((line) => padAnsi(truncateAnsi(line, inner), inner)),
    ...rest,
  ];
  const position = `${Math.min(state.scroll + 1, Math.max(1, state.lines.length))}/${state.lines.length}`;
  rows.push(padAnsi(chalk.hex("#3B342B")(` ${"─".repeat(Math.max(0, inner - 2))}`), inner));
  rows.push(
    padAnsi(
      chalk.gray(` ↑↓ scrollen · PgUp/PgDn · [r] neu laden · Esc schließt   ${position}${maxScroll ? "" : ""}`),
      inner,
    ),
  );
  return renderBox(` DIFF · ${state.title} `, rows, boxWidth);
}
