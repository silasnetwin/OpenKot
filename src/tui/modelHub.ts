import chalk from "chalk";
import { apiKeyFor, type CkConfig, type ProviderName } from "../agent/config.js";
import { bold, brand } from "../lib/ui.js";
import { padAnsi, truncateAnsi, visibleWidth } from "./ansi.js";
import { renderBox } from "./box.js";

/**
 * In-App Model-Hub: lokale Ollama-Modelle (installiert + 1-Klick-Download)
 * und Cloud-Angebote mit transparenten Value-/Kosten-Badges.
 */

export type HubTab = "local" | "cloud";

export interface HubModel {
  name: string;
  size: number;
}

/** Laufender Ollama-Download mit Live-Fortschritt. */
export interface HubPull {
  model: string;
  status: string;
  percent: number;
  completed?: number;
  total?: number;
}

export interface HubState {
  tab: HubTab;
  index: number;
  installed: HubModel[];
  installedStatus: "loading" | "ready" | "offline";
  pull: HubPull | null;
  status: string | null;
  active: { provider: ProviderName; model: string };
}

export function createHubState(tab: HubTab, active: { provider: ProviderName; model: string }): HubState {
  return { tab, index: 0, installed: [], installedStatus: "loading", pull: null, status: null, active };
}

// ── Kataloge ───────────────────────────────────────────────────────────

export interface CuratedOllamaModel {
  name: string;
  label: string;
  note: string;
}

/** Kuratierte Top-Coding-Modelle für den 1-Klick-Download. */
export const CURATED_OLLAMA_MODELS: readonly CuratedOllamaModel[] = [
  { name: "qwen3.5:9b", label: "Qwen 3.5 · 9B", note: "stark im Code" },
  { name: "qwen2.5-coder:7b", label: "Qwen2.5 Coder · 7B", note: "schnell & tool-stark" },
  { name: "qwen2.5-coder:14b", label: "Qwen2.5 Coder · 14B", note: "mehr Qualität (RAM)" },
  { name: "deepseek-r1:8b", label: "DeepSeek R1 · 8B", note: "denkt vorher nach" },
  { name: "llama3.2", label: "Llama 3.2", note: "leicht & vielseitig" },
];

export interface CloudOffer {
  provider: ProviderName;
  model: string;
  label: string;
  badge: string;
  detail: string;
}

/** Kuratierte Cloud-Modelle – Free-Tier zuerst, Preise in $/1M Tokens (in/out). */
export const CLOUD_OFFERS: readonly CloudOffer[] = [
  { provider: "opencode", model: "big-pickle", label: "Big Pickle", badge: "FREE · über OpenCode", detail: "regulär ~5–15 $/Mio. Tokens" },
  { provider: "opencode", model: "subq-savant-1.4-free", label: "SubQ Savant 1.4", badge: "FREE · über OpenCode", detail: "regulär ~5–15 $/Mio. Tokens" },
  { provider: "opencode", model: "deepseek-v4.1-flash-free", label: "DeepSeek V4.1 Flash", badge: "FREE · über OpenCode", detail: "regulär ~5–15 $/Mio. Tokens" },
  { provider: "openai", model: "gpt-4o-mini", label: "GPT-4o mini", badge: "$0.15 / $0.60", detail: "pro 1M Tokens (in/out)" },
  { provider: "openai", model: "gpt-4.1", label: "GPT-4.1", badge: "$2.00 / $8.00", detail: "pro 1M Tokens (in/out)" },
  { provider: "anthropic", model: "claude-sonnet-4-5", label: "Claude Sonnet 4.5", badge: "$3.00 / $15.00", detail: "pro 1M Tokens (in/out)" },
  { provider: "google", model: "gemini-2.5-flash", label: "Gemini 2.5 Flash", badge: "$0.30 / $2.50", detail: "pro 1M Tokens (in/out)" },
  { provider: "google", model: "gemini-2.5-pro", label: "Gemini 2.5 Pro", badge: "$1.25 / $10.00", detail: "pro 1M Tokens (in/out)" },
  { provider: "openrouter", model: "openai/gpt-4o-mini", label: "GPT-4o mini via OpenRouter", badge: "$0.15 / $0.60", detail: "pro 1M Tokens (in/out)" },
];

