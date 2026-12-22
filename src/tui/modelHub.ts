import chalk from "chalk";
import { apiKeyFor, isChatCapableModel, OPENCODE_BASE_URL, type CkConfig, type ProviderName } from "../agent/config.js";
import { providerPreset, type CloudModel } from "../agent/providerPresets.js";
import { bold, brand } from "../lib/ui.js";
import { padAnsi, truncateAnsi, visibleWidth } from "./ansi.js";
import { renderBox } from "./box.js";
import type { OpenCodeModel } from "./opencodeImport.js";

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
  /** Geglättete Downloadrate in Bytes/Sekunde. */
  speed?: number;
  /** Geschätzte Restzeit in Sekunden (null, solange unklar). */
  etaSeconds?: number | null;
}

/** OpenCode-Import-Zustand: Modelle aus der CLI, Token nur als Boolean. */
export interface HubOpenCode {
  status: "loading" | "ready" | "offline";
  models: OpenCodeModel[];
  /** Ob ein Token aus der OpenCode-Config übernommen werden kann – nie der Token selbst. */
  tokenAvailable: boolean;
  baseURL: string;
}

/** Live-Katalog eines Cloud-Presets (Groq, OpenRouter, Google AI Studio). */
export interface HubCloud {
  status: "loading" | "ready" | "offline" | "nokey";
  models: CloudModel[];
}

export interface HubState {
  tab: HubTab;
  index: number;
  installed: HubModel[];
  installedStatus: "loading" | "ready" | "offline";
  pull: HubPull | null;
  status: string | null;
  active: { provider: ProviderName; model: string };
  opencode: HubOpenCode;
  /** Dynamische Free-Tier-Kataloge der Preset-Provider. */
  cloud: Partial<Record<ProviderName, HubCloud>>;
  /** Erkannte Harness-CLIs (opencode, claude, codex, muse) für die Anzeige. */
  harnesses?: Array<{ name: string; installed: boolean; description: string }>;
  /** Smart-Dual: Auswahl geht in den Planer-/Coder-Slot statt in das aktive Modell. */
  assign?: "planner" | "coder";
  /** Terminalhöhe für das Scroll-Fenster (fehlt in Tests → alles rendern). */
  viewport?: number;
}

export function createHubState(tab: HubTab, active: { provider: ProviderName; model: string }): HubState {
  return {
    tab,
    index: 0,
    installed: [],
    installedStatus: "loading",
    pull: null,
    status: null,
    active,
    opencode: { status: "loading", models: [], tokenAvailable: false, baseURL: OPENCODE_BASE_URL },
    cloud: {},
  };
}

// ── Kataloge ───────────────────────────────────────────────────────────

export interface CuratedOllamaModel {
  name: string;
  label: string;
  note: string;
}

