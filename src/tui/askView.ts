import chalk from "chalk";
import { brand } from "../lib/ui.js";
import { padAnsi, truncateAnsi, visibleWidth, wrapAnsi } from "./ansi.js";
import type { Key } from "./term.js";

/**
 * Rückfrage-Karte des Agenten (askUser) im Claude-Code-Stil: mehrere Fragen
 * nacheinander (1/3 …), Optionen mit Titel + Beschreibung, Ziffern-Shortcuts,
 * Sonstiges-Eingabefeld, Überspringen und Weiter/Absenden. Reine Zustands-/
 * Render-Logik ohne Terminal-Bezug – direkt testbar.
 */

export interface AskOption {
  label: string;
  description?: string;
}

export interface AskQuestion {
  question: string;
  options: AskOption[];
}

export interface AskState {
  questions: AskQuestion[];
  /** Aktuelle Frage (0-basiert). */
  index: number;
  /** Auswahl: 0..options.length-1 = Option, options.length = Sonstiges. */
  selected: number;
  /** Gesammelte Antworten (null = übersprungen). */
  answers: Array<string | null>;
  /** Freitext je Frage. */
  custom: string[];
  /** Fokus liegt im Sonstiges-Eingabefeld? */
  editingCustom: boolean;
  allowCustom: boolean;
}

export type AskHitTarget = "option" | "custom" | "prev" | "next" | "close" | "skip" | "continue";

export interface AskHit {
  /** Zeile relativ zur Karte. */
  row: number;
  start: number;
  end: number;
  target: AskHitTarget;
  /** Bei target "option": Index der Option. */
  option?: number;
}

export type AskAction = { type: "done"; answers: Array<string | null> } | { type: "cancel" };

/** Baut den Zustand aus 1–4 Fragen; Optionen bleiben in Reihenfolge. */
export function createAskState(questions: AskQuestion[], allowCustom = true): AskState {
  const clean = questions
    .map((question) => ({
      question: question.question.trim(),
      options: question.options
        .map((option) => ({ label: option.label.trim(), description: option.description?.trim() }))
        .filter((option) => option.label)
        .slice(0, 4),
    }))
    .filter((question) => question.question)
    .slice(0, 4);
  return {
    questions: clean.length > 0 ? clean : [{ question: "Wie soll ich weitermachen?", options: [] }],
    index: 0,
    selected: 0,
    answers: Array<string | null>(clean.length > 0 ? clean.length : 1).fill(null),
    custom: Array<string>(clean.length > 0 ? clean.length : 1).fill(""),
    editingCustom: false,
    allowCustom,
  };
}

/** Aktuelle Frage mit sicherem Index. */
export function currentAskQuestion(state: AskState): AskQuestion {
  return state.questions[Math.min(state.index, state.questions.length - 1)];
}

/** Anzahl der Zeilen in der aktuellen Frage inkl. Sonstiges. */
function optionRowCount(state: AskState): number {
  return currentAskQuestion(state).options.length + (state.allowCustom ? 1 : 0);
}

function advance(state: AskState, answer: string | null): AskAction | null {
  state.answers[state.index] = answer;
  if (state.index >= state.questions.length - 1) return { type: "done", answers: [...state.answers] };
  state.index++;
  state.selected = 0;
  state.editingCustom = false;
  return null;
}

/** Aktuelle Auswahl übernehmen (Option oder Freitext). */
export function confirmAsk(state: AskState): AskAction | null {
  const question = currentAskQuestion(state);
  if (state.allowCustom && state.selected >= question.options.length) {
    const text = (state.custom[state.index] ?? "").trim();
    if (!text) {
      state.editingCustom = true;
      return null;
    }
    return advance(state, text);
  }
  return advance(state, question.options[state.selected]?.label ?? null);
}

/** Aktuelle Frage überspringen. */
export function skipAsk(state: AskState): AskAction | null {
  return advance(state, null);
}

