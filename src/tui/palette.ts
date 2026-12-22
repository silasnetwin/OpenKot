import chalk from "chalk";
import { bold, brand } from "../lib/ui.js";
import { padAnsi, visibleWidth } from "./ansi.js";

/** Ein Eintrag der Command-Palette. */
export interface PaletteAction {
  value: string;
  label: string;
  hint: string;
}

/** Alles, was die Palette in der TUI anbieten kann. */
export const PALETTE_ACTIONS: PaletteAction[] = [
  { value: "new", label: "Neuer Chat / Projektordner", hint: "Ctrl+T" },
  { value: "settings", label: "Einstellungen & Themes", hint: "Ctrl+P" },
  { value: "models", label: "Modell wechseln", hint: "/models" },
  { value: "connect", label: "Provider verbinden", hint: "/connect" },
  { value: "sessions", label: "Sessions laden", hint: "/sessions" },
  { value: "dual", label: "Smart-Dual: Planer/Coder-Modell", hint: "/dual" },
  { value: "mcp", label: "MCP-Server", hint: "/mcp" },
  { value: "theme", label: "Theme wechseln", hint: "/theme" },
  { value: "init", label: "Projekt initialisieren (.openkot/AGENTS.md)", hint: "/init" },
  { value: "rewind", label: "Nachricht wählen / Datei-Änderungen rückgängig", hint: "/rewind" },
  { value: "setup", label: "Setup-Assistent (Hardware & Modell)", hint: "/setup" },
  { value: "context", label: "CONTEXT.md ansehen/aktualisieren", hint: "/context" },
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
  { value: "model", label: "Modell wechseln (Alias)", hint: "/model" },
  { value: "stats", label: "Stats anzeigen", hint: "/stats" },
  { value: "think", label: "Thinking an/aus", hint: "/think" },
  { value: "effort", label: "Denktiefe steuern (schnell bis Maximum)", hint: "/effort" },
  { value: "tone", label: "Tonfall wechseln (pro/balanced/wurst)", hint: "/tone" },
  { value: "update", label: "Update installieren", hint: "/update" },
  { value: "sidebar", label: "Sidebar an/aus", hint: "/sidebar" },
  { value: "exit", label: "Beenden", hint: "/exit" },
];

/** Die 6 Hauptpunkte, die beim Öffnen ohne Filter erscheinen. */
export const PRIMARY_PALETTE_VALUES = ["new", "settings", "models", "connect", "sessions", "mcp"] as const;

/**
 * Filtert nach Teilstring über Label, Hint und Value. Ohne Query bleiben nur
 * die Hauptpunkte sichtbar – alles andere kommt erst beim Tippen dazu.
 */
export function filterPaletteActions(query: string, actions: readonly PaletteAction[] = PALETTE_ACTIONS): PaletteAction[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return actions.filter((action) => (PRIMARY_PALETTE_VALUES as readonly string[]).includes(action.value));
  }
  return actions.filter((action) => `${action.label} ${action.hint} ${action.value}`.toLowerCase().includes(needle));
}

export interface PaletteOptions {
  query: string;
  selected: number;
  width: number;
  actions?: readonly PaletteAction[];
}

const hairline = (text: string): string => brand.hairline(text);

/**
 * Flache Befehlsliste für das In-App-Overlay: keine Kästchen-Optik, keine
 * Verläufe – Kopf mit Filter, ruhige Zeilen und eine feine Trennlinie, wie ein
 * natives Kommando-Menü.
 */
export function renderPaletteBox(options: PaletteOptions): string[] {
  const { query, selected, width } = options;
  const panelWidth = Math.min(68, Math.max(44, width - 16));
  const items = filterPaletteActions(query, options.actions);
  const rows: string[] = [];

  // Kopf: Filter links, Esc rechts.
  const filter = query ? brand.white(query) : chalk.gray("tippen zum Filtern");
  const filterLine = ` ${brand.amber("›")} ${filter}${brand.amber("▏")}`;
  const escHint = chalk.gray("esc ");
  const filterGap = Math.max(1, panelWidth - visibleWidth(filterLine) - visibleWidth(escHint));
  rows.push(padAnsi(`${filterLine}${" ".repeat(filterGap)}${escHint}`, panelWidth));
  rows.push(hairline("─".repeat(panelWidth)));

  const maxVisible = 9;
  const start = Math.max(0, Math.min(selected - Math.floor(maxVisible / 2), Math.max(0, items.length - maxVisible)));
  if (items.length === 0) {
    rows.push(chalk.gray("  keine Treffer"));
  } else {
    for (const [offset, item] of items.slice(start, start + maxVisible).entries()) {
      const active = start + offset === selected;
      const marker = active ? brand.amber("▌") : " ";
      const label = active ? bold(brand.white(item.label)) : brand.label(item.label);
      const gap = Math.max(1, panelWidth - 3 - visibleWidth(item.label) - visibleWidth(item.hint));
      rows.push(padAnsi(` ${marker} ${label}${" ".repeat(gap)}${chalk.gray(item.hint)}`, panelWidth));
    }
  }
  rows.push(hairline("─".repeat(panelWidth)));
  rows.push(padAnsi(chalk.gray(" ↑↓ wählen · enter · esc schließen · tippen filtert alle"), panelWidth));
  return rows;
}
