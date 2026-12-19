import chalk from "chalk";
import { bold, brand } from "../lib/ui.js";
import { THEMES, THEME_NAMES, type ThemeName } from "../ui/themes.js";
import type { MemoryScopeMode, ToneMode } from "../agent/config.js";
import { padAnsi, truncateAnsi, visibleWidth } from "./ansi.js";
import { renderBox } from "./box.js";
import type { Key } from "./term.js";

/**
 * /settings und Ctrl+P: schwebendes Einstellungs-Modal mit Sektionen für
 * Theme, Tonfall, Kontext/Kompression, Berechtigungen und Memory-Scope.
 * Alle Werte kommen aus der Config und werden über den `apply`-Callback
 * sofort gespeichert und angewendet.
 */

export interface SettingsValues {
  theme: ThemeName;
  tone: ToneMode;
  autoCompress: boolean;
  /** Schwelle in Prozent (50–95). */
  compressThreshold: number;
  autoApprove: boolean;
  memoryScope: MemoryScopeMode;
}

export type SettingsSectionId = "theme" | "tone" | "context" | "permissions" | "memory";

export interface SettingsSection {
  id: SettingsSectionId;
  label: string;
}

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { id: "theme", label: "Theme" },
  { id: "tone", label: "Tonfall" },
  { id: "context", label: "Kontext" },
  { id: "permissions", label: "Rechte" },
  { id: "memory", label: "Memory" },
];

export interface SettingsRow {
  id: string;
  label: string;
  detail?: string;
  /** Rechts angezeigter Wert, z. B. "an", "80 %". */
  value?: string;
  /** Ist dieser Wert aktuell aktiv? (Radio-Punkt) */
  current?: boolean;
}

export interface SettingsState {
  section: number;
  row: number;
}

export function createSettingsState(section: SettingsSectionId = "theme"): SettingsState {
  const index = SETTINGS_SECTIONS.findIndex((entry) => entry.id === section);
  return { section: index >= 0 ? index : 0, row: 0 };
}

const TONE_LABELS: Record<ToneMode, { label: string; detail: string }> = {
  pro: { label: "Seriös", detail: "sachlich, präzise (Standard)" },
  balanced: { label: "Ausgewogen", detail: "freundlich, ohne Floskeln" },
  wurst: { label: "Hardcore-Wurst-Koter", detail: "locker, flapsig, mit Humor" },
};

const THRESHOLD_CHOICES = [70, 80, 90] as const;

/** Zeilen der aktiven Sektion – abhängig von den aktuellen Werten. */
export function settingsRows(section: SettingsSectionId, values: SettingsValues): SettingsRow[] {
  switch (section) {
    case "theme":
      return THEME_NAMES.map((name) => ({
        id: `theme-${name}`,
        label: THEMES[name].label,
        detail: THEMES[name].description,
        current: values.theme === name,
      }));
    case "tone":
      return (["pro", "balanced", "wurst"] as const).map((tone) => ({
        id: `tone-${tone}`,
        label: TONE_LABELS[tone].label,
        detail: TONE_LABELS[tone].detail,
        current: values.tone === tone,
      }));
    case "context":
      return [
        {
          id: "auto-compress",
          label: "Auto-Komprimierung",
          detail: "alte Turns zusammenfassen, wenn der Kontext voll läuft",
          value: values.autoCompress ? "an" : "aus",
          current: values.autoCompress,
        },
        {
          id: "threshold",
          label: "Schwelle",
          detail: "ab welcher Auslastung komprimiert wird",
          value: `${Math.round(values.compressThreshold)} %`,
        },
      ];
    case "permissions":
      return [
        {
          id: "auto-approve",
          label: "Auto-Accept für Dateien",
          detail: "writeFile/deleteFile ohne Rückfrage ausführen",
          value: values.autoApprove ? "an" : "aus",
          current: values.autoApprove,
        },
      ];
    case "memory": {
      const modes: Array<{ id: MemoryScopeMode; label: string; detail: string }> = [
        { id: "hybrid", label: "Hybrid", detail: "global + Projekt (Standard)" },
        { id: "project-only", label: "Nur Projekt", detail: "isoliert – globale Memory bleibt außen vor" },
        { id: "global-only", label: "Nur Global", detail: "nur ~/.openkot/MEMORY.md" },
      ];
      return modes.map((mode) => ({
        id: `memory-${mode.id}`,
        label: mode.label,
        detail: mode.detail,
        current: values.memoryScope === mode.id,
      }));
    }
  }
}

export interface SettingsRenderOptions {
  state: SettingsState;
  values: SettingsValues;
  width: number;
}

