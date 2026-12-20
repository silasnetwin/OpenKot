import chalk from "chalk";
import { brand } from "../lib/ui.js";
import { visibleWidth } from "./ansi.js";
import { renderBox } from "./box.js";
import type { Key } from "./term.js";

/**
 * Erststart-Assistent: freundliche Willkommens-Karte mit drei Startwegen,
 * Live-Status (Ollama, Cloud-Keys) und optionalem Schreibstil. Reine
 * Zustands-/Render-Logik – die Aktionen führt chat.ts aus.
 */

export interface OnboardingStatus {
  /** null = wird noch geprüft. */
  ollamaRunning: boolean | null;
  ollamaModels: string[];
  /** Erkannte Cloud-Anbieter aus der Umgebung (nur Namen, nie Keys). */
  cloudProviders: string[];
}

export type OnboardingTone = "pro" | "balanced" | "wurst";

export interface OnboardingState {
  status: OnboardingStatus;
  /** Gewählter Startweg 0..2 oder 3 = Schreibstil-Zeile. */
  index: number;
  /** Gewählter Schreibstil 0..2. */
  toneIndex: number;
}

export type OnboardingAction =
  | { type: "local"; model?: string }
  | { type: "cloud" }
  | { type: "later" }
  | { type: "tone"; tone: OnboardingTone }
  | null;

export interface OnboardingHit {
  row: number;
  start: number;
  end: number;
  target: "option" | "tone";
  index: number;
}

export const ONBOARDING_TONES: readonly { id: OnboardingTone; label: string }[] = [
  { id: "pro", label: "Sachlich & Direkt" },
  { id: "balanced", label: "Freundlich" },
  { id: "wurst", label: "Locker mit Humor" },
];

export function createOnboardingState(
  status: OnboardingStatus,
  tone: OnboardingTone = "pro",
): OnboardingState {
  const toneIndex = Math.max(0, ONBOARDING_TONES.findIndex((entry) => entry.id === tone));
  return { status, index: 0, toneIndex };
}

/** Aktuelle Schreibstil-Wahl. */
export function selectedTone(state: OnboardingState): OnboardingTone {
  return ONBOARDING_TONES[state.toneIndex]?.id ?? "pro";
}

/** Bestes installiertes Modell (Coder-Modelle zuerst). */
export function bestLocalModel(models: readonly string[]): string | undefined {
  const ranked = [...models].sort((a, b) => {
    const score = (name: string): number => (/coder/i.test(name) ? 0 : /qwen|deepseek|gpt-oss/i.test(name) ? 1 : 2);
    return score(a) - score(b) || a.localeCompare(b);
  });
  return ranked[0];
}

/** Tasten: hoch/runter oder links/rechts für den Stil, Enter bestätigt, Esc später. */
export function handleOnboardingKey(state: OnboardingState, key: Key): OnboardingAction {
  const rows = 4; // 3 Startwege + Stil-Zeile
  if (key.name === "up") {
    state.index = (state.index - 1 + rows) % rows;
    return null;
  }
  if (key.name === "down") {
    state.index = (state.index + 1) % rows;
    return null;
  }
  if (state.index === 3 && (key.name === "left" || key.name === "right")) {
    state.toneIndex = (state.toneIndex + (key.name === "right" ? 1 : -1) + 3) % 3;
    return { type: "tone", tone: selectedTone(state) };
  }
  if (key.name === "escape") return { type: "later" };
  if (key.name === "enter" || key.name === "tab") {
    if (state.index === 0) return { type: "local", model: bestLocalModel(state.status.ollamaModels) };
    if (state.index === 1) return { type: "cloud" };
    if (state.index === 2) return { type: "later" };
    return { type: "tone", tone: selectedTone(state) };
  }
  if (key.name === "char" && /^[1-3]$/.test(key.text ?? "")) {
    state.index = Number(key.text) - 1;
    if (state.index === 0) return { type: "local", model: bestLocalModel(state.status.ollamaModels) };
    if (state.index === 1) return { type: "cloud" };
    return { type: "later" };
  }
  return null;
}

