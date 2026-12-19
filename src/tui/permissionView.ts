import chalk from "chalk";
import { bold, brand } from "../lib/ui.js";
import type { PermissionMode } from "../agent/config.js";
import { padAnsi, truncateAnsi } from "./ansi.js";
import { renderBox } from "./box.js";

/**
 * Zugriffs-Pill an der Eingabebox plus Popup mit den drei Stufen:
 * ask (Genehmigung anfordern), auto (Für mich genehmigen) und full
 * (Uneingeschränkter Zugriff). Der Wert liegt dauerhaft in config.json.
 */

export interface PermissionOption {
  id: PermissionMode;
  label: string;
  description: string;
}

export const PERMISSION_OPTIONS: readonly PermissionOption[] = [
  {
    id: "ask",
    label: "Genehmigung anfordern",
    description: "fragt bei Löschungen, Shell-Befehlen und externen Pfaden immer nach",
  },
  {
    id: "auto",
    label: "Für mich genehmigen",
    description: "bearbeitet Projektdateien direkt, fragt nur bei Shell und externen Pfaden",
  },
  {
    id: "full",
    label: "Uneingeschränkter Zugriff",
    description: "führt Datei- und Shell-Aktionen sofort aus – dauerhaft gespeichert",
  },
];

export function permissionLabel(mode: PermissionMode): string {
  return PERMISSION_OPTIONS.find((option) => option.id === mode)?.label ?? "Für mich genehmigen";
}

/** Kompakter klickbarer Pill für die Eingabebox (full in der Akzentfarbe). */
export function renderPermissionPill(mode: PermissionMode): string {
  const label = `▸ ${permissionLabel(mode)}`;
  if (mode === "full") return bold(brand.amber(label));
  if (mode === "auto") return brand.sand(label);
  return chalk.gray(label);
}

export interface PermissionMenuState {
  index: number;
  /** Absolute Position des Popups (0-basiert, bereits geklemmt). */
  x: number;
  y: number;
}

export function createPermissionMenu(mode: PermissionMode, x: number, y: number): PermissionMenuState {
  const found = PERMISSION_OPTIONS.findIndex((option) => option.id === mode);
  return { index: Math.max(0, found), x, y };
}

const MENU_WIDTH = 68;

export function permissionMenuWidth(width: number): number {
  return Math.min(MENU_WIDTH, Math.max(48, width - 12));
}

/** Höhe in Zeilen: Rahmen (2) + 2 Zeilen pro Option + Hairline + Hinweis. */
export function permissionMenuLineCount(): number {
  return 2 + PERMISSION_OPTIONS.length * 2 + 2;
}

/** Popup über der Eingabebox – aktive Auswahl markiert, aktiver Modus mit ✓. */
export function renderPermissionMenu(
  state: PermissionMenuState,
  mode: PermissionMode,
  width: number,
): string[] {
  const boxWidth = permissionMenuWidth(width);
  const inner = boxWidth - 2;
  const rows: string[] = [];
  for (const [index, option] of PERMISSION_OPTIONS.entries()) {
    const active = index === state.index;
    const marker = active ? brand.amber("▸") : " ";
    const label = active ? bold(brand.white(option.label)) : brand.white(option.label);
    const check = option.id === mode ? brand.amber(" ✓") : "";
    rows.push(padAnsi(` ${marker} ${label}${check}`, inner));
    rows.push(padAnsi(`     ${chalk.gray(truncateAnsi(option.description, Math.max(8, inner - 6)))}`, inner));
  }
  rows.push(brand.hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
  rows.push(padAnsi(chalk.gray(" ↑↓ wählen · Enter übernehmen · Esc schließt"), inner));
  return renderBox(" ZUGRIFF ", rows, boxWidth);
}

/** Liegt der Klick auf einer Optionszeile des Popups? x/y sind 0-basiert. */
export function permissionMenuHitTest(
  x: number,
  y: number,
  width: number,
  state: PermissionMenuState,
): number | null {
  const boxWidth = permissionMenuWidth(width);
  if (x < state.x || x >= state.x + boxWidth) return null;
  const localY = y - state.y;
  // Zeile 0 = Rahmen, danach je Option 2 Zeilen.
  const index = Math.floor((localY - 1) / 2);
  return localY >= 1 && index >= 0 && index < PERMISSION_OPTIONS.length ? index : null;
}