/** Pfeiltasten/Ziffern wechseln zwischen den Fragen. */
export function switchAskQuestion(state: AskState, delta: -1 | 1): void {
  const next = Math.max(0, Math.min(state.questions.length - 1, state.index + delta));
  if (next === state.index) return;
  state.index = next;
  state.selected = 0;
  state.editingCustom = false;
}

/**
 * Tastatur: Ziffern wählen Optionen, Pfeile navigieren, Enter übernimmt
 * (auf Sonstiges: fokussiert), Esc verlässt das Feld bzw. bricht ab.
 */
export function handleAskKey(state: AskState, key: Key): AskAction | null {
  const rows = Math.max(1, optionRowCount(state));
  const customIndex = currentAskQuestion(state).options.length;

  if (state.editingCustom) {
    switch (key.name) {
      case "escape":
        state.editingCustom = false;
        return null;
      case "enter":
        return confirmAsk(state);
      case "backspace":
        state.custom[state.index] = (state.custom[state.index] ?? "").slice(0, -1);
        return null;
      case "char":
      case "paste":
        state.custom[state.index] = (state.custom[state.index] ?? "") + (key.text ?? "");
        return null;
      default:
        return null;
    }
  }

  switch (key.name) {
    case "up":
      state.selected = (state.selected - 1 + rows) % rows;
      return null;
    case "down":
      state.selected = (state.selected + 1) % rows;
      return null;
    case "enter":
      return confirmAsk(state);
    case "escape":
      return { type: "cancel" };
    case "page-up":
      switchAskQuestion(state, -1);
      return null;
    case "page-down":
      switchAskQuestion(state, 1);
      return null;
    case "char": {
      const text = key.text ?? "";
      if (/^[1-9]$/.test(text)) {
        state.selected = Math.min(Number(text) - 1, rows - 1);
        if (state.allowCustom && state.selected === customIndex) state.editingCustom = true;
        return null;
      }
      if (!state.allowCustom || !text) return null;
      state.selected = customIndex;
      state.editingCustom = true;
      state.custom[state.index] = (state.custom[state.index] ?? "") + text;
      return null;
    }
    default:
      return null;
  }
}

/** Maus-Treffer auswerten (Option, Sonstiges, Kopf-/Fuß-Buttons). */
export function applyAskHit(state: AskState, hit: AskHit): AskAction | null {
  switch (hit.target) {
    case "option":
      state.selected = hit.option ?? 0;
      state.editingCustom = false;
      return null;
    case "custom":
      state.selected = currentAskQuestion(state).options.length;
      state.editingCustom = true;
      return null;
    case "prev":
      switchAskQuestion(state, -1);
      return null;
    case "next":
      switchAskQuestion(state, 1);
      return null;
    case "close":
      return { type: "cancel" };
    case "skip":
      return skipAsk(state);
    case "continue":
      return confirmAsk(state);
  }
}

/** Zählt beantwortete Fragen (für die Kopfzeile/Zusammenfassung). */
export function answeredCount(answers: Array<string | null>): number {
  return answers.filter((answer) => answer !== null).length;
}

/** Strukturierte Antwort für das Modell – eine Zeile pro Frage. */
export function formatAskResult(questions: AskQuestion[], answers: Array<string | null>): string {
  const lines = ["<antworten>"];
  questions.forEach((question, index) => {
    lines.push(`${index + 1}. ${question.question}`);
    lines.push(`   → ${answers[index] ?? "(übersprungen)"}`);
  });
  lines.push("</antworten>");
  return lines.join("\n");
}

/**
 * Baut die Karte. Rückgabe enthält Zeilen (volle Panelbreite) und Hit-Boxes
 * relativ zur ersten Zeile.
 */