/** Maus-Treffer auf Optionen oder Stil-Segmente (0-basierte Koordinaten). */
export function onboardingHitAt(hits: readonly OnboardingHit[], x: number, y: number): OnboardingHit | null {
  for (const hit of hits) if (hit.row === y && x >= hit.start && x < hit.end) return hit;
  return null;
}

/** Maus-Treffer inklusive zentrierter Kartenposition im Terminal. */
export function onboardingHitTest(
  state: OnboardingState,
  x: number,
  y: number,
  columns: number,
  rows: number,
): OnboardingHit | null {
  const { lines, hits } = renderOnboarding(state, columns);
  const boxWidth = Math.max(...lines.map((line) => visibleWidth(line)));
  const left = Math.max(0, Math.floor((columns - boxWidth) / 2));
  const top = Math.max(0, Math.floor((rows - lines.length) / 2));
  return onboardingHitAt(hits, x - left, y - top);
}

/** Baut die Willkommens-Karte inklusive Klick-Bereichen. */
export function renderOnboarding(
  state: OnboardingState,
  columns: number,
): { lines: string[]; hits: OnboardingHit[] } {
  const width = Math.max(48, Math.min(78, columns - 8));
  const inner = width - 2;
  const content: string[] = [];
  const hits: OnboardingHit[] = [];

  const row = (text: string): void => {
    content.push(` ${text}`);
  };
  const hit = (target: OnboardingHit["target"], index: number, start: number, end: number): void => {
    hits.push({ row: content.length - 1 + 1, start, end, target, index }); // +1: oberer Rahmen
  };

  row(brand.white("Schön, dass du da bist. Wie möchtest du starten?"));
  const status = state.status;
  const ollama =
    status.ollamaRunning === null
      ? chalk.gray("Ollama: wird geprüft …")
      : status.ollamaRunning
        ? `${chalk.green("✓")} Ollama läuft${status.ollamaModels.length > 0 ? chalk.gray(` · ${status.ollamaModels.length} Modelle`) : chalk.gray(" · keine Modelle")}`
        : `${chalk.gray("▪")} Ollama nicht erreichbar`;
  row(ollama);
  row(
    status.cloudProviders.length > 0
      ? `${chalk.green("✓")} Cloud-Anbieter erkannt: ${chalk.gray(status.cloudProviders.join(", "))}`
      : chalk.gray("▪ Keine Cloud-Schlüssel in der Umgebung gefunden"),
  );
  content.push("");

  const options: Array<{ title: string; detail: string }> = [
    { title: "Lokal auf diesem PC starten", detail: "bestes Modell nutzen oder empfohlenes herunterladen" },
    { title: "Cloud-Anbieter verbinden", detail: "öffnet die Anbieter-Auswahl (/connect)" },
    { title: "Später entscheiden", detail: "einfach lostippen – alles bleibt einstellbar" },
  ];
  options.forEach((option, index) => {
    const active = state.index === index;
    const title = active ? brand.white(option.title) : chalk.gray(option.title);
    row(`${active ? brand.amber("▸") : " "} ${active ? brand.amber(`[${index + 1}]`) : chalk.gray(`[${index + 1}]`)} ${title}`);
    hit("option", index, 1, inner);
    row(`    ${chalk.gray(option.detail)}`);
  });

  content.push("");
  const toneActive = state.index === 3;
  let toneLine = ` ${toneActive ? brand.amber("▸") : " "} ${chalk.gray("Schreibstil:")} `;
  const toneSegments: Array<{ index: number; start: number; label: string }> = [];
  ONBOARDING_TONES.forEach((tone, index) => {
    const active = state.toneIndex === index;
    const label = ` ${tone.label} `;
    toneSegments.push({ index, start: visibleWidth(toneLine), label: tone.label });
    toneLine += active ? chalk.bgHex("#5C3D1E").hex("#FFFFFF")(label) : chalk.gray(label);
    if (index < ONBOARDING_TONES.length - 1) toneLine += chalk.gray("·");
  });
  content.push(toneLine);
  for (const segment of toneSegments) {
    hit("tone", segment.index, segment.start, segment.start + segment.label.length + 2);
  }

  content.push("");
  content.push(` ${chalk.gray("↑↓ wählen · Enter bestätigen · Esc später · 1–3 direkt")}`);
  return { lines: renderBox("WILLKOMMEN BEI openKot", content, width), hits };
}
