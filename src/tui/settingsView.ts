import chalk from "chalk";
import { bold, brand } from "../lib/ui.js";
import { THEMES, THEME_NAMES, type ThemeName } from "../ui/themes.js";
import type { MemoryScopeMode, ToneMode } from "../agent/config.js";
import { padAnsi, truncateAnsi, visibleWidth } from "./ansi.js";
import { renderBox } from "./box.js";
import type { Key } from "./term.js";

/**
 * /settings und Ctrl+P: schwebendes Einstellungs-Modal mit vier Reitern
 * (Allgemein, Modell & Provider, Theme & Look, Kontext & Memory).
 * Die View ist reine Render-/Key-Logik: Werte kommen aus der Config, Änderungen
 * gehen als Aktionen an den Aufrufer (chat.ts), der sie sofort anwendet.
 */

export interface SettingsModelOption {
  provider: string;
  model: string;
}

export interface SettingsValues {
  theme: ThemeName;
  tone: ToneMode;
  autoApprove: boolean;
  mouseMode: "click" | "text";
  autoCompress: boolean;
  /** Schwelle in Prozent (60 / 70 / 80). */
  compressThreshold: number;
  memoryScope: MemoryScopeMode;
  provider: string;
  model: string;
  localModels: string[];
  cloudModels: SettingsModelOption[];
}

export type SettingsSectionId = "general" | "model" | "theme" | "context";

export interface SettingsSection {
  id: SettingsSectionId;
  label: string;
  /** Kurzlabel für schmale Terminals. */
  short: string;
}

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { id: "general", label: "Allgemein", short: "Allg." },
  { id: "model", label: "Modell & Provider", short: "Modell" },
  { id: "theme", label: "Theme & Look", short: "Theme" },
  { id: "context", label: "Kontext & Memory", short: "Memory" },
];

export interface SettingsRow {
  id: string;
  label: string;
  detail?: string;
  /** Rechts angezeigter Wert, z. B. "an", "80 %". */
  value?: string;
  /** Ist dieser Wert aktuell aktiv? (Radio-Punkt) */
  current?: boolean;
  kind: "option" | "model" | "action";
  provider?: string;
  model?: string;
}

export interface SettingsState {
  section: number;
  row: number;
}

export function createSettingsState(section: SettingsSectionId = "general"): SettingsState {
  const index = SETTINGS_SECTIONS.findIndex((entry) => entry.id === section);
  return { section: index >= 0 ? index : 0, row: 0 };
}

const TONE_LABELS: Record<ToneMode, { label: string; detail: string }> = {
  pro: { label: "Seriös", detail: "sachlich, präzise (Standard)" },
  balanced: { label: "Ausgewogen", detail: "freundlich, ohne Floskeln" },
  wurst: { label: "Hardcore-Wurst-Koter", detail: "locker, flapsig, mit Humor" },
};

const THRESHOLD_CHOICES = [60, 70, 80] as const;