/** Kuratierte Top-Coding-Modelle für den 1-Klick-Download. */
export const CURATED_OLLAMA_MODELS: readonly CuratedOllamaModel[] = [
  { name: "qwen2.5-coder:14b", label: "Qwen2.5 Coder · 14B", note: "stark für großes Coding (ab 16 GB RAM/VRAM)" },
  { name: "qwen3:8b", label: "Qwen 3 · 8B", note: "guter Allrounder für die meisten Rechner" },
  { name: "qwen2.5-coder:7b", label: "Qwen2.5 Coder · 7B", note: "schnell, auch auf kleineren Rechnern" },
  { name: "deepseek-r1:8b", label: "DeepSeek R1 · 8B", note: "denkt vorher nach – gut für knifflige Bugs" },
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
  { provider: "groq", model: "openai/gpt-oss-120b", label: "GPT-OSS 120B", badge: "FREE · Groq", detail: "Free Tier · Standardmodell" },
  { provider: "groq", model: "qwen/qwen3-32b", label: "Qwen 3 32B", badge: "FREE · Groq", detail: "Free Tier · Ausweichmodell aus /models" },
  { provider: "groq", model: "llama-3.1-8b-instant", label: "Llama 3.1 8B Instant", badge: "FREE · Groq", detail: "Free Tier · schnellstes TPM-Limit" },
  { provider: "openrouter", model: "openrouter/free", label: "OpenRouter Free", badge: "FREE", detail: "routet auf kostenlose Modelle" },
  { provider: "google", model: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash Lite", badge: "FREE · AI Studio", detail: "Bild · Audio · Video nativ" },
  { provider: "openai", model: "gpt-4o-mini", label: "GPT-4o mini", badge: "$0.15 / $0.60", detail: "pro 1M Tokens (in/out)" },
  { provider: "openai", model: "gpt-4.1", label: "GPT-4.1", badge: "$2.00 / $8.00", detail: "pro 1M Tokens (in/out)" },
  { provider: "anthropic", model: "claude-sonnet-4-5", label: "Claude Sonnet 4.5", badge: "$3.00 / $15.00", detail: "pro 1M Tokens (in/out)" },
  { provider: "google", model: "gemini-2.5-pro", label: "Gemini 2.5 Pro", badge: "$1.25 / $10.00", detail: "pro 1M Tokens (in/out)" },
  { provider: "openrouter", model: "openai/gpt-4o-mini", label: "GPT-4o mini via OpenRouter", badge: "$0.15 / $0.60", detail: "pro 1M Tokens (in/out)" },
];

// OpenCode steht als dynamischer 1-Klick-Import ganz oben – hier nur der Rest.
// Free-Tier-Presets zuerst, danach klassische Key-Provider.
const SECTIONS: Array<{ provider: ProviderName; title: string }> = [
  { provider: "groq", title: "GROQ · FREE TIER" },
  { provider: "openrouter", title: "OPENROUTER · FREE" },
  { provider: "google", title: "GOOGLE AI STUDIO · GEMINI FREE" },
  { provider: "openai", title: "OPENAI" },
  { provider: "anthropic", title: "ANTHROPIC" },
];

/** Kurzbeschreibung eines Free-Tier-Modells für die zweite Zeile im Hub. */
function presetDetail(provider: ProviderName): string {
  if (provider === "google") return "Bild · Audio · Video nativ";
  if (provider === "groq") return "Free Tier · OpenAI-kompatibel";
  if (provider === "openrouter") return "kostenlos über OpenRouter";
  return "Free Tier";
}

function presetBadge(provider: ProviderName): string {
  if (provider === "google") return "FREE · AI Studio";
  if (provider === "groq") return "FREE · Groq";
  return "FREE";
}

export interface HubCloudRow {
  model: string;
  label: string;
  badge?: string;
  detail?: string;
}

/**
 * Anzeige-Modelle einer Cloud-Sektion: Live-Katalog zuerst, dann gespeicherte
 * Modelle aus /connect, dann kuratierte Presets und zuletzt bezahlte Angebote.
 * Google zeigt die Free-Modelle immer – auch offline.
 */
export function cloudRowsFor(provider: ProviderName, config: CkConfig, cloud?: HubCloud): HubCloudRow[] {
  const rows: HubCloudRow[] = [];
  const seen = new Set<string>();
  const add = (row: HubCloudRow): void => {
    if (!row.model || seen.has(row.model)) return;
    seen.add(row.model);
    rows.push(row);
  };

  for (const entry of cloud?.models ?? []) {
    add({ model: entry.model, label: entry.label, badge: presetBadge(provider), detail: presetDetail(provider) });
  }
  for (const model of config.providers[provider]?.models ?? []) {
    // Alte gespeicherte Listen können Whisper/Guard/TTS noch enthalten.
    if (!isChatCapableModel(model)) continue;
    add({ model, label: model, badge: presetBadge(provider), detail: presetDetail(provider) });
  }
  const preset = providerPreset(provider);
  if (preset && (rows.length === 0 || provider === "google")) {
    for (const model of preset.freeModels) {
      add({ model, label: model, badge: presetBadge(provider), detail: presetDetail(provider) });
    }
  }
  for (const offer of CLOUD_OFFERS.filter((entry) => entry.provider === provider)) {
    add({ model: offer.model, label: offer.label, badge: offer.badge, detail: offer.detail });
  }
  return rows;
}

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

/** Rate kompakt: "10 MB/s" – leer, solange keine belastbare Rate vorliegt. */
function formatSpeed(bytesPerSecond: number | undefined): string {
  if (!bytesPerSecond || bytesPerSecond <= 0 || !Number.isFinite(bytesPerSecond)) return "";
  return `${formatBytes(bytesPerSecond)}/s`;
}

/** Restzeit in Alltagssprache: "noch 12 Sek", "noch 5 Min.", "noch 1 Std 4 Min.". */
function formatEta(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return "";
  if (seconds < 60) return `noch ${Math.max(1, Math.round(seconds))} Sek`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `noch ${minutes} Min.`;
  const hours = Math.floor(minutes / 60);
  return `noch ${hours} Std ${minutes % 60} Min.`;
}

// ── Zeilen-Modell ────────────────────────────────────────────────────

export interface HubEntry {
  kind: "installed" | "download" | "cloud" | "opencode";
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

  // Ganz oben: erkannte OpenCode-Modelle – Enter importiert Endpoint & Token
  // direkt aus der OpenCode-Config und aktiviert das Modell ohne Key-Abfrage.
  const opencode = state.opencode;
  const opencodeRight =
    opencode.status === "loading"
      ? "lädt …"
      : opencode.status === "offline"
        ? "– CLI fehlt"
        : opencode.tokenAvailable
          ? "✓ Key · 1-Klick"
          : "FREE · 1-Klick ohne Key";
  rows.push({ header: "OPENCODE · 1-KLICK VERBINDEN", right: opencodeRight });
  const detected: OpenCodeModel[] =
    opencode.models.length > 0
      ? opencode.models
      : CLOUD_OFFERS.filter((offer) => offer.provider === "opencode").map((offer) => ({
          model: offer.model,
          label: offer.label,
          free: true,
        }));
  for (const model of detected) {
    rows.push({
      entry: {
        kind: "opencode",
        provider: "opencode",
        model: model.model,
        label: model.label,
        meta: model.model,
        // Nur ein dezentes FREE-Tag – kein Preis-Spam unter jedem Modell.
        badge: model.free ? "FREE" : undefined,
        keyed: true,
        active: state.active.provider === "opencode" && state.active.model === model.model,
      },
    });
  }
  if (opencode.status === "offline" && opencode.models.length === 0) {
    rows.push({ note: "opencode CLI nicht gefunden – Free-Favoriten als Fallback" });
  }

  for (const section of SECTIONS) {
    const keyed = apiKeyFor(config, section.provider) !== undefined;
    const cloud = state.cloud[section.provider];
    const preset = providerPreset(section.provider);
    const right = !keyed
      ? "– Key fehlt"
      : cloud?.status === "loading"
        ? "lädt …"
        : cloud?.status === "offline"
          ? "Katalog offline"
          : preset
            ? "✓ Free-Tier"
            : "✓ Key";
    rows.push({ header: section.title, right });
    for (const entry of cloudRowsFor(section.provider, config, cloud)) {
      rows.push({
        entry: {
          kind: "cloud",
          provider: section.provider,
          model: entry.model,
          label: entry.label,
          meta: entry.model,
          badge: entry.badge,
          detail: entry.detail,
          keyed,
          active: state.active.provider === section.provider && state.active.model === entry.model,
        },
      });
    }
  }

  // Abo-CLIs als eigener Block – Engine-Wahl läuft über /harnesses.
  if (state.harnesses && state.harnesses.length > 0) {
    const installed = state.harnesses.filter((harness) => harness.installed).length;
    rows.push({ header: "HARNESS · ABO-CLIS", right: installed > 0 ? `${installed} erkannt` : "keine installiert" });
    for (const harness of state.harnesses) {
      rows.push({
        note: ` ${harness.installed ? chalk.green("●") : chalk.red("●")} ${harness.name}  ${
          harness.installed ? chalk.gray(harness.description) : chalk.gray("nicht installiert")
        }  ${chalk.gray("· /harnesses")}`,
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

const hairline = (text: string): string => brand.hairline(text);
const selectionBg = (text: string): string => brand.selection(text);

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
  // OpenCode-Modelle tragen nur ein ruhiges FREE-Tag neben dem Namen – die
  // Modell-ID steht rechts, keine wiederholte Preis-Marketing-Zeile.
  const tag = entry.kind === "opencode" && entry.badge ? `  ${brand.label(entry.badge)}` : "";
  const gap = Math.max(
    1,
    inner - 4 - visibleWidth(entry.label) - visibleWidth(tag) - visibleWidth(entry.meta ?? ""),
  );
  const line = ` ${marker} ${label}${tag}${" ".repeat(gap)}${meta}`;
  const lines = [selected ? selectionBg(padAnsi(line, inner)) : padAnsi(line, inner)];

  if (entry.kind !== "opencode" && (entry.badge || entry.detail)) {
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
  const rate = [formatSpeed(pull.speed), formatEta(pull.etaSeconds)].filter(Boolean).join(" · ");
  const second = `   ${chalk.gray(truncateAnsi(rate ? `${pull.status} · ${rate}` : pull.status, Math.max(8, inner - 6)))}`;
  return [padAnsi(first, inner), padAnsi(second, inner)];
}

/** Das schwebende Model-Hub-Fenster fürs Overlay. */
export function renderModelHub(state: HubState, width: number, config: CkConfig): string[] {
  const boxWidth = Math.min(86, Math.max(56, width - 8));
  const inner = boxWidth - 2;

  const tab = (label: string, sub: string, active: boolean): string =>
    `${active ? brand.amber("●") : chalk.gray("○")} ${active ? bold(brand.white(label)) : brand.white(label)}${chalk.gray(` · ${sub}`)}`;
  const top: string[] = [
    ` ${tab("LOKAL", "Ollama", state.tab === "local")}   ${tab("CLOUD", "Free & Keys", state.tab === "cloud")}`,
    hairline(` ${"─".repeat(Math.max(0, inner - 2))}`),
  ];
  if (state.assign) {
    const slot = state.assign === "planner" ? "Planer (Plan Mode)" : "Coder (Build Mode)";
    top.push(
      `${brand.amber(" Smart-Dual ")}${chalk.gray(`· Modell für ${slot} wählen – Enter übernimmt · Entf setzt zurück`)}`,
    );
  }

  const entries = hubEntries(state, config);
  const selectedIndex = Math.min(state.index, Math.max(0, entries.length - 1));
  const content: string[] = [];
  let selectedStart = -1;
  let selectable = 0;
  for (const row of hubRows(state, config)) {
    if (row.header !== undefined) {
      content.push(headerLine(row.header, row.right, inner));
      continue;
    }
    if (row.note !== undefined) {
      content.push(padAnsi(` ${chalk.gray(row.note)}`, inner));
      continue;
    }
    if (row.progress) {
      content.push(...progressLines(row.progress, inner));
      continue;
    }
    if (!row.entry) continue;
    const selected = selectable === selectedIndex;
    if (selected) selectedStart = content.length;
    content.push(...entryLines(row.entry, selected, inner));
    selectable++;
  }

  const bottom: string[] = [];
  if (state.status) {
    bottom.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
    bottom.push(padAnsi(` ${statusStyle(state.status)}`, inner));
  }
  bottom.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
  bottom.push(
    padAnsi(
      state.assign
        ? ` ${chalk.gray("↑↓ wählen · Tab wechselt · Enter übernimmt · Entf setzt zurück · Esc schließt")}`
        : ` ${chalk.gray("↑↓ wählen · Tab wechselt · Enter lädt/aktiviert · R neu · M Media · Esc schließt")}`,
      inner,
    ),
  );

  // Scroll-Fenster: bei bekannter Terminalhöhe nur den Ausschnitt um die
  // Auswahl zeigen – so bleibt der Hub auch mit vielen Modellen bedienbar.
  let visible = content;
  const viewport = state.viewport;
  if (viewport !== undefined && viewport > 12) {
    const budget = Math.max(6, viewport - 2 - top.length - bottom.length);
    if (content.length > budget) {
      const center = selectedStart >= 0 ? selectedStart : 0;
      const probe = Math.max(0, Math.min(center - Math.floor(budget / 2), content.length - budget));
      const room = Math.max(4, budget - (probe > 0 ? 1 : 0) - (probe + budget < content.length ? 1 : 0));
      const start = Math.max(0, Math.min(center - Math.floor(room / 2), content.length - room));
      visible = content.slice(start, start + room);
      if (start > 0) visible.unshift(padAnsi(chalk.gray(`  ↑ ${start} weitere`), inner));
      const end = start + room;
      if (end < content.length) visible.push(padAnsi(chalk.gray(`  ↓ ${content.length - end} weitere`), inner));
    }
  }

  return renderBox(" MODEL-HUB ", [...top, ...visible, ...bottom], boxWidth);
}
