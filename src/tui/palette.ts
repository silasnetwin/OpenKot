import chalk from "chalk";
import { bold, brand } from "../lib/ui.js";
import { padAnsi, visibleWidth } from "./ansi.js";
import { renderBox } from "./box.js";

/** Ein Eintrag der Command-Palette. */
export interface PaletteAction {
  value: string;
  label: string;
  hint: string;
}

/** Alles, was die Palette in der TUI anbieten kann. */
export const PALETTE_ACTIONS: PaletteAction[] = [
  { value: "new", label: "Neuer Chat", hint: "/new" },
  { value: "models", label: "Model-Hub", hint: "/models" },
  { value: "sessions", label: "Session laden", hint: "/sessions" },
  { value: "connect", label: "Provider verbinden", hint: "/connect" },
  { value: "setup", label: "Setup-Assistent (Hardware & Modell)", hint: "/setup" },
  { value: "context", label: "CONTEXT.md ansehen/aktualisieren", hint: "/context" },
  { value: "mcp", label: "MCP-Hub (Server & Tools)", hint: "/mcp" },
  { value: "queue", label: "Prompt-Queue ansehen", hint: "/queue" },
  { value: "media", label: "Medien & Media-Einstellungen", hint: "/media" },
  { value: "soul", label: "SOUL.md ansehen/bearbeiten", hint: "/soul" },
  { value: "memory", label: "MEMORY.md ansehen/bearbeiten", hint: "/memory" },
  { value: "check", label: "Diff prüfen", hint: "/check" },
  { value: "commit", label: "Commit erstellen", hint: "/commit" },
  { value: "pr", label: "Commit, Push & PR", hint: "/pr" },
  { value: "diff", label: "Diff-Ansicht", hint: "/diff" },
  { value: "branch", label: "Branch anlegen/wechseln", hint: "/branch" },
  { value: "harnesses", label: "Harness-Engines (Abo-CLIs)", hint: "/harnesses" },
  { value: "compact", label: "Kontext komprimieren", hint: "/compact" },
  { value: "model", label: "Modell wechseln", hint: "/model" },
  { value: "stats", label: "Stats anzeigen", hint: "/stats" },
  { value: "think", label: "Thinking an/aus", hint: "/think" },
  { value: "update", label: "Update installieren", hint: "/update" },
  { value: "sidebar", label: "Sidebar an/aus", hint: "/sidebar" },
  { value: "exit", label: "Beenden", hint: "/exit" },
];

/** Filtert nach Teilstring über Label, Hint und Value – Reihenfolge bleibt stabil. */
export function filterPaletteActions(query: string, actions: readonly PaletteAction[] = PALETTE_ACTIONS): PaletteAction[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...actions];
  return actions.filter((action) => `${action.label} ${action.hint} ${action.value}`.toLowerCase().includes(needle));
}

export interface PaletteOptions {
  query: string;
  selected: number;
  width: number;
  actions?: readonly PaletteAction[];
}

/**
 * Schwebendes Palette-Fenster (╭─╮│╰─╯) für das In-App-Overlay:
 * Filterzeile, scrollbare Trefferliste mit Auswahl-Highlight und Tasten-Hilfe.
 */
export function renderPaletteBox(options: PaletteOptions): string[] {
  const { query, selected, width } = options;
  const boxWidth = Math.min(68, Math.max(44, width - 16));
  const inner = boxWidth - 2;
  const items = filterPaletteActions(query, options.actions);
  const rows: string[] = [];

  rows.push(` ${brand.amber("›")} ${query ? brand.white(query) : chalk.gray("tippen zum Filtern …")}${brand.amber("▏")}`);
  rows.push(chalk.hex("#3B342B")(` ${"─".repeat(Math.max(0, inner - 2))}`));

  const maxVisible = 9;
  const start = Math.max(0, Math.min(selected - Math.floor(maxVisible / 2), Math.max(0, items.length - maxVisible)));
  if (items.length === 0) {
    rows.push(chalk.gray("   keine Treffer – Esc schließt"));
  } else {
    for (const [offset, item] of items.slice(start, start + maxVisible).entries()) {
      const active = start + offset === selected;
      const marker = active ? brand.amber("▸") : " ";
      const label = active ? bold(brand.white(item.label)) : brand.white(item.label);
      const gap = Math.max(1, inner - 3 - visibleWidth(item.label) - visibleWidth(item.hint));
      const content = ` ${marker} ${label}${" ".repeat(gap)}${chalk.gray(item.hint)}`;
      rows.push(active ? chalk.bgHex("#221F1A")(padAnsi(content, inner)) : padAnsi(content, inner));
    }
  }
  rows.push(chalk.hex("#3B342B")(` ${"─".repeat(Math.max(0, inner - 2))}`));
  rows.push(chalk.gray(" ↑↓ wählen · Enter ausführen · Esc schließen"));
  return renderBox(" BEFEHLE ", rows, boxWidth);
}