/** Zeilen der aktiven Sektion – abhängig von den aktuellen Werten. */
export function settingsRows(section: SettingsSectionId, values: SettingsValues): SettingsRow[] {
  switch (section) {
    case "general":
      return [
        ...(["pro", "balanced", "wurst"] as const).map((tone) => ({
          id: `tone-${tone}`,
          label: TONE_LABELS[tone].label,
          detail: TONE_LABELS[tone].detail,
          current: values.tone === tone,
          kind: "option" as const,
        })),
        {
          id: "auto-approve",
          label: "Auto-Accept Dateien",
          detail: values.autoApprove ? "im Projektordner ohne Rückfrage" : "immer fragen",
          value: values.autoApprove ? "AN" : "AUS",
          current: values.autoApprove,
          kind: "option",
        },
        {
          id: "mouse-mode",
          label: "Maus / Text-Markierung",
          detail: values.mouseMode === "click" ? "Klick-UI (Maus-Support)" : "Text-Auswahl-Modus (Alt+M)",
          value: values.mouseMode === "click" ? "Klick-UI" : "Text-Auswahl",
          current: values.mouseMode === "click",
          kind: "option",
        },
      ];
    case "model": {
      const rows: SettingsRow[] = values.localModels.map((model) => ({
        id: `model-ollama-${model}`,
        label: model,
        detail: "Ollama · installiert",
        provider: "ollama",
        model,
        current: values.provider === "ollama" && values.model === model,
        kind: "model",
      }));
      for (const entry of values.cloudModels) {
        rows.push({
          id: `model-${entry.provider}-${entry.model}`,
          label: entry.model,
          detail: `${entry.provider} · verbunden`,
          provider: entry.provider,
          model: entry.model,
          current: values.provider === entry.provider && values.model === entry.model,
          kind: "model",
        });
      }
      if (rows.length === 0) {
        rows.push({
          id: "model-none",
          label: "Keine Modelle gefunden",
          detail: "[M] Model-Hub oder [C] Provider verbinden",
          kind: "action",
        });
      }
      return rows;
    }
    case "theme":
      return THEME_NAMES.map((name) => ({
        id: `theme-${name}`,
        label: THEMES[name].label,
        detail: THEMES[name].description,
        current: values.theme === name,
        kind: "option" as const,
      }));
    case "context":
      return [
        {
          id: "auto-compress",
          label: "Auto-Komprimierung",
          detail: values.autoCompress ? "alte Turns zusammenfassen" : "Verlauf bleibt unangetastet",
          value: values.autoCompress ? "AN" : "AUS",
          current: values.autoCompress,
          kind: "option",
        },
        {
          id: "threshold",
          label: "Schwellenwert",
          detail: "ab welcher Auslastung komprimiert wird",
          value: `${Math.round(values.compressThreshold)} %`,
          kind: "option",
        },
        ...(["hybrid", "project-only", "global-only"] as const).map((mode) => ({
          id: `memory-${mode}`,
          label:
            mode === "hybrid" ? "Hybrid" : mode === "project-only" ? "Nur dieses Projekt" : "Nur Global",
          detail:
            mode === "hybrid"
              ? "Global + Projekt"
              : mode === "project-only"
                ? "Speichert Fakten nur für diesen Projektordner"
                : "Nur ~/.openkot/MEMORY.md",
          current: values.memoryScope === mode,
          kind: "option" as const,
        })),
        { id: "action-soul", label: "SOUL.md bearbeiten", detail: "globale oder lokale Seele im Editor", value: "[S]", kind: "action" },
        { id: "action-context", label: "CONTEXT.md öffnen", detail: "Handoff-Stand ansehen/syncen", value: "[O]", kind: "action" },
      ];
  }
}

/** Aktionen für die aktuell markierte Zeile (Mausklick oder Enter). */
export function activateSettingsRow(state: SettingsState, values: SettingsValues): SettingsAction[] {
  const section = SETTINGS_SECTIONS[state.section];
  return activateRow(settingsRows(section.id, values)[state.row], values);
}

export type SettingsPatch = Partial<
  Pick<SettingsValues, "theme" | "tone" | "autoApprove" | "mouseMode" | "autoCompress" | "compressThreshold" | "memoryScope">
>;

export type SettingsAction =
  | { type: "close" }
  | { type: "apply"; patch: SettingsPatch }
  | { type: "select-model"; provider: string; model: string }
  | { type: "open-models" }
  | { type: "open-connect" }
  | { type: "edit-soul" }
  | { type: "open-context" };

export interface SettingsKeyResult {
  /** Taste wurde konsumiert – der Aufrufer soll neu rendern. */
  handled: boolean;
  actions: SettingsAction[];
}

function nextThreshold(current: number): number {
  const choices = [...THRESHOLD_CHOICES];
  const index = choices.indexOf(current as (typeof THRESHOLD_CHOICES)[number]);
  return choices[(index + 1) % choices.length];
}

/** Aktion beim Bestätigen einer Zeile (Enter/Space oder Mausklick). */
function activateRow(row: SettingsRow | undefined, values: SettingsValues): SettingsAction[] {
  if (!row) return [];
  switch (row.kind) {
    case "model":
      return row.provider && row.model ? [{ type: "select-model", provider: row.provider, model: row.model }] : [];
    case "action":
      if (row.id === "action-soul") return [{ type: "edit-soul" }];
      if (row.id === "action-context") return [{ type: "open-context" }];
      return [];
    default: {
      if (row.id.startsWith("tone-")) return [{ type: "apply", patch: { tone: row.id.slice(5) as ToneMode } }];
      if (row.id.startsWith("theme-")) return [{ type: "apply", patch: { theme: row.id.slice(6) as ThemeName } }];
      if (row.id.startsWith("memory-")) {
        return [{ type: "apply", patch: { memoryScope: row.id.slice(7) as MemoryScopeMode } }];
      }
      if (row.id === "auto-approve") return [{ type: "apply", patch: { autoApprove: !values.autoApprove } }];
      if (row.id === "mouse-mode") {
        return [{ type: "apply", patch: { mouseMode: values.mouseMode === "click" ? "text" : "click" } }];
      }
      if (row.id === "auto-compress") return [{ type: "apply", patch: { autoCompress: !values.autoCompress } }];
      if (row.id === "threshold") return [{ type: "apply", patch: { compressThreshold: nextThreshold(values.compressThreshold) } }];
      return [];
    }
  }
}