const SECTIONS: Array<{ provider: ProviderName; title: string }> = [
  { provider: "opencode", title: "OPENCODE FREE / ZEN" },
  { provider: "openai", title: "OPENAI" },
  { provider: "anthropic", title: "ANTHROPIC" },
  { provider: "google", title: "GOOGLE GEMINI" },
  { provider: "openrouter", title: "OPENROUTER" },
];

// ── Formatierung ──────────────────────────────────────────────────────

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(unit >= 3 ? 1 : 0)} ${units[unit]}`;
}

/** Fortschrittsbalken ▰▱ für Downloads. */
export function progressBar(percent: number, cells = 18): string {
  const clamped = Math.max(0, Math.min(100, percent));
  const filled = Math.round((clamped / 100) * cells);
  return `${"▰".repeat(filled)}${"▱".repeat(Math.max(0, cells - filled))}`;
}

// ── Zeilen-Modell ────────────────────────────────────────────────────

export interface HubEntry {
  kind: "installed" | "download" | "cloud";
  provider: ProviderName;
  model: string;
  label: string;
  meta?: string;
  badge?: string;
  detail?: string;
  keyed?: boolean;
  active?: boolean;
}

export interface HubRow {
  header?: string;
  right?: string;
  note?: string;
  entry?: HubEntry;
  progress?: HubPull;
}

/** Alle Zeilen des Hubs in Anzeige-Reihenfolge (Header, Einträge, Fortschritt). */
export function hubRows(state: HubState, config: CkConfig): HubRow[] {
  const rows: HubRow[] = [];

  if (state.tab === "local") {
    const right =
      state.installedStatus === "loading"
        ? "lädt …"
        : state.installedStatus === "offline"
          ? "Ollama offline – `ollama serve`"
          : `${state.installed.length} Modelle`;
    rows.push({ header: "INSTALLIERT", right });
    for (const model of state.installed.slice(0, 8)) {
      rows.push({
        entry: {
          kind: "installed",
          provider: "ollama",
          model: model.name,
          label: model.name,
          meta: formatBytes(model.size),
          active: state.active.provider === "ollama" && state.active.model === model.name,
        },
      });
    }
    if (state.installedStatus === "ready" && state.installed.length === 0) {
      rows.push({ note: "noch nichts installiert – unten ein Modell laden" });
    }

    rows.push({ header: "DOWNLOAD · KURATIERT", right: "1-Klick" });
    for (const model of CURATED_OLLAMA_MODELS) {
      const installed = state.installed.some(
        (entry) => entry.name === model.name || entry.name === `${model.name}:latest`,
      );
      rows.push({
        entry: {
          kind: "download",
          provider: "ollama",
          model: model.name,
          label: model.label,
          meta: model.name,
          badge: installed ? "INSTALLIERT" : "FREE · Lokal",
          detail: installed
            ? `${model.note} – schon da`
            : `0,00 € · spart ~15 €/Mio. vs. Frontier · ${model.note}`,
        },
      });
    }
    if (state.pull) rows.push({ progress: state.pull });
    return rows;
  }

  for (const section of SECTIONS) {
    const keyed = apiKeyFor(config, section.provider) !== undefined;
    rows.push({ header: section.title, right: keyed ? "✓ Key" : "– Key fehlt" });
    for (const offer of CLOUD_OFFERS.filter((entry) => entry.provider === section.provider)) {
      rows.push({
        entry: {
          kind: "cloud",
          provider: offer.provider,
          model: offer.model,
          label: offer.label,
          meta: offer.model,
          badge: offer.badge,
          detail: offer.detail,
          keyed,
          active: state.active.provider === offer.provider && state.active.model === offer.model,
        },
      });
    }
  }
  return rows;
}

/** Nur die auswählbaren Einträge – die Reihenfolge bestimmt die Navigation. */
export function hubEntries(state: HubState, config: CkConfig): HubEntry[] {
  return hubRows(state, config)
    .map((row) => row.entry)
    .filter((entry): entry is HubEntry => entry !== undefined);
}

// ── Rendering ────────────────────────────────────────────────────────

const hairline = chalk.hex("#3B342B");
const selectionBg = chalk.bgHex("#221F1A");

function badgeStyle(badge: string): string {
  if (badge.startsWith("FREE")) return chalk.green(badge);
  if (badge === "INSTALLIERT") return chalk.gray(badge);
  return brand.sand(badge);
}

function statusStyle(status: string): string {
  if (/fehl|offline|abgebrochen/i.test(status)) return chalk.red(status);
  if (/aktiv|installiert|bereit/i.test(status)) return chalk.green(status);
  return brand.sand(status);
}

function headerLine(label: string, right: string | undefined, inner: number): string {
  const left = ` ${bold(brand.amber(label))}`;
  const rightText = right ? (right.startsWith("✓") ? chalk.green(right) : chalk.gray(right)) : "";
  const gap = Math.max(1, inner - visibleWidth(left) - visibleWidth(rightText) - 1);
  return padAnsi(`${left}${" ".repeat(gap)}${rightText} `, inner);
}

function entryLines(entry: HubEntry, selected: boolean, inner: number): string[] {
  const marker = entry.active ? brand.amber("◆") : selected ? brand.amber("▸") : " ";
  const label = selected || entry.active ? bold(brand.white(entry.label)) : brand.white(entry.label);
  const meta = entry.meta ? chalk.gray(entry.meta) : "";
  const gap = Math.max(1, inner - 4 - visibleWidth(entry.label) - visibleWidth(entry.meta ?? ""));
  const line = ` ${marker} ${label}${" ".repeat(gap)}${meta}`;
  const lines = [selected ? selectionBg(padAnsi(line, inner)) : padAnsi(line, inner)];

  if (entry.badge || entry.detail) {
    const badge = entry.badge ? badgeStyle(entry.badge) : "";
    const detail = entry.detail ? chalk.gray(entry.detail) : "";
    const second = `    ${badge}${badge && detail ? chalk.gray("  ") : ""}${detail}`;
    lines.push(selected ? selectionBg(padAnsi(second, inner)) : padAnsi(second, inner));
  }
  return lines;
}

function progressLines(pull: HubPull, inner: number): string[] {
  const bar = progressBar(pull.percent, Math.min(24, Math.max(10, inner - 32)));
  const size =
    pull.total !== undefined && pull.completed !== undefined
      ? `${formatBytes(pull.completed)} / ${formatBytes(pull.total)}`
      : "";
  const percent = `${String(Math.round(pull.percent)).padStart(3)}%`;
  const first = `   ${brand.amber(bar)} ${bold(brand.white(percent))}${size ? chalk.gray(` · ${size}`) : ""}`;
  const second = `   ${chalk.gray(truncateAnsi(pull.status, Math.max(8, inner - 6)))}`;
  return [padAnsi(first, inner), padAnsi(second, inner)];
}

/** Das schwebende Model-Hub-Fenster fürs Overlay. */
export function renderModelHub(state: HubState, width: number, config: CkConfig): string[] {
  const boxWidth = Math.min(86, Math.max(56, width - 8));
  const inner = boxWidth - 2;
  const rows: string[] = [];

  const tab = (label: string, sub: string, active: boolean): string =>
    `${active ? brand.amber("●") : chalk.gray("○")} ${active ? bold(brand.white(label)) : brand.white(label)}${chalk.gray(` · ${sub}`)}`;
  rows.push(` ${tab("LOKAL", "Ollama", state.tab === "local")}   ${tab("CLOUD", "Free & Keys", state.tab === "cloud")}`);
  rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));

  const entries = hubEntries(state, config);
  const selectedIndex = Math.min(state.index, Math.max(0, entries.length - 1));
  let selectable = 0;
  for (const row of hubRows(state, config)) {
    if (row.header !== undefined) {
      rows.push(headerLine(row.header, row.right, inner));
      continue;
    }
    if (row.note !== undefined) {
      rows.push(padAnsi(` ${chalk.gray(row.note)}`, inner));
      continue;
    }
    if (row.progress) {
      rows.push(...progressLines(row.progress, inner));
      continue;
    }
    if (!row.entry) continue;
    rows.push(...entryLines(row.entry, selectable === selectedIndex, inner));
    selectable++;
  }

  if (state.status) {
    rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
    rows.push(padAnsi(` ${statusStyle(state.status)}`, inner));
  }
  rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
  rows.push(
    padAnsi(
      ` ${chalk.gray("↑↓ wählen · Tab wechselt · Enter lädt/aktiviert · R neu · Esc schließt")}`,
      inner,
    ),
  );
  return renderBox(" MODEL-HUB ", rows, boxWidth);
}
