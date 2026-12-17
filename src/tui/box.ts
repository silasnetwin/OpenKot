import { brand, goldGradient } from "../lib/ui.js";
import { padAnsi, truncateAnsi, visibleWidth } from "./ansi.js";

/**
 * Zeichnet ein Kästchen im Stil ╭─ Titel ─╮│╰─╯ mit exakt vorgegebener Breite.
 * Rahmen in gedämpftem Warmgrau, nur der Titel leuchtet im Amber-Gold-Verlauf.
 */
export function renderBox(title: string, rows: string[], width: number): string[] {
  const border = brand.warmGray;
  const inner = Math.max(4, width - 2);
  const titleText = ` ${goldGradient(truncateAnsi(title, Math.max(1, inner - 3)))} `;
  const titleWidth = visibleWidth(titleText);
  const topFill = Math.max(0, inner - titleWidth - 1);
  const top = `${border("╭─")}${titleText}${border(`${"─".repeat(topFill)}╮`)}`;
  const bottom = border(`╰${"─".repeat(inner)}╯`);

  const body = rows.map((row) => `${border("│")}${padAnsi(row, inner)}${border("│")}`);
  return [top, ...body, bottom];
}

/** Eine Zeile innerhalb eines Kästchens: Label links (dezent), Wert rechts (vom Aufrufer gestylt). */
export function statRow(label: string, value: string, innerWidth: number): string {
  const labelText = brand.label(label);
  const content = Math.max(1, innerWidth - 2);
  const gap = Math.max(1, content - visibleWidth(labelText) - visibleWidth(value));
  return ` ${labelText}${" ".repeat(gap)}${value} `;
}

/** Volle Zeile ohne Rand (für Hinweise im Sidebar-Bereich). */
export function plainRow(text: string, innerWidth: number): string {
  return padAnsi(` ${text} `, innerWidth);
}