/** Rendert das komplette Modal als Overlay-Zeilen. */
export function renderSettingsBox({ state, values, width }: SettingsRenderOptions): string[] {
  const boxWidth = Math.min(74, Math.max(52, width - 16));
  const inner = boxWidth - 2;
  const rows: string[] = [];

  // Sektions-Tabs oben: aktive Sektion in Amber, der Rest gedämpft.
  const tabParts = SETTINGS_SECTIONS.map((section, index) =>
    index === state.section
      ? bold(brand.amber(`▸ ${section.label}`))
      : brand.label(section.label),
  );
  rows.push(padAnsi(` ${tabParts.join(brand.hairline("  ·  "))}`, inner));
  rows.push(brand.hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));

  const section = SETTINGS_SECTIONS[state.section];
  const sectionRows = settingsRows(section.id, values);
  for (const [index, entry] of sectionRows.entries()) {
    const active = index === state.row;
    const marker = active ? brand.amber("▸") : " ";
    const radio = entry.current === undefined ? " " : entry.current ? brand.amber("●") : chalk.gray("○");
    const label = active ? bold(brand.white(entry.label)) : brand.white(entry.label);
    const prefix = ` ${marker} ${radio} ${label}`;
    const value = entry.value ? brand.sand(entry.value) : "";
    // Detailtext bekommt genau den Platz, der neben Wert und Rand bleibt –
    // mindestens zwei Spalten Abstand zum rechtsbündigen Wert.
    const detailSpace = inner - visibleWidth(prefix) - visibleWidth(value) - 2;
    const detail =
      entry.detail && detailSpace > 6 ? chalk.gray(truncateAnsi(` ${entry.detail}`, detailSpace)) : "";
    const left = `${prefix}${detail}`;
    const gap = Math.max(2, inner - visibleWidth(left) - visibleWidth(value));
    rows.push(padAnsi(`${left}${" ".repeat(gap)}${value}`, inner));
  }

  rows.push(brand.hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
  rows.push(
    padAnsi(
      chalk.gray(" ←→/Tab Sektion · ↑↓ Option · Enter wählen · Esc schließen"),
      inner,
    ),
  );
  return renderBox(" EINSTELLUNGEN ", rows, boxWidth);
}

export type SettingsPatch = Partial<SettingsValues>;

export interface SettingsHandlers {
  values: SettingsValues;
  apply: (patch: SettingsPatch) => void;
  close: () => void;
}

function nextThreshold(current: number): number {
  const choices = [...THRESHOLD_CHOICES];
  const index = choices.indexOf(current as (typeof THRESHOLD_CHOICES)[number]);
  return choices[(index + 1) % choices.length];
}

/**
 * Tastatur-Logik des Modals. Liefert true, wenn die Taste verarbeitet wurde
 * (und ein Re-Render nötig ist).
 */
export function handleSettingsKey(state: SettingsState, key: Key, handlers: SettingsHandlers): boolean {
  const section = SETTINGS_SECTIONS[state.section];
  const rows = settingsRows(section.id, handlers.values);

  switch (key.name) {
    case "escape":
    case "ctrl-c":
    case "ctrl-p":
      handlers.close();
      return true;
    case "tab":
    case "right":
      state.section = (state.section + 1) % SETTINGS_SECTIONS.length;
      state.row = 0;
      return true;
    case "left":
      state.section = (state.section - 1 + SETTINGS_SECTIONS.length) % SETTINGS_SECTIONS.length;
      state.row = 0;
      return true;
    case "up":
      state.row = rows.length === 0 ? 0 : (state.row - 1 + rows.length) % rows.length;
      return true;
    case "down":
      state.row = rows.length === 0 ? 0 : (state.row + 1) % rows.length;
      return true;
    case "enter":
    case "char": {
      if (key.name === "char" && key.text !== " ") return false;
      const row = rows[state.row];
      if (!row) return true;
      if (row.id.startsWith("theme-")) {
        handlers.apply({ theme: row.id.slice("theme-".length) as ThemeName });
      } else if (row.id.startsWith("tone-")) {
        handlers.apply({ tone: row.id.slice("tone-".length) as ToneMode });
      } else if (row.id.startsWith("memory-")) {
        handlers.apply({ memoryScope: row.id.slice("memory-".length) as MemoryScopeMode });
      } else if (row.id === "auto-compress") {
        handlers.apply({ autoCompress: !handlers.values.autoCompress });
      } else if (row.id === "threshold") {
        handlers.apply({ compressThreshold: nextThreshold(handlers.values.compressThreshold) });
      } else if (row.id === "auto-approve") {
        handlers.apply({ autoApprove: !handlers.values.autoApprove });
      }
      return true;
    }
    default:
      return false;
  }
}