export function renderAskPanel(state: AskState, width: number): { lines: string[]; hits: AskHit[] } {
  const w = Math.max(30, width);
  const inner = w - 2;
  const border = brand.warmGray;
  const question = currentAskQuestion(state);
  const total = state.questions.length;
  const lines: string[] = [];
  const hits: AskHit[] = [];
  const row = (content: string): void => {
    lines.push(`${border("│")}${padAnsi(content, inner)}${border("│")}`);
  };
  const blank = (): void => row("");

  // Kopfzeile: 1/3 links, ▲ ▼ × rechts.
  const left = `${border("╭─")} ${brand.amber(`${state.index + 1}/${total}`)} ${border("─")}`;
  const controls = "▲ ▼ ×";
  const fill = Math.max(0, w - visibleWidth(left) - controls.length - 2);
  lines.push(`${left}${border("─".repeat(fill))} ${brand.amber("▲")} ${brand.amber("▼")} ${chalk.gray("×")} ${border("╮")}`);
  const controlsStart = visibleWidth(left) + fill + 1;
  hits.push(
    { row: 0, start: controlsStart, end: controlsStart + 1, target: "prev" },
    { row: 0, start: controlsStart + 2, end: controlsStart + 3, target: "next" },
    { row: 0, start: controlsStart + 4, end: controlsStart + 5, target: "close" },
  );

  // Frage umbrochen.
  for (const part of wrapAnsi(question.question, Math.max(10, inner - 3))) {
    row(` ${brand.white(part)}`);
  }
  blank();

  // Optionen als Karten-Zeilen mit Badge [1]..
  question.options.forEach((option, index) => {
    const active = state.selected === index && !state.editingCustom;
    const badge = `[${index + 1}]`;
    const leftText = ` ${active ? brand.amber("▸") : " "} ${active ? brand.white(option.label) : chalk.gray(option.label)}`;
    const gap = Math.max(1, inner - visibleWidth(leftText) - badge.length - 1);
    row(`${leftText}${" ".repeat(gap)}${active ? brand.amber(badge) : chalk.gray(badge)}`);
    hits.push({ row: lines.length - 1, start: 1, end: 1 + inner, target: "option", option: index });
    if (option.description) {
      row(`      ${chalk.gray(truncateAnsi(option.description, Math.max(8, inner - 8)))}`);
    }
  });

  // Sonstiges mit freiem Eingabefeld.
  if (state.allowCustom) {
    const index = question.options.length;
    const active = state.selected === index;
    const badge = `[${index + 1}]`;
    const value = state.custom[state.index] ?? "";
    const shown = value
      ? `${brand.white(value)}${state.editingCustom ? brand.amber("▏") : ""}`
      : chalk.gray("Gib hier deine eigene Antwort ein");
    const leftText = ` ${active ? brand.amber("▸") : " "} ${active ? brand.white("Sonstiges") : chalk.gray("Sonstiges")} `;
    const gap = Math.max(1, inner - visibleWidth(leftText) - visibleWidth(shown) - badge.length - 1);
    row(`${leftText}${shown}${" ".repeat(gap)}${active ? brand.amber(badge) : chalk.gray(badge)}`);
    hits.push({ row: lines.length - 1, start: 1, end: 1 + inner, target: "custom" });
  }

  blank();
  // Fußzeile: [Überspringen] links, [Weiter]/[Absenden] rechts.
  const skip = "[Überspringen]";
  const next = state.index >= total - 1 ? "[Absenden]" : "[Weiter]";
  const skipStart = 1;
  const nextStart = Math.max(skipStart + skip.length + 2, inner - next.length);
  const padding = " ".repeat(Math.max(1, nextStart - skipStart - skip.length));
  row(` ${chalk.gray(skip)}${padding}${brand.amber(next)}`);
  hits.push(
    { row: lines.length - 1, start: skipStart, end: skipStart + skip.length, target: "skip" },
    { row: lines.length - 1, start: nextStart, end: nextStart + next.length, target: "continue" },
  );
  lines.push(border(`╰${"─".repeat(inner)}╯`));
  return { lines, hits };
}

/** Fertige Zeilen der Karte. */
export function renderAskBox(state: AskState, width: number): string[] {
  return renderAskPanel(state, width).lines;
}
