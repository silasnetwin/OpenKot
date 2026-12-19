import chalk from "chalk";
import { brand } from "../lib/ui.js";
import { visibleWidth, wrapAnsi } from "./ansi.js";
import { renderBox } from "./box.js";
import type { Key } from "./term.js";

/**
 * Rückfrage-Karte des Agenten (askUser): Frage, klickbare Vorschläge, freies
 * Eingabefeld und Esc zum Überspringen. Reine Zustands-/Render-Logik ohne
 * Terminal-Bezug – dadurch direkt testbar.
 */

export interface AskRequest {
  question: string;
  options?: string[];
  allowCustom?: boolean;
}

export interface AskState {
  question: string;
  options: string[];
  allowCustom: boolean;
  /** Gewählte Zeile: 0..options.length-1 oder options.length = eigenes Feld. */
  index: number;
  /** Eingetippter Freitext. */
  custom: string;
}

export type AskAction = { type: "answer"; text: string } | { type: "cancel" };

export function createAskState(request: AskRequest): AskState {
  const options = (request.options ?? []).map((option) => option.trim()).filter(Boolean).slice(0, 4);
  return {
    question: request.question.trim() || "Wie soll ich weitermachen?",
    options,
    allowCustom: request.allowCustom !== false,
    index: 0,
    custom: "",
  };
}

/** Steht die Auswahl auf dem freien Eingabefeld? */
export function isCustomRow(state: AskState): boolean {
  return state.allowCustom && state.index >= state.options.length;
}

/** Anzahl wählbarer Zeilen (Optionen plus freies Feld). */
function rowCount(state: AskState): number {
  return state.options.length + (state.allowCustom ? 1 : 0);
}

/**
 * Tastatur: Pfeile wählen, Enter übernimmt, Tippen wechselt ins freie Feld,
 * Esc überspringt die Rückfrage. null = Zustand geändert, neu zeichnen.
 */
export function handleAskKey(state: AskState, key: Key): AskAction | null {
  const rows = Math.max(1, rowCount(state));
  switch (key.name) {
    case "up":
      state.index = (state.index - 1 + rows) % rows;
      return null;
    case "down":
      state.index = (state.index + 1) % rows;
      return null;
    case "enter": {
      if (isCustomRow(state)) {
        const text = state.custom.trim();
        return text ? { type: "answer", text } : null;
      }
      const option = state.options[state.index];
      return option ? { type: "answer", text: option } : null;
    }
    case "escape":
    case "ctrl-c":
      return { type: "cancel" };
    case "backspace":
      if (!state.allowCustom) return null;
      state.index = state.options.length;
      state.custom = state.custom.slice(0, -1);
      return null;
    case "char":
    case "paste": {
      if (!state.allowCustom || !key.text) return null;
      state.index = state.options.length;
      state.custom += key.name === "paste" ? key.text.replace(/\r?\n/g, " ") : key.text;
      return null;
    }
    default:
      return null;
  }
}

export interface AskLayout {
  lines: string[];
  /** Zeile je Option (relativ zur Box, inkl. Rahmen). */
  optionRows: number[];
  /** Zeile des freien Eingabefelds (relativ zur Box) oder -1. */
  customRow: number;
}

/** Baut die Karte: Frage umbrochen, Optionen, freies Feld, Hinweiszeile. */
export function askLayout(state: AskState, columns: number): AskLayout {
  const width = askBoxWidth(columns);
  const inner = width - 2;
  const content: string[] = [];

  for (const line of state.question.split("\n")) {
    for (const part of wrapAnsi(line, Math.max(10, inner - 4))) content.push(` ${part}`);
  }
  content.push("");

  const optionRows: number[] = [];
  state.options.forEach((option, index) => {
    optionRows.push(content.length + 1); // +1 für den oberen Rahmen
    const active = state.index === index;
    content.push(` ${active ? brand.amber("▸") : " "} ${active ? brand.white(option) : chalk.gray(option)}`);
  });

  let customRow = -1;
  if (state.allowCustom) {
    customRow = content.length + 1;
    const active = isCustomRow(state);
    const marker = active ? brand.amber("▸") : " ";
    const text = state.custom
      ? brand.white(state.custom)
      : chalk.gray("Eigene Antwort eingeben…");
    content.push(` ${marker} ${text}${active ? brand.amber("▏") : ""}`);
  }

  content.push("");
  content.push(` ${chalk.gray("↑↓ wählen · Enter übernehmen · Esc überspringen")}`);
  return { lines: renderBox("RÜCKFRAGE", content, width), optionRows, customRow };
}

/** Fertige Karte für den Overlay-Renderer. */
export function renderAskBox(state: AskState, columns: number): string[] {
  return askLayout(state, columns).lines;
}

/**
 * Maus-Treffer auf der zentrierten Karte: Option, freies Feld oder nichts.
 * x/y sind 0-basiert, columns/rows die Terminalgröße.
 */
export function askHitTest(
  state: AskState,
  x: number,
  y: number,
  columns: number,
  rows: number,
): { kind: "option"; index: number } | { kind: "custom" } | null {
  const layout = askLayout(state, columns);
  const boxWidth = Math.max(...layout.lines.map((line) => visibleWidth(line)));
  const left = Math.max(0, Math.floor((columns - boxWidth) / 2));
  const top = Math.max(0, Math.floor((rows - layout.lines.length) / 2));
  const rel = y - top;
  const col = x - left;
  if (rel < 0 || rel >= layout.lines.length || col < 0 || col >= boxWidth) return null;
  const option = layout.optionRows.indexOf(rel);
  if (option >= 0) return { kind: "option", index: option };
  if (rel === layout.customRow) return { kind: "custom" };
  return null;
}

/** Kompakte Verlaufszeile fürs Chat-Log: Frage und Antwort in einer Zeile. */
export function askSummary(question: string, answer: string): string {
  const clean = question.replace(/\s+/g, " ").trim();
  const short = clean.length > 80 ? `${clean.slice(0, 79)}…` : clean;
  return `▸ Rückfrage: ${short} ${answer ? `→ ${answer}` : ""}`.trim();
}

/** Breite, die renderAskBox für eine Terminalbreite nutzt. */
export function askBoxWidth(columns: number): number {
  return Math.max(40, Math.min(76, columns - 8));
}