/**
 * Tastatur-Logik des Modals. Ziffern 1–4 springen direkt zu einem Reiter,
 * ←/→/Tab wechseln, ↑/↓ wählen (Theme-Wechsel wird live vorgeschaut),
 * Enter/Space aktiviert, M/C/S/O sind die Schnellaktionen.
 */
export function handleSettingsKey(state: SettingsState, key: Key, values: SettingsValues): SettingsKeyResult {
  const section = SETTINGS_SECTIONS[state.section];
  const rows = settingsRows(section.id, values);
  const done = (actions: SettingsAction[] = []): SettingsKeyResult => ({ handled: true, actions });

  switch (key.name) {
    case "escape":
    case "ctrl-c":
    case "ctrl-p":
      return done([{ type: "close" }]);
    case "tab":
    case "right":
      state.section = (state.section + 1) % SETTINGS_SECTIONS.length;
      state.row = 0;
      return done();
    case "left":
      state.section = (state.section - 1 + SETTINGS_SECTIONS.length) % SETTINGS_SECTIONS.length;
      state.row = 0;
      return done();
    case "up":
    case "down": {
      if (rows.length === 0) return done();
      state.row = (state.row + (key.name === "up" ? -1 : 1) + rows.length) % rows.length;
      // Theme-Reiter: Durchschalten zeigt die Farben sofort.
      if (section.id === "theme") {
        const row = rows[state.row];
        if (row) return done([{ type: "apply", patch: { theme: row.id.slice(6) as ThemeName } }]);
      }
      return done();
    }
    case "enter":
    case "char": {
      if (key.name === "char") {
        const text = (key.text ?? "").toLowerCase();
        if (/^[1-4]$/.test(text)) {
          state.section = Number(text) - 1;
          state.row = 0;
          return done();
        }
        if (text === "m") return done([{ type: "open-models" }]);
        if (text === "c") return done([{ type: "open-connect" }]);
        if (text === "s") return done([{ type: "edit-soul" }]);
        if (text === "o") return done([{ type: "open-context" }]);
        if (text !== " ") return { handled: false, actions: [] };
      }
      return done(activateRow(rows[state.row], values));
    }
    default:
      return { handled: false, actions: [] };
  }
}

const PADDING_ROWS = 1;

/** Boxbreite – identisch für Render und Maus-Hit-Test. */
export function settingsBoxWidth(width: number): number {
  return Math.min(88, Math.max(56, width - 16));
}

/** Höhe des Modals in Zeilen (inkl. Rahmen) – für Zentrierung und Hit-Test. */
export function settingsLineCount(state: SettingsState, values: SettingsValues): number {
  const section = SETTINGS_SECTIONS[state.section].id;
  const rows = settingsRows(section, values).length;
  // Rahmen oben/unten + Padding + Reiter + 2 Hairlines + Optionen + Footer (+ Aktiv-Zeile)
  return rows + 8 + (section === "model" ? 1 : 0);
}

interface SectionTabPart {
  index: number;
  label: string;
  start: number;
  end: number;
}

/**
 * Reiter-Zeile als Textteile – dieselben Offsets für Render und Klick.
 * Passt die volle Beschriftung nicht, werden Kurzlabels genutzt.
 */
function sectionTabParts(inner: number): SectionTabPart[] {
  const full = SETTINGS_SECTIONS.map((section, index) => `[${index + 1} ${section.label}]`);
  const short = SETTINGS_SECTIONS.map((section, index) => `[${index + 1} ${section.short}]`);
  const labels =
    full.join("  ").length <= inner - 1 ? full : short.join("  ").length <= inner - 1 ? short : full;
  let offset = 1; // führendes Leerzeichen
  const parts: SectionTabPart[] = [];
  labels.forEach((label, index) => {
    parts.push({ index, label, start: offset, end: offset + label.length });
    offset += label.length + 2; // zwei Leerzeichen Trenner
  });
  return parts;
}

