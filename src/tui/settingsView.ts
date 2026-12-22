import chalk from "chalk";
import { bold, brand } from "../lib/ui.js";
import { THEME_NAMES, type ThemeName } from "../ui/themes.js";
import type { EffortLevel, MemoryScopeMode, PermissionMode, ToneMode } from "../agent/config.js";
import { EFFORT_INFO, EFFORT_LEVELS } from "../agent/config.js";
import { padAnsi, truncateAnsi, visibleWidth } from "./ansi.js";
import { renderBox } from "./box.js";
import type { Key } from "./term.js";

/**
 * /settings und Ctrl+P: schwebendes Einstellungs-Modal mit vier verständlichen
 * Bereichen – Modell & KI-Anbieter, Aussehen, Schreibstil, Automatik &
 * Gedächtnis. Die View ist reine Render-/Key-Logik: Werte kommen aus der
 * Config, Änderungen gehen als Aktionen an den Aufrufer (chat.ts).
 */

export interface SettingsModelOption {
  provider: string;
  model: string;
}

export interface SettingsValues {
  theme: ThemeName;
  tone: ToneMode;
  /** Zugriffsstufe: ask, auto oder full. */
  permissionMode: PermissionMode;
  autoCompress: boolean;
  memoryScope: MemoryScopeMode;
  provider: string;
  model: string;
  /** Smart-Dual: Planer-Modell für den Plan Mode ("" = wie aktiv). */
  plannerModel: string;
  /** Smart-Dual: Coder-Modell für den Build Mode ("" = wie aktiv). */
  coderModel: string;
  /** Beim Start nach neuen Versionen schauen? */
  updateCheck: boolean;
  /** Denktiefe des Modells (Schnell, Ausgewogen, Gründlich, Maximum). */
  effort: EffortLevel;
  localModels: string[];
  cloudModels: SettingsModelOption[];
}

export type SettingsSectionId = "model" | "theme" | "tone" | "automation";

export interface SettingsSection {
  id: SettingsSectionId;
  label: string;
  /** Kurzlabel für schmale Terminals. */
  short: string;
}

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { id: "model", label: "Modell & KI-Anbieter", short: "Modell" },
  { id: "theme", label: "Aussehen", short: "Aussehen" },
  { id: "tone", label: "Schreibstil", short: "Stil" },
  { id: "automation", label: "Automatik & Gedächtnis", short: "Automatik" },
];

export interface SettingsRow {
  id: string;
  label: string;
  detail?: string;
  /** Rechts angezeigter Wert, z. B. "An", "80 %". */
  value?: string;
  /** Ist dieser Wert aktuell aktiv? (Radio-Punkt) */
  current?: boolean;
  kind: "option" | "model" | "action" | "info";
  provider?: string;
  model?: string;
}

export interface SettingsState {
  section: number;
  row: number;
}

export function createSettingsState(section: SettingsSectionId = "model"): SettingsState {
  const index = SETTINGS_SECTIONS.findIndex((entry) => entry.id === section);
  return { section: index >= 0 ? index : 0, row: 0 };
}

const TONE_LABELS: Record<ToneMode, { label: string; detail: string }> = {
  pro: { label: "Sachlich & Direkt", detail: "kurz und präzise, ohne Floskeln (Standard)" },
  balanced: { label: "Freundlich", detail: "warm und aufgeräumt" },
  wurst: { label: "Locker mit Humor", detail: "flapsig, aber immer präzise" },
};

const THEME_LABELS: Record<ThemeName, { label: string; detail: string }> = {
  amber: { label: "Bernstein", detail: "warmes Gold auf Schwarz (Standard)" },
  cobalt: { label: "Blau", detail: "kühles Blau auf dunklem Slate" },
  monochrome: { label: "Schwarz-Weiß", detail: "minimal, ohne bunte Akzente" },
  emerald: { label: "Grün", detail: "gedämpftes Smaragd im Terminal-Look" },
};

