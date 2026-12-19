import chalk from "chalk";
import type { MemoryEntry } from "../agent/context.js";
import { brand } from "../lib/ui.js";
import { padAnsi } from "./ansi.js";
import { renderBox } from "./box.js";

/** In-App-Verwaltung des Langzeitgedächtnisses (MEMORY.md). */

export interface MemoryViewState {
  index: number;
  mode: "list" | "add";
  draft: string;
  draftScope: "global" | "project";
  status: string | null;
}

const hairline = (text: string): string => brand.hairline(text);
const selectionBg = (text: string): string => brand.selection(text);

function scopeTag(scope: "global" | "project"): string {
  return scope === "global" ? brand.amber("global ") : brand.sand("projekt");
}

/** Rendert die MEMORY.md-Übersicht mit Auswahl, Eingabe-Modus und Status. */
export function renderMemoryBox(
  entries: readonly MemoryEntry[],
  paths: { global: string; project: string | null },
  state: MemoryViewState,
  width: number,
  height = 30,
): string[] {
  const boxWidth = Math.min(90, Math.max(56, width - 12));
  const inner = boxWidth - 2;
  const rows: string[] = [];

  rows.push(
    padAnsi(
      ` ${brand.amber("◆")} ${paths.global ? brand.white(paths.global) : chalk.gray("globales MEMORY.md ausgeblendet (project-only)")}`,
      inner,
    ),
  );
  rows.push(
    padAnsi(
      ` ${brand.amber("◇")} ${paths.project ? brand.white(paths.project) : chalk.gray("kein lokales MEMORY.md (optional)")}`,
      inner,
    ),
  );
  rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));

  // Feste Bereiche für Eingabe, Status und Hilfe reservieren.
  const reserved = 4 + (state.mode === "add" ? 2 : 0) + (state.status ? 2 : 0);
  const budget = Math.max(4, height - 10 - reserved);

  if (entries.length === 0) {
    rows.push(padAnsi(chalk.gray(" Noch keine Einträge – [a] fügt den ersten hinzu."), inner));
  } else {
    const start = Math.max(0, Math.min(state.index - Math.floor(budget / 2), Math.max(0, entries.length - budget)));
    for (const [offset, entry] of entries.slice(start, start + budget).entries()) {
      const index = start + offset;
      const active = index === state.index && state.mode === "list";
      const marker = active ? brand.amber("▸") : " ";
      const line = ` ${marker} ${scopeTag(entry.scope)} ${brand.white(entry.fact)}`;
      rows.push(active ? selectionBg(padAnsi(line, inner)) : padAnsi(line, inner));
    }
    if (entries.length > budget) {
      rows.push(padAnsi(chalk.gray(`   ${state.index + 1} von ${entries.length}`), inner));
    }
  }

  if (state.mode === "add") {
    rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
    rows.push(
      padAnsi(
        ` ${brand.amber("›")} ${brand.white(state.draft)}${brand.amber("▏")}  ${scopeTag(state.draftScope)}${chalk.gray("  Tab wechselt · Enter speichert · Esc abbricht")}`,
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
      ` ${brand.amber("[a]")} ${chalk.gray("hinzufügen")}  ${brand.amber("[d]")} ${chalk.gray("löschen")}  ${brand.amber("[o]")} ${chalk.gray("Editor")}  ${chalk.gray("↑↓ wählen · Esc schließt")}`,
      inner,
    ),
  );
  return renderBox(" MEMORY.md ", rows, boxWidth);
}
