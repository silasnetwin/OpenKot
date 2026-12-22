import chalk from "chalk";
import { bold, brand } from "../lib/ui.js";
import { EFFORT_INFO, EFFORT_LEVELS, type EffortLevel } from "../agent/config.js";
import { padAnsi, truncateAnsi } from "./ansi.js";
import { renderBox } from "./box.js";

/**
 * Kompakte Auswahlkarte für /effort: vier Stufen mit deutschen Erklärungen,
 * bedienbar per Ziffern 1–4, Pfeiltasten, Enter und Mausklick. Reine
 * Render-/Key-Logik – der Aufrufer (chat.ts) speichert die Wahl.
 */

export interface EffortOption {
  id: EffortLevel;
  label: string;
  description: string;
}

export const EFFORT_OPTIONS: readonly EffortOption[] = EFFORT_LEVELS.map((level) => ({
  id: level,
  label: EFFORT_INFO[level].label,
  description: EFFORT_INFO[level].description,
}));

export interface EffortMenuState {
  index: number;
  /** Absolute Position der Karte (0-basiert, bereits geklemmt). */
  x: number;
  y: number;
}

export function createEffortMenu(current: EffortLevel, x: number, y: number): EffortMenuState {
  const found = EFFORT_OPTIONS.findIndex((option) => option.id === current);
  return { index: Math.max(0, found), x, y };
}

export function effortMenuWidth(width: number): number {
  return Math.min(66, Math.max(46, width - 12));
}

/** Höhe in Zeilen: Rahmen (2) + 2 Zeilen pro Stufe + Hairline + Hinweis. */
export function effortMenuLineCount(): number {
  return 2 + EFFORT_OPTIONS.length * 2 + 2;
}

/** Karte mit aktiver Auswahl; die gespeicherte Stufe trägt ein ✓. */
export function renderEffortMenu(
  state: EffortMenuState,
  current: EffortLevel,
  width: number,
): string[] {
  const boxWidth = effortMenuWidth(width);
  const inner = boxWidth - 2;
  const rows: string[] = [];
  for (const [index, option] of EFFORT_OPTIONS.entries()) {
    const active = index === state.index;
    const marker = active ? brand.amber("▸") : " ";
    const number = chalk.gray(`[${index + 1}]`);
    const label = active ? bold(brand.white(`${option.label} (${option.id})`)) : brand.white(`${option.label} (${option.id})`);
    const check = option.id === current ? brand.amber(" ✓") : "";
    rows.push(padAnsi(` ${marker} ${number} ${label}${check}`, inner));
    rows.push(
      padAnsi(`       ${chalk.gray(truncateAnsi(option.description, Math.max(8, inner - 8)))}`, inner),
    );
  }
  rows.push(brand.hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
  rows.push(padAnsi(chalk.gray(" ↑↓ wählen · 1–4 direkt · Enter übernehmen · Esc schließt"), inner));
  return renderBox(" DENKTIEFE ", rows, boxWidth);
}

/** Liegt der Klick auf einer Stufe der Karte? x/y sind 0-basiert. */
export function effortMenuHitTest(
  x: number,
  y: number,
  width: number,
  state: EffortMenuState,
): number | null {
  const boxWidth = effortMenuWidth(width);
  if (x < state.x || x >= state.x + boxWidth) return null;
  const localY = y - state.y;
  // Zeile 0 = Rahmen, danach je Stufe 2 Zeilen (Name + Erklärung).
  const index = Math.floor((localY - 1) / 2);
  return localY >= 1 && index >= 0 && index < EFFORT_OPTIONS.length ? index : null;
}