/** Zeilen der aktiven Sektion – abhängig von den aktuellen Werten. */
export function settingsRows(section: SettingsSectionId, values: SettingsValues): SettingsRow[] {
  switch (section) {
    case "model": {
      const rows: SettingsRow[] = values.localModels.map((model) => ({
        id: `model-ollama-${model}`,
        label: model,
        detail: "Lokal installiert",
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
      rows.push(
        {
          id: "action-models",
          label: "Alle Modelle",
          detail: "vollständiger Model-Hub",
          value: "[M]",
          kind: "action",
        },
        {
          id: "action-connect",
          label: "API-Key einrichten",
          detail: "neuen KI-Anbieter verbinden",
          value: "[C]",
          kind: "action",
        },
        {
          id: "dual-planner",
          label: "Planer-Modell",
          detail: "Smart-Dual · eigenes Modell für den Plan Mode",
          value: values.plannerModel || "wie aktiv",
          kind: "action",
        },
        {
          id: "dual-coder",
          label: "Coder-Modell",
          detail: "Smart-Dual · eigenes Modell für den Build Mode",
          value: values.coderModel || "wie aktiv",
          kind: "action",
        },
        ...EFFORT_LEVELS.map((level) => ({
          id: `effort-${level}`,
          label: `Denktiefe: ${EFFORT_INFO[level].label}`,
          detail: EFFORT_INFO[level].description,
          current: values.effort === level,
          kind: "option" as const,
        })),
      );
      return rows;
    }
    case "theme":
      return THEME_NAMES.map((name) => ({
        id: `theme-${name}`,
        label: THEME_LABELS[name].label,
        detail: THEME_LABELS[name].detail,
        current: values.theme === name,
        kind: "option",
      }));
    case "tone":
      return (["pro", "balanced", "wurst"] as const).map((tone) => ({
        id: `tone-${tone}`,
        label: TONE_LABELS[tone].label,
        detail: TONE_LABELS[tone].detail,
        current: values.tone === tone,
        kind: "option",
      }));
    case "automation":
      return [
        ...(
          [
            { id: "ask", label: "Genehmigung anfordern", detail: "fragt bei Löschungen, Shell und externen Pfaden" },
            { id: "auto", label: "Für mich genehmigen", detail: "Projektdateien direkt · Shell fragt (Standard)" },
            { id: "full", label: "Uneingeschränkter Zugriff", detail: "Datei- und Shell-Aktionen sofort (dauerhaft)" },
          ] as const
        ).map((option) => ({
          id: `permission-${option.id}`,
          label: option.label,
          detail: option.detail,
          current: values.permissionMode === option.id,
          kind: "option" as const,
        })),
        {
          id: "auto-compress",
          label: "Chat automatisch kürzen",
          detail: "hält lange Chats klein (fasst ab 50 % des Kontexts Altes zusammen)",
          value: values.autoCompress ? "An" : "Aus",
          current: values.autoCompress,
          kind: "option",
        },
        {
          id: "update-check",
          label: "Neue Version melden",
          detail: "prüft höchstens alle 6 Stunden im Hintergrund",
          value: values.updateCheck ? "An" : "Aus",
          current: values.updateCheck,
          kind: "option",
        },
        {
          id: "memory-hybrid",
          label: "Gedächtnis: Allgemein + Projekt",
          detail: "gemeinsames Wissen plus Projektdetails",
          current: values.memoryScope === "hybrid",
          kind: "option",
        },
        {
          id: "memory-project-only",
          label: "Gedächtnis: Nur dieses Projekt",
          detail: "alles bleibt in diesem Projektordner",
          current: values.memoryScope === "project-only",
          kind: "option",
        },
        {
          id: "memory-global-only",
          label: "Gedächtnis: Nur Allgemein",
          detail: "nur persönliches Wissen, keine Projektdetails",
          current: values.memoryScope === "global-only",
          kind: "option",
        },

      ];
  }
}

export type SettingsPatch = Partial<
  Pick<SettingsValues, "theme" | "tone" | "permissionMode" | "autoCompress" | "memoryScope" | "updateCheck" | "effort">
>;

export type SettingsAction =
  | { type: "close" }
  | { type: "apply"; patch: SettingsPatch }
  | { type: "select-model"; provider: string; model: string }
  | { type: "assign-dual"; slot: "planner" | "coder" }
  | { type: "open-models" }
  | { type: "open-connect" };

export interface SettingsKeyResult {
  /** Taste wurde konsumiert – der Aufrufer soll neu rendern. */
  handled: boolean;
  actions: SettingsAction[];
}

/** Aktion beim Bestätigen einer Zeile (Enter/Space oder Mausklick). */
function activateRow(row: SettingsRow | undefined, values: SettingsValues): SettingsAction[] {
  if (!row) return [];
  switch (row.kind) {
    case "info":
      return [];
    case "model":
      return row.provider && row.model ? [{ type: "select-model", provider: row.provider, model: row.model }] : [];
    case "action":
      if (row.id === "action-models") return [{ type: "open-models" }];
      if (row.id === "action-connect") return [{ type: "open-connect" }];
      if (row.id === "dual-planner") return [{ type: "assign-dual", slot: "planner" }];
      if (row.id === "dual-coder") return [{ type: "assign-dual", slot: "coder" }];
      return [];
    default: {
      if (row.id.startsWith("tone-")) return [{ type: "apply", patch: { tone: row.id.slice(5) as ToneMode } }];
      if (row.id.startsWith("theme-")) return [{ type: "apply", patch: { theme: row.id.slice(6) as ThemeName } }];
      if (row.id.startsWith("effort-")) {
        return [{ type: "apply", patch: { effort: row.id.slice("effort-".length) as EffortLevel } }];
      }
      if (row.id.startsWith("memory-")) {
        return [{ type: "apply", patch: { memoryScope: row.id.slice(7) as MemoryScopeMode } }];
      }
      if (row.id.startsWith("permission-")) {
        return [{ type: "apply", patch: { permissionMode: row.id.slice("permission-".length) as PermissionMode } }];
      }
      if (row.id === "auto-compress") return [{ type: "apply", patch: { autoCompress: !values.autoCompress } }];
      if (row.id === "update-check") return [{ type: "apply", patch: { updateCheck: !values.updateCheck } }];
      return [];
    }
  }
}

/** Aktionen für die aktuell markierte Zeile (Mausklick oder Enter). */
export function activateSettingsRow(state: SettingsState, values: SettingsValues): SettingsAction[] {
  const section = SETTINGS_SECTIONS[state.section];
  return activateRow(settingsRows(section.id, values)[state.row], values);
}

/**
 * Tastatur-Logik des Modals. Ziffern 1–4 springen direkt zu einem Bereich,
 * ←/→/Tab wechseln, ↑/↓ wählen (Theme-Wechsel wird live vorgeschaut),
 * Enter/Space aktiviert, M/C sind die Schnellaktionen für Modelle/Connect.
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
      // Aussehen-Reiter: Durchschalten zeigt die Farben sofort.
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
    .map((part) => (part.index === state.section ? bold(brand.amber(part.label)) : brand.label(part.label)))
    .join("  ");
  rows.push(padAnsi(` ${tabLine}`, inner));
  rows.push(brand.hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));

  const section = SETTINGS_SECTIONS[state.section];
  const sectionRows = settingsRows(section.id, values);
  // Modell-Bereich zeigt oben, was gerade aktiv ist.
  if (section.id === "model") {
    rows.push(
      padAnsi(` ${chalk.gray("Aktiv")}  ${bold(brand.white(`${values.provider} · ${values.model}`))}`, inner),
    );
  }
  for (const [index, entry] of sectionRows.entries()) {
    const active = index === state.row;
    const marker = active ? brand.amber("▸") : " ";
    const radio = entry.current === undefined ? " " : entry.current ? brand.amber("●") : chalk.gray("○");
    const label = active ? bold(brand.white(entry.label)) : brand.white(entry.label);
    const prefix = ` ${marker} ${radio} ${label}`;
    const value = entry.value ? brand.sand(entry.value) : "";
    // Erklärung bekommt genau den Platz, der neben Wert und Rand bleibt.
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
  | { kind: "row"; index: number }
  | { kind: "footer" };

/**
 * Ergebnis eines Mausklicks auf das gerenderte Modal. Die Koordinaten werden
 * über dieselben Layout-Funktionen aufgelöst, die auch das Rendering nutzt –
 * dadurch können Hitbox und sichtbare Zeile nie auseinanderlaufen.
 */
export type SettingsClickResult =
  | { kind: "section"; index: number }
  | { kind: "row"; index: number; actions: SettingsAction[] }
  | { kind: "footer" }
  | { kind: "outside" }
  | null;

/** Ein Linksklick (x/y 0-basiert) auf das Settings-Modal. */
export function settingsMouseClick(
  x: number,
  y: number,
  width: number,
  height: number,
  state: SettingsState,
  values: SettingsValues,
): SettingsClickResult {
  const hit = settingsHitTest(x, y, width, height, state, values);
  if (!hit) {
    return settingsContainsPoint(x, y, width, height, state, values) ? null : { kind: "outside" };
  }
  if (hit.kind === "section") return { kind: "section", index: hit.index };
  if (hit.kind === "footer") return { kind: "footer" };
  const rows = settingsRows(SETTINGS_SECTIONS[state.section].id, values);
  return { kind: "row", index: hit.index, actions: activateRow(rows[hit.index], values) };
}

/** Position und Größe der Settings-Karte im Terminal (0-basiert). */
export function settingsCardBounds(
  width: number,
  height: number,
  state: SettingsState,
  values: SettingsValues,
): { x: number; y: number; width: number; height: number } {
  const boxWidth = settingsBoxWidth(width);
  const lineCount = settingsLineCount(state, values);
  return {
    x: Math.max(0, Math.floor((width - boxWidth) / 2)),
    y: Math.max(0, Math.floor((height - lineCount) / 2)),
    width: boxWidth,
    height: lineCount,
  };
}

/** Liegt der Klick innerhalb der Karte? (Für „Klick außerhalb schließt“.) */
export function settingsContainsPoint(
  x: number,
  y: number,
  width: number,
  height: number,
  state: SettingsState,
  values: SettingsValues,
): boolean {
  const bounds = settingsCardBounds(width, height, state, values);
  return x >= bounds.x && x < bounds.x + bounds.width && y >= bounds.y && y < bounds.y + bounds.height;
}

/**
 * Maus-Hit-Test für das Modal: Reiter-Zeile, jede Optionszeile und der
 * [Speichern & Schließen]-Button. Nutzt dieselben Layout-Konstanten wie das
 * Rendering, damit Klickpositionen exakt passen. x/y sind 0-basiert.
 */
export function settingsHitTest(
  x: number,
  y: number,
  width: number,
  height: number,
  state: SettingsState,
  values: SettingsValues,
): SettingsHit | null {
  const bounds = settingsCardBounds(width, height, state, values);
  const localX = x - bounds.x;
  const localY = y - bounds.y;
  if (localX < 0 || localX >= bounds.width || localY < 0 || localY >= bounds.height) return null;

  // Zeilen im Rahmen: 0 Border, 1 Padding, 2 Reiter, 3 Hairline, dann Optionen.
  if (localY === 2) {
    const innerX = localX - 1;
    const part = sectionTabParts(bounds.width - 2).find((entry) => innerX >= entry.start && innerX < entry.end);
    return part ? { kind: "section", index: part.index } : null;
  }
  const firstRow = 4 + (SETTINGS_SECTIONS[state.section].id === "model" ? 1 : 0);
  const rowCount = settingsRows(SETTINGS_SECTIONS[state.section].id, values).length;
  if (localY >= firstRow && localY < firstRow + rowCount) return { kind: "row", index: localY - firstRow };
  // Footer-Button: drittletzte Zeile (Rahmen unten, Padding, Footer).
  if (localY === bounds.height - 3) return { kind: "footer" };
  return null;
}