export interface SettingsRenderOptions {
  state: SettingsState;
  values: SettingsValues;
  width: number;
}

/** Rendert das komplette Modal als Overlay-Zeilen. */
export function renderSettingsBox({ state, values, width }: SettingsRenderOptions): string[] {
  const boxWidth = settingsBoxWidth(width);
  const inner = boxWidth - 2;
  const rows: string[] = [];

  // Padding oben – Luft zum Rahmen.
  for (let index = 0; index < PADDING_ROWS; index++) rows.push(padAnsi("", inner));

  // Reiter: aktiver Reiter in Amber, die anderen gedämpft.
  const tabLine = sectionTabParts(inner)
    .map((part) =>
      part.index === state.section ? bold(brand.amber(part.label)) : brand.label(part.label),
    )
    .join("  ");
  rows.push(padAnsi(` ${tabLine}`, inner));
  rows.push(brand.hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));

  const section = SETTINGS_SECTIONS[state.section];
  const sectionRows = settingsRows(section.id, values);
  // Modell-Reiter zeigt oben, was gerade aktiv ist.
  if (section.id === "model") {
    rows.push(padAnsi(` ${chalk.gray("Aktiv")}  ${bold(brand.white(`${values.provider} · ${values.model}`))}`, inner));
  }
  for (const [index, entry] of sectionRows.entries()) {
    const active = index === state.row;
    const marker = active ? brand.amber("▸") : " ";
    const radio = entry.current === undefined ? " " : entry.current ? brand.amber("●") : chalk.gray("○");
    const label = active ? bold(brand.white(entry.label)) : brand.white(entry.label);
    const prefix = ` ${marker} ${radio} ${label}`;
    const value = entry.value ? brand.sand(entry.value) : "";
    const detailSpace = inner - visibleWidth(prefix) - visibleWidth(value) - 2;
    const detail =
      entry.detail && detailSpace > 6 ? chalk.gray(truncateAnsi(` ${entry.detail}`, detailSpace)) : "";
    const left = `${prefix}${detail}`;
    // Eine Spalte Luft zum rechten Rahmen bleibt immer.
    const gap = Math.max(2, inner - visibleWidth(left) - visibleWidth(value) - 1);
    rows.push(padAnsi(`${left}${" ".repeat(gap)}${value}`, inner));
  }

  rows.push(brand.hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
  // Klarer Abschluss: Speichern passiert sofort, Esc schließt.
  rows.push(
    padAnsi(
      ` ${brand.selection(bold(brand.white(" Speichern & Schließen (Esc) ")))}  ${chalk.gray("alles wird sofort gespeichert")}`,
      inner,
    ),
  );
  for (let index = 0; index < PADDING_ROWS; index++) rows.push(padAnsi("", inner));
  return renderBox(" EINSTELLUNGEN ", rows, boxWidth);
}

export type SettingsHit =
  | { kind: "section"; index: number }
  | { kind: "row"; index: number };

/**
 * Maus-Hit-Test für das Modal: Reiter-Zeile und Optionszeilen. Nutzt dieselben
 * Layout-Konstanten wie das Rendering, damit Klickpositionen exakt passen.
 * x/y sind 0-basiert.
 */
export function settingsHitTest(
  x: number,
  y: number,
  width: number,
  height: number,
  state: SettingsState,
  values: SettingsValues,
): SettingsHit | null {
  const boxWidth = settingsBoxWidth(width);
  const lineCount = settingsLineCount(state, values);
  const x0 = Math.max(0, Math.floor((width - boxWidth) / 2));
  const y0 = Math.max(0, Math.floor((height - lineCount) / 2));
  const localX = x - x0;
  const localY = y - y0;
  if (localX < 0 || localX >= boxWidth || localY < 0 || localY >= lineCount) return null;

  // Zeilen im Rahmen: 0 Border, 1 Padding, 2 Reiter, 3 Hairline, dann Optionen.
  if (localY === 2) {
    const innerX = localX - 1;
    const part = sectionTabParts(boxWidth - 2).find((entry) => innerX >= entry.start && innerX < entry.end);
    return part ? { kind: "section", index: part.index } : null;
  }
  const firstRow = 4 + (SETTINGS_SECTIONS[state.section].id === "model" ? 1 : 0);
  const rowCount = settingsRows(SETTINGS_SECTIONS[state.section].id, values).length;
  if (localY >= firstRow && localY < firstRow + rowCount) return { kind: "row", index: localY - firstRow };
  return null;
}
