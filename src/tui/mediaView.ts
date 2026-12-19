import chalk from "chalk";
import type { MediaKind } from "../media/types.js";
import { mediaTag } from "../media/types.js";
import { formatBytes } from "./modelHub.js";
import { padAnsi, truncateAnsi } from "./ansi.js";
import { renderBox } from "./box.js";
import type { Key } from "./term.js";
import { bold, brand } from "../lib/ui.js";

/** In-App-Modal für Medien: zuletzt erzeugte/angehängte Dateien und Provider-Settings. */

export interface MediaViewEntry {
  id: number;
  kind: MediaKind;
  name: string;
  path: string;
  size: number;
  durationSeconds?: number;
  width?: number;
  height?: number;
}

export interface MediaViewSettings {
  imageProvider?: string;
  ttsProvider?: string;
  ttsVoice?: string;
  videoProvider?: string;
  outputDir: string;
}

export interface MediaViewState {
  section: "list" | "settings";
  index: number;
  settingIndex: number;
  status: string | null;
}

export type MediaSettingKey = "imageProvider" | "ttsProvider" | "ttsVoice" | "videoProvider";

export type MediaKeyAction =
  | { type: "none" }
  | { type: "close" }
  | { type: "open"; id: number }
  | { type: "play"; id: number }
  | { type: "remove"; id: number }
  | { type: "cycle"; setting: MediaSettingKey; delta: number };

const hairline = (text: string): string => brand.hairline(text);

export function createMediaViewState(): MediaViewState {
  return { section: "list", index: 0, settingIndex: 0, status: null };
}

const SETTINGS: Array<{ key: MediaSettingKey | "outputDir"; label: string }> = [
  { key: "imageProvider", label: "Bild-Provider" },
  { key: "ttsProvider", label: "TTS-Provider" },
  { key: "ttsVoice", label: "Stimme" },
  { key: "videoProvider", label: "Video-Provider" },
  { key: "outputDir", label: "Ausgabeordner" },
];

export function handleMediaKey(
  state: MediaViewState,
  key: Key,
  entries: readonly MediaViewEntry[],
): MediaKeyAction {
  const selected = entries[Math.min(state.index, Math.max(0, entries.length - 1))];

  if (state.section === "settings") {
    switch (key.name) {
      case "escape":
        state.section = "list";
        state.status = null;
        return { type: "none" };
      case "up":
        state.settingIndex = Math.max(0, state.settingIndex - 1);
        return { type: "none" };
      case "down":
        state.settingIndex = Math.min(SETTINGS.length - 1, state.settingIndex + 1);
        return { type: "none" };
      case "left":
      case "right": {
        const setting = SETTINGS[state.settingIndex];
        if (!setting || setting.key === "outputDir") return { type: "none" };
        return { type: "cycle", setting: setting.key, delta: key.name === "left" ? -1 : 1 };
      }
      default:
        return { type: "none" };
    }
  }

  switch (key.name) {
    case "escape":
    case "ctrl-c":
      return { type: "close" };
    case "up":
      state.index = entries.length === 0 ? 0 : (state.index - 1 + entries.length) % entries.length;
      return { type: "none" };
    case "down":
      state.index = entries.length === 0 ? 0 : (state.index + 1) % entries.length;
      return { type: "none" };
    case "char": {
      const text = (key.text ?? "").toLowerCase();
      if (text === "s") {
        state.section = "settings";
        state.settingIndex = 0;
        return { type: "none" };
      }
      if (!selected) return { type: "none" };
      if (text === "o") return { type: "open", id: selected.id };
      if (text === "p") return { type: "play", id: selected.id };
      if (text === "d") return { type: "remove", id: selected.id };
      return { type: "none" };
    }
    default:
      return { type: "none" };
  }
}

export interface MediaBoxInput {
  entries: readonly MediaViewEntry[];
  settings: MediaViewSettings;
  state: MediaViewState;
  width: number;
  height?: number;
}

/** Rendert das Medien-Modal (Liste + Settings) im Espresso-Amber-Gold-Stil. */
export function renderMediaBox(input: MediaBoxInput): string[] {
  const { entries, settings, state, width } = input;
  const boxWidth = Math.min(90, Math.max(58, width - 12));
  const inner = boxWidth - 2;
  const rows: string[] = [];
  const selectedEntry = entries[Math.min(state.index, Math.max(0, entries.length - 1))];

  rows.push(
    padAnsi(
      ` ${brand.amber("◆")} ${bold(brand.white("MEDIEN"))}  ${chalk.gray(`${entries.length} Dateien · ${settings.outputDir}`)}`,
      inner,
    ),
  );
  rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));

  const budget = Math.max(4, (input.height ?? 30) - 16);
  if (entries.length === 0) {
    rows.push(padAnsi(chalk.gray(" Noch keine Medien – /attach <pfad>, /image, /audio oder /video."), inner));
  } else {
    const start = Math.max(0, Math.min(state.index - Math.floor(budget / 2), Math.max(0, entries.length - budget)));
    for (const [offset, entry] of entries.slice(start, start + budget).entries()) {
      const index = start + offset;
      const active = index === state.index && state.section === "list";
      const marker = active ? brand.amber("▸") : " ";
      const meta = [
        formatBytes(entry.size),
        entry.width && entry.height ? `${entry.width}x${entry.height}` : null,
        entry.durationSeconds ? `${entry.durationSeconds.toFixed(1)}s` : null,
      ]
        .filter(Boolean)
        .join(" · ");
      const line = ` ${marker} ${chalk.gray(`${mediaTag(entry.kind)}`)} ${brand.white(truncateAnsi(entry.name, Math.max(10, inner - 30)))} ${chalk.gray(meta)}`;
      rows.push(active ? brand.selection(padAnsi(truncateAnsi(line, inner), inner)) : padAnsi(truncateAnsi(line, inner), inner));
    }
  }

  if (state.section === "settings") {
    rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
    rows.push(padAnsi(` ${bold(brand.amber("EINSTELLUNGEN"))} ${chalk.gray("←→ ändern · Esc zurück")}`, inner));
    for (const [index, setting] of SETTINGS.entries()) {
      const active = index === state.settingIndex;
      const value = setting.key === "outputDir" ? settings.outputDir : (settings[setting.key] ?? "auto");
      const marker = active ? brand.amber("▸") : " ";
      const line = ` ${marker} ${brand.label(setting.label.padEnd(14))} ${brand.white(truncateAnsi(value, Math.max(10, inner - 24)))}`;
      rows.push(active ? brand.selection(padAnsi(line, inner)) : padAnsi(line, inner));
    }
  } else if (selectedEntry) {
    rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
    rows.push(padAnsi(chalk.gray(` ${truncateAnsi(selectedEntry.path, inner - 3)}`), inner));
  }

  if (state.status) {
    rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
    rows.push(padAnsi(` ${brand.sand(truncateAnsi(state.status, inner - 3))}`, inner));
  }

  rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
  rows.push(
    padAnsi(
      state.section === "settings"
        ? chalk.gray(" ↑↓ Feld · ←→ Wert ändern · [Esc] zurück")
        : ` ${brand.amber("[O]")} ${chalk.gray("Öffnen")}  ${brand.amber("[P]")} ${chalk.gray("Abspielen")}  ${brand.amber("[D]")} ${chalk.gray("Aus Liste")}  ${brand.amber("[S]")} ${chalk.gray("Einstellungen")}  ${chalk.gray("[Esc] Schließen")}`,
      inner,
    ),
  );
  return renderBox("MEDIEN", rows, boxWidth);
}
