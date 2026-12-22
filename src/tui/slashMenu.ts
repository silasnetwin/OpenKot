import chalk from "chalk";
import { brand } from "../lib/ui.js";

/**
 * Interaktives Slash-Menü über der Eingabebox: Befehle mit kurzer deutscher
 * Erklärung, per Pfeiltasten, Tab/Enter und Maus bedienbar.
 */

export interface SlashMenuItem {
  command: string;
  description: string;
}

/** Kurze Erklärung je Befehl – Alltagssprache, kein Fachjargon. */
const SLASH_HELP: Record<string, string> = {
  new: "neuer Chat",
  btw: "kurze Nebenfrage parallel",
  models: "Modell auswählen",
  sessions: "gespeicherte Chats laden",
  setup: "Einrichtung öffnen",
  commands: "Befehlspalette öffnen",
  connect: "KI-Anbieter verbinden",
  memory: "Gedächtnis verwalten",
  context: "Arbeitsstand (CONTEXT.md) ansehen",
  mcp: "MCP-Server verwalten",
  queue: "eingereihte Nachrichten",
  stats: "Sitzungs-Statistik",
  sidebar: "Seitenleiste an/aus",
  check: "Änderungen prüfen lassen",
  commit: "Änderungen committen",
  model: "Alias für /models",
  clear: "aktuellen Chat zurücksetzen",
  copy: "letzten Codeblock kopieren",
  undo: "letzten Schritt zurücknehmen",
  think: "tiefes Nachdenken an",
  nothink: "schnelles Antworten",
  effort: "Denktiefe steuern (schnell bis Maximum)",
  help: "Hilfe anzeigen",
  exit: "openKot beenden",
  compact: "Verlauf zusammenfassen",
  branch: "Arbeitszweig wechseln",
  diff: "alle Änderungen ansehen",
  pr: "Commit, Push und Pull Request",
  ship: "wie /pr",
  race: "zwei Modelle parallel vergleichen",
  tone: "Schreibstil wechseln",
  settings: "Einstellungen öffnen",
  theme: "Farbschema wechseln",
  rewind: "frühere Nachricht wiederherstellen",
  plan: "Plan Mode: nur analysieren",
  build: "Build Mode: umsetzen",
  ollama: "lokale Modelle verwalten",
  select: "Text markieren im Chat an/aus",
};

/** Passende Befehle zu einem getippten "/prefix" (max. limit). */
export function slashMenuItems(
  commands: readonly string[],
  prefix: string,
  limit = 8,
): SlashMenuItem[] {
  const needle = prefix.replace(/^\//, "").toLowerCase();
  return commands
    .filter((command) => command.startsWith(needle))
    .slice(0, limit)
    .map((command) => ({ command, description: SLASH_HELP[command] ?? "Befehl ausführen" }));
}

/** Auswahl zyklisch bewegen. */
export function moveSlashIndex(index: number, delta: number, count: number): number {
  if (count <= 0) return 0;
  return (index + delta + count) % count;
}

/** Menü-Zeilen: ▸ markiert die Auswahl, Erklärung gedimmt dahinter. */
export function renderSlashMenu(items: readonly SlashMenuItem[], selected: number): string[] {
  return items.map((item, index) => {
    const active = index === selected;
    const marker = active ? brand.amber("▸") : " ";
    const command = active ? brand.white(`/${item.command}`) : chalk.gray(`/${item.command}`);
    const padding = " ".repeat(Math.max(1, 16 - item.command.length));
    return ` ${marker} ${command}${padding}${chalk.gray(item.description)}`;
  });
}
