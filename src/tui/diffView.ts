import chalk from "chalk";
import type { FileChange } from "../lib/git.js";
import { bold, brand } from "../lib/ui.js";
import { padAnsi, stripAnsi, truncateAnsi, visibleWidth } from "./ansi.js";
import { renderBox } from "./box.js";

/**
 * Interaktiver Diff-Viewer: Dateiliste links, Unified-Diff rechts.
 */

export interface DiffFileEntry extends FileChange {
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
}

export interface DiffViewState {
  files: DiffFileEntry[];
  index: number;
  scroll: number;
  lines: string[];
  title: string;
  status: string | null;
  /** Bestätigungsmodus für Dateiverwurf. */
  confirmDiscard: boolean;
}

const MAX_DIFF_LINES = 5000;

export function colorizeDiff(diff: string): string[] {
  const out: string[] = [];
  for (const line of diff.split(/\r?\n/)) {
    if (out.length >= MAX_DIFF_LINES) {
      out.push(chalk.gray("… (Diff gekürzt)"));
      break;
    }
    if (/^diff --git/.test(line)) out.push(bold(brand.white(line)));
    else if (/^(index |--- |\+\+\+ |new file|deleted file|similarity|rename |old mode|new mode)/.test(line))
      out.push(brand.sand(line));
    else if (line.startsWith("@@")) out.push(brand.amber(line));
    else if (line.startsWith("+")) out.push(chalk.green(line));
    else if (line.startsWith("-")) out.push(brand.coral(line));
    else out.push(chalk.gray(line));
  }
  if (out.length === 0) out.push(chalk.gray("(keine Änderungen)"));
  return out;
}

export function createDiffView(
  files: DiffFileEntry[],
  diff: string,
  title = "Arbeitskopie",
  index = 0,
): DiffViewState {
  return {
    files,
    index: Math.max(0, Math.min(index, Math.max(0, files.length - 1))),
    scroll: 0,
    lines: colorizeDiff(diff || "(keine Änderungen)"),
    title,
    status: null,
    confirmDiscard: false,
  };
}

export function setDiffContent(state: DiffViewState, diff: string, title?: string): void {
  state.lines = colorizeDiff(diff || "(keine Änderungen)");
  state.scroll = 0;
  if (title) state.title = title;
}

export function diffVisibleRows(state: DiffViewState, height = 30): { start: number; end: number; budget: number } {
  const budget = Math.max(6, height - 8);
  const maxScroll = Math.max(0, state.lines.length - budget);
  const start = Math.max(0, Math.min(state.scroll, maxScroll));
  return { start, end: Math.min(state.lines.length, start + budget), budget };
}

export function scrollDiffView(state: DiffViewState, delta: number, height = 30): void {
  const { budget } = diffVisibleRows(state, height);
  const maxScroll = Math.max(0, state.lines.length - budget);
  state.scroll = Math.max(0, Math.min(maxScroll, state.scroll + delta));
}

function statusLabel(file: DiffFileEntry): string {
  if (file.untracked) return brand.amber("?");
  if (file.status === "A") return chalk.green("A");
  if (file.status === "D") return brand.coral("D");
  return brand.sand(file.status.slice(0, 1) || "M");
}

function stageMark(file: DiffFileEntry): string {
  if (file.staged && file.unstaged) return brand.amber("±");
  if (file.staged) return chalk.green("S");
  return chalk.gray("·");
}

