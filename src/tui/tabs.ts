import chalk from "chalk";
import { bold, brand } from "../lib/ui.js";
import { activeTheme } from "../ui/themes.js";
import { truncateAnsi, visibleWidth } from "./ansi.js";

/**
 * Obere Multi-Tab-Leiste als durchgehende dunkle Bar. Der aktive Tab wird
 * mit hellerem Hintergrund und einer Gold-Linie oben/unten hervorgehoben –
 * ohne eckige Klammern. Rendering und Maus-Hit-Regionen kommen aus derselben
 * Funktion, damit Klick-Positionen exakt zur Anzeige passen.
 */

/** Drei Zeilen: Gold-Linie, Beschriftung, Gold-Linie. */
export const TAB_BAR_HEIGHT = 3;

/**
 * Gehört die 1-basierte Terminalzeile zur Tab-Leiste? Geklickt werden darf
 * die komplette dreizeilige Leiste (Labels, Goldlinien, +) – nicht nur die
 * Beschriftungszeile, sonst wirkt der Tabwechsel kaputt.
 */
export function isTabBarRow(y: number): boolean {
  return y >= 1 && y <= TAB_BAR_HEIGHT;
}

const MAX_TAB_LABEL = 18;

export type TabHit =
  | { kind: "tab"; index: number }
  | { kind: "close"; index: number }
  | { kind: "new" };

export type TabHitRegion = TabHit & { start: number; end: number };

export interface TabBarRender {
  /** Genau TAB_BAR_HEIGHT Zeilen, jede exakt `width` Spalten breit. */
  lines: string[];
  hits: TabHitRegion[];
}

type Segment =
  | { kind: "tab"; index: number; name: string; active: boolean; width: number }
  | { kind: "new"; width: number };

function shortLabel(label: string): string {
  const clean = label.replace(/[\x00-\x1f\x7f]/g, " ").trim();
  return clean.length > MAX_TAB_LABEL ? `${clean.slice(0, MAX_TAB_LABEL - 1)}…` : clean;
}

/** Füllt mit dem Leisten-Hintergrund auf und hält die Zeile exakt auf Breite. */
function fill(text: string, width: number, background: (value: string) => string): string {
  const current = visibleWidth(text);
  if (current > width) return truncateAnsi(text, width);
  return `${text}${background(" ".repeat(width - current))}`;
}

export function renderTabBar(labels: readonly string[], active: number, width: number): TabBarRender {
  const colors = activeTheme().colors;
  const background = chalk.bgHex(colors.surface);
  const activeBackground = chalk.bgHex(colors.surfaceActive);

  const segments: Segment[] = labels.map((label, index) => {
    const name = shortLabel(`${index + 1}: ${label}`);
    return { kind: "tab", index, name, active: index === active, width: visibleWidth(name) + 4 };
  });
  segments.push({ kind: "new", width: 3 });

  let top = "";
  let middle = "";
  let bottom = "";
  let x = 0;
  const hits: TabHitRegion[] = [];

  for (const segment of segments) {
    // Kein Überlauf: was nicht mehr passt, wird nicht gezeichnet.
    if (x + segment.width > width) break;

    if (segment.kind === "new") {
      top += background(" ".repeat(segment.width));
      middle += `${background(" ")}${background(chalk.gray("+"))}${background(" ")}`;
      bottom += background(" ".repeat(segment.width));
      hits.push({ kind: "new", start: x + 1, end: x + 2 });
      x += segment.width;
      continue;
    }

    const nameWidth = visibleWidth(segment.name);
    const closeStart = x + 1 + nameWidth + 1;

    top += segment.active
      ? activeBackground(brand.amber("▔".repeat(segment.width)))
      : background(" ".repeat(segment.width));
    middle += segment.active
      ? `${activeBackground(" ")}${activeBackground(bold(brand.white(segment.name)))}${activeBackground(" ")}${activeBackground(brand.sand("×"))}${activeBackground(" ")}`
      : `${background(" ")}${background(chalk.gray(segment.name))}${background(" ")}${background(chalk.gray("×"))}${background(" ")}`;
    bottom += segment.active
      ? activeBackground(brand.amber("▁".repeat(segment.width)))
      : background(" ".repeat(segment.width));

    hits.push({ kind: "tab", index: segment.index, start: x + 1, end: closeStart - 1 });
    hits.push({ kind: "close", index: segment.index, start: closeStart, end: closeStart + 1 });
    x += segment.width;
  }

  return {
    lines: [fill(top, width, background), fill(middle, width, background), fill(bottom, width, background)],
    hits,
  };
}

/** Welche Region liegt an Spalte x (0-basiert)? */
export function tabHitAt(render: TabBarRender, x: number): TabHit | null {
  for (const hit of render.hits) {
    if (x >= hit.start && x < hit.end) {
      if (hit.kind === "tab") return { kind: "tab", index: hit.index };
      if (hit.kind === "close") return { kind: "close", index: hit.index };
      return { kind: "new" };
    }
  }
  return null;
}
