import chalk from "chalk";
import { bold, brand } from "../lib/ui.js";
import { visibleWidth } from "./ansi.js";

/**
 * Die obere Multi-Tab-Leiste: `[ 1: Chat × ] [ 2: Projekt × ] [ + ]`.
 * Rendering und Maus-Hit-Regionen kommen aus derselben Funktion, damit
 * Klick-Positionen exakt zur Anzeige passen.
 */

export const TAB_BAR_HEIGHT = 1;

const MAX_TAB_LABEL = 18;

export type TabHit =
  | { kind: "tab"; index: number }
  | { kind: "close"; index: number }
  | { kind: "new" };

export type TabHitRegion = TabHit & { start: number; end: number };

export interface TabBarRender {
  line: string;
  hits: TabHitRegion[];
}

function shortLabel(label: string): string {
  const clean = label.replace(/[\x00-\x1f\x7f]/g, " ").trim();
  return clean.length > MAX_TAB_LABEL ? `${clean.slice(0, MAX_TAB_LABEL - 1)}…` : clean;
}

export function renderTabBar(labels: readonly string[], active: number, width: number): TabBarRender {
  let line = "";
  const hits: TabHitRegion[] = [];

  const push = (text: string, hit?: TabHit): void => {
    const start = visibleWidth(line);
    const end = start + visibleWidth(text);
    line += text;
    if (hit && start < width) hits.push({ ...hit, start, end });
  };

  push(" ");
  labels.forEach((label, index) => {
    const isActive = index === active;
    const name = `${index + 1}: ${shortLabel(label)}`;
    if (isActive) {
      const background = chalk.bgHex("#221F1A");
      push(background(brand.amber("[ ") + bold(brand.white(name))), { kind: "tab", index });
      push(background(brand.amber(" × ]")), { kind: "close", index });
    } else {
      push(chalk.gray("[ "));
      push(chalk.gray(name), { kind: "tab", index });
      push(chalk.gray(" × "), { kind: "close", index });
      push(chalk.gray("]"));
    }
    push(" ");
  });

  push(chalk.gray("[ "));
  push(brand.amber("+"), { kind: "new" });
  push(chalk.gray(" ]"));

  return { line, hits };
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