/** Rendert den Diff-Workspace als Box (Dateiliste links, Diff rechts). */
export function renderDiffView(state: DiffViewState, width: number, height = 30): string[] {
  const boxWidth = Math.min(Math.max(76, width - 4), 140);
  const inner = boxWidth - 2;
  const bodyHeight = Math.max(8, height - 8);
  const leftWidth = Math.max(24, Math.min(42, Math.floor(inner * 0.34)));
  const rightWidth = inner - leftWidth - 3;

  const leftRows: string[] = [];
  const maxList = bodyHeight;
  const startList = Math.max(0, Math.min(state.index - Math.floor(maxList / 2), Math.max(0, state.files.length - maxList)));
  const visibleFiles = state.files.slice(startList, startList + maxList);
  if (state.files.length === 0) {
    leftRows.push(padAnsi(chalk.gray(" keine Änderungen"), leftWidth));
  } else {
    for (let i = 0; i < visibleFiles.length; i++) {
      const file = visibleFiles[i];
      const absolute = startList + i;
      const active = absolute === state.index;
      const marker = active ? brand.amber("▸") : " ";
      const counts = `${chalk.green("+" + file.added)} ${brand.coral("-" + file.removed)}`;
      const nameWidth = Math.max(8, leftWidth - 12 - visibleWidth(counts));
      const name = truncateAnsi(file.path, nameWidth);
      const line = `${marker} ${stageMark(file)} ${statusLabel(file)} ${active ? bold(brand.white(name)) : brand.white(name)} ${counts}`;
      leftRows.push(padAnsi(truncateAnsi(line, leftWidth), leftWidth));
    }
  }
  while (leftRows.length < bodyHeight) leftRows.push(padAnsi("", leftWidth));

  const { start, end } = diffVisibleRows(state, height);
  const rightRows: string[] = [];
  const header = state.files[state.index]
    ? `${state.files[state.index].path}  ${chalk.green("+" + state.files[state.index].added)} ${brand.coral("-" + state.files[state.index].removed)}`
    : "Keine Datei gewählt";
  rightRows.push(padAnsi(truncateAnsi(brand.sand(header), rightWidth), rightWidth));
  rightRows.push(padAnsi(chalk.hex("#3B342B")("─".repeat(Math.max(1, rightWidth))), rightWidth));
  const diffBudget = Math.max(1, bodyHeight - 2);
  const slice = state.lines.slice(start, start + diffBudget);
  for (const line of slice) rightRows.push(padAnsi(truncateAnsi(line, rightWidth), rightWidth));
  while (rightRows.length < bodyHeight) rightRows.push(padAnsi("", rightWidth));

  const rows: string[] = [];
  rows.push(
    padAnsi(
      `${bold(brand.white(" Dateien"))}${" ".repeat(Math.max(1, leftWidth - 8))}${chalk.hex("#3B342B")("│")} ${bold(brand.white("Diff"))}`,
      inner,
    ),
  );
  rows.push(padAnsi(chalk.hex("#3B342B")("─".repeat(inner)), inner));
  for (let i = 0; i < bodyHeight; i++) {
    rows.push(`${leftRows[i]} ${chalk.hex("#3B342B")("│")} ${rightRows[i]}`);
  }
  rows.push(padAnsi(chalk.hex("#3B342B")("─".repeat(inner)), inner));

  const pos = `${Math.min(start + 1, Math.max(1, state.lines.length))}/${state.lines.length}`;
  const filePos = state.files.length > 0 ? `${state.index + 1}/${state.files.length}` : "0/0";
  if (state.confirmDiscard) {
    rows.push(padAnsi(brand.coral(` Änderungen an ${state.files[state.index]?.path ?? "Datei"} verwerfen? [J] Ja  [N] Nein`), inner));
  } else {
    rows.push(padAnsi(chalk.gray(` Datei ${filePos}  Diff ${pos}  S: staged  ·: offen  ±: gemischt`), inner));
  }
  const status = state.status ? `  ${brand.sand(truncateAnsi(state.status, Math.max(10, inner - 70)))}` : "";
  rows.push(padAnsi(chalk.gray(" ↑↓ Datei  PgUp/PgDn Scroll  [S] Stage  [X] Verwerfen  [C] Commit  [Esc] Schließen") + status, inner));

  const title = ` ÄNDERUNGEN · ${state.title} `;
  return renderBox(title, rows, boxWidth);
}

/** Dateiauswahl per Klick in der linken Spalte (0-basierte frame coords relativ zum Modal-Inhalt nicht nötig). */
export function diffFileAtRow(state: DiffViewState, rowInBody: number, height = 30): number | null {
  const bodyHeight = Math.max(8, height - 8);
  if (rowInBody < 0 || rowInBody >= bodyHeight) return null;
  const maxList = bodyHeight;
  const startList = Math.max(0, Math.min(state.index - Math.floor(maxList / 2), Math.max(0, state.files.length - maxList)));
  const idx = startList + rowInBody;
  return idx >= 0 && idx < state.files.length ? idx : null;
}
