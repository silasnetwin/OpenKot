import chalk from "chalk";
import { brand } from "../lib/ui.js";
import { padAnsi, truncateAnsi, visibleWidth } from "./ansi.js";

/** Kompakte Warteschlangen-Leiste über der Eingabe – Karten-Design ohne Flackern. */

export interface QueueBarItem {
  text: string;
}

export interface QueueBarState {
  items: QueueBarItem[];
  /** Aktuell markierter Eintrag (Alt+↑/↓). */
  index: number;
  paused: boolean;
  /** Nach Abbruch angehalten, bis der User weiter macht. */
  hold: boolean;
}

const BAR_BG = "#16161A";
const MAX_SHOWN = 3;

function background(text: string): string {
  const paint = chalk.bgHex(BAR_BG);
  // Resets im Inhalt würden den Hintergrund beenden – neu öffnen.
  return text.includes("\x1b[0m")
    ? text.split("\x1b[0m").map((part) => paint(part)).join("\x1b[0m")
    : paint(text);
}

function cardRow(content: string, width: number): string {
  const inner = Math.max(1, width - 1);
  const styled = background(truncateAnsi(content, inner));
  return `${brand.amber("┃")}${styled}${background(" ".repeat(Math.max(0, inner - visibleWidth(styled))))}`;
}

/** Zeilen der Queue-Leiste: Header mit Shortcuts, dann nummerierte Vorschauen. */
export function queueBarLines(state: QueueBarState, width: number): string[] {
  if (state.items.length === 0) return [];
  const count = state.items.length;
  const flags = [state.paused ? "PAUSIERT" : "", state.hold ? "ANGEHALTEN" : ""].filter(Boolean).join(" · ");
  // Bei schmalem Panel (Sidebar an) nur die Anzahl – Shortcuts stehen in /queue.
  const shortcuts = width >= 84 ? `  ${chalk.gray("[Alt+↑/↓] Sortieren · [Alt+X] Löschen · [Alt+E] Editor")}` : "";
  const header = ` ${brand.amber("▸")} ${chalk.bold(brand.white(`WARTESCHLANGE (${count})`))}${
    flags ? `  ${brand.sand(flags)}` : ""
  }${shortcuts}`;
  const lines = [cardRow(header, width)];

  const index = Math.max(0, Math.min(state.index, count - 1));
  const start = Math.max(0, Math.min(index - 1, count - MAX_SHOWN));
  for (const [offset, item] of state.items.slice(start, start + MAX_SHOWN).entries()) {
    const position = start + offset;
    const active = position === index;
    const marker = active ? brand.amber("▸") : " ";
    const number = chalk.gray(`${position + 1}.`);
    const preview = truncateAnsi(item.text.replace(/\s+/g, " "), Math.max(8, width - 12));
    lines.push(cardRow(` ${marker} ${number} ${active ? brand.white(preview) : chalk.gray(preview)}`, width));
  }
  if (count > MAX_SHOWN) {
    lines.push(cardRow(chalk.gray(`   +${count - MAX_SHOWN} weitere · /queue öffnet die Liste`), width));
  }
  return lines;
}

/** Kurze Ein-Zeilen-Zusammenfassung für Statusmeldungen. */
export function queueSummary(state: QueueBarState): string {
  const flags = [state.paused ? "pausiert" : "", state.hold ? "angehalten" : ""].filter(Boolean).join(", ");
  return `${state.items.length} Nachricht${state.items.length === 1 ? "" : "en"} in der Queue${flags ? ` (${flags})` : ""}`;
}

/** Verschiebt einen Eintrag und liefert den neuen Index (geklemmt). */
export function moveQueueIndex<T>(items: T[], index: number, delta: number): number {
  const target = Math.max(0, Math.min(items.length - 1, index + delta));
  if (target === index || index < 0 || index >= items.length) return index;
  const [entry] = items.splice(index, 1);
  items.splice(target, 0, entry);
  return target;
}

/** Entfernt einen Eintrag und liefert den geklemmten Folge-Index. */
export function removeQueueIndex<T>(items: T[], index: number): number {
  if (index < 0 || index >= items.length) return index;
  items.splice(index, 1);
  return Math.max(0, Math.min(index, items.length - 1));
}
