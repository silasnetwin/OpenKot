import chalk from "chalk";
import type { SoulSource } from "../agent/context.js";
import { brand } from "../lib/ui.js";
import { padAnsi } from "./ansi.js";
import { renderBox } from "./box.js";

/** Kompakte In-App-Vorschau der aktiven SOUL.md mit Editor-/Lokal-Optionen. */

export interface SoulViewState {
  scroll: number;
  status: string | null;
}

const hairline = (text: string): string => brand.hairline(text);

/** Wortweiser Umbruch für Prosa (wrapAnsi bricht sonst mitten im Wort). */
function wrapWords(text: string, width: number): string[] {
  const out: string[] = [];
  for (const raw of text.split("\n")) {
    if (!raw.trim()) {
      out.push("");
      continue;
    }
    let line = "";
    for (const word of raw.split(/\s+/).filter(Boolean)) {
      if (line && line.length + 1 + word.length > width) {
        out.push(line);
        line = word;
      } else {
        line = line ? `${line} ${word}` : word;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

export function soulContentLines(souls: readonly SoulSource[], inner: number): string[] {
  const content: string[] = [];
  for (const soul of souls) {
    content.push(
      `${brand.amber(soul.scope === "global" ? " ▸ GLOBAL" : " ▸ LOKAL")} ${chalk.gray(soul.source)}`,
    );
    for (const line of wrapWords(soul.content, Math.max(8, inner - 2))) content.push(` ${line}`);
    content.push("");
  }
  if (content.length === 0) content.push(chalk.gray(" Keine SOUL.md gefunden – [l] legt eine lokale an."));
  return content;
}

/** Rendert das SOUL-Fenster: Pfade, Inhalt (scrollbar), Status und Tasten-Hilfe. */
export function renderSoulBox(
  souls: readonly SoulSource[],
  state: SoulViewState,
  width: number,
  height = 30,
): string[] {
  const boxWidth = Math.min(90, Math.max(56, width - 12));
  const inner = boxWidth - 2;
  const rows: string[] = [];

  const global = souls.find((soul) => soul.scope === "global");
  const local = souls.find((soul) => soul.scope === "local");
  rows.push(
    padAnsi(
      ` ${brand.amber("◆")} ${brand.white(global ? global.source : "globale SOUL.md fehlt")}${local ? chalk.gray("  + lokal") : ""}`,
      inner,
    ),
  );
  if (local) rows.push(padAnsi(` ${brand.amber("◇")} ${brand.white(local.source)}`, inner));
  rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));

  const content = soulContentLines(souls, inner);
  const budget = Math.max(5, height - 10);
  const maxStart = Math.max(0, content.length - budget);
  const start = Math.max(0, Math.min(state.scroll, maxStart));
  for (const line of content.slice(start, start + budget)) rows.push(padAnsi(line, inner));
  if (content.length > budget) {
    rows.push(
      padAnsi(
        chalk.gray(` ↑↓ scrollen · Zeilen ${start + 1}–${Math.min(start + budget, content.length)} von ${content.length}`),
        inner,
      ),
    );
  }

  if (state.status) {
    rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
    rows.push(padAnsi(` ${brand.sand(state.status)}`, inner));
  }

  rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
  rows.push(
    padAnsi(
      ` ${brand.amber("[o]")} ${chalk.gray("Editor")}  ${brand.amber("[l]")} ${chalk.gray("lokale SOUL.md")}  ${brand.amber("[r]")} ${chalk.gray("neu laden")}  ${chalk.gray("Esc schließt")}`,
      inner,
    ),
  );
  return renderBox(" SOUL.md ", rows, boxWidth);
}
