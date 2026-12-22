import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import type { SharedV4ProviderOptions } from "@ai-sdk/provider";
import type { LanguageModel } from "ai";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { openKotVersionNumber } from "../lib/banner.js";
import { invalidateFileCache, readTextCached } from "../lib/fileCache.js";
import { getUiOutput, hint } from "../lib/ui.js";
import type { ThemeName } from "../ui/themes.js";
import { createOllamaChatModel } from "./ollamaProvider.js";
import { cachedOllamaUrl, isLocalOllamaUrl, normalizeOllamaHost } from "./ollamaEndpoint.js";
import {
  isRateLimitError,
  isRetryableGroqError,
  withModelFallback,
  withOpenCodeFallback,
} from "./opencodeRouter.js";

export const PROVIDERS = [
  "ollama",
  "opencode",
  "openai",
  "anthropic",
  "google",
  "groq",
  "openrouter",
  "custom",
] as const;
export type ProviderName = (typeof PROVIDERS)[number];

export interface ProviderSettings {
  apiKey?: string;
  baseURL?: string;
  /** Zuletzt geladene Modell-IDs des Providers (Free-Tier-Katalog aus /connect). */
  models?: string[];
}

/**
 * Eigenes Modell für einen Arbeitsmodus (Smart-Dual-Modus): Planer für den
 * Plan Mode, Coder für den Build Mode. Ohne Eintrag gilt das aktive Modell.
 */
export interface ModeModelSettings {
  /** Anbieter des Modus-Modells (Default: aktiver Provider). */
  provider?: ProviderName;
  /** Modell-ID des Modus-Modells. */
  model?: string;
}

/** Optionale Media-Backends – z. B. lokal mit Ollama coden, aber Gemini für /image nutzen. */
export interface MediaSettings {
  imageProvider?: ProviderName;
  imageModel?: string;
  ttsProvider?: ProviderName;
  ttsModel?: string;
  ttsVoice?: string;
  videoProvider?: ProviderName;
  videoModel?: string;
  /** Zielordner für generierte Medien (Default: ./generated bzw. ~/.openkot/media). */
  outputDir?: string;
}

export interface CkConfig {
  /** Aktiver Provider. */
  provider: ProviderName;
  /** Aktives Modell. */
  model: string;
  /** Einstellungen pro Provider (Keys, Ollama-URL …). */
  providers: Partial<Record<ProviderName, ProviderSettings>>;
  /** Optionale Media-Backends für Bild/Audio/Video. */
  media?: MediaSettings;
  /** Thinking-Modus für Reasoning-Modelle (qwen3.5 …): true = tief, false/undefined = schnell. */
  think?: boolean;
  /** Denktiefe: low (schnell), medium (Standard), high (gründlich), max (Maximum). */
  effort?: EffortLevel;
  /** Kontextfenster für Ollama im Haupt-Chat (Default 32768; Sub-Agents immer 8192). */
  ollamaNumCtx?: number;
  /**
   * Zugriffsstufe (dauerhaft gespeichert):
   * ask = immer nachfragen · auto = Projektdateien direkt (Default) ·
   * full = uneingeschränkter Zugriff inkl. Shell.
   */
  permissionMode?: PermissionMode;
  /** Umgangston: "pro" (Default), "balanced" oder "wurst" (Hardcore-Wurst-Koter). */
  tone?: ToneMode;
  /** Farb-Theme der TUI (Default "amber"). */
  theme?: ThemeName;
  /** Verlauf automatisch komprimieren, wenn das Kontextfenster voll läuft (Default true). */
  autoCompress?: boolean;
  /** Schwelle (0–1) ab der komprimiert wird (Default 0.8). */
  compressThreshold?: number;
  /** Memory-Isolation: hybrid (Default), project-only oder global-only. */
  memoryScope?: MemoryScopeMode;
  /** Smart-Dual: eigenes Planer-Modell für den Plan Mode. */
  planner?: ModeModelSettings;
  /** Smart-Dual: eigenes Coder-Modell für den Build Mode. */
  coder?: ModeModelSettings;
  /** Beim Start nach neuen Versionen schauen (Default an; OPENKOT_NO_UPDATE_CHECK=1 schaltet hart aus). */
  updateCheck?: boolean;
}

export const TONE_MODES = ["pro", "balanced", "wurst"] as const;
export type ToneMode = (typeof TONE_MODES)[number];

export const MEMORY_SCOPE_MODES = ["hybrid", "project-only", "global-only"] as const;
export type MemoryScopeMode = (typeof MEMORY_SCOPE_MODES)[number];

export const PERMISSION_MODES = ["ask", "auto", "full"] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

/** Aktive Zugriffsstufe – Default "auto" (Projektdateien direkt, Shell fragt). */
export function permissionMode(config: CkConfig): PermissionMode {
  const mode = config.permissionMode;
  return mode === "ask" || mode === "full" ? mode : "auto";
}

/** Tonfall aus der Config – Default ist bewusst der seriöse Modus. */
export function toneMode(config: CkConfig): ToneMode {
  const tone = config.tone;
  return tone === "wurst" || tone === "balanced" ? tone : "pro";
}

/** Auto-Komprimierung des Verlaufs? Default an. */
export function autoCompressEnabled(config: CkConfig): boolean {
  return config.autoCompress !== false;
}

/**
 * Kompressions-Schwelle als Anteil des Kontextfensters (geklemmt auf 0.5–0.95).
 * Default 0.5: die Kontext-Diät greift früh und rollierend, nicht erst kurz
 * vor dem Overflow.
 */
export function compressThreshold(config: CkConfig): number {
  const value = config.compressThreshold;
  return typeof value === "number" && value >= 0.5 && value <= 0.95 ? value : 0.5;
}

/** Aktiver Memory-Modus (Default hybrid: global + Projekt). */
export function memoryScopeMode(config: CkConfig): MemoryScopeMode {
  const mode = config.memoryScope;
  return mode === "project-only" || mode === "global-only" ? mode : "hybrid";
}

/** Menschlicher Name des Gedächtnis-Speicherorts (ohne Technik-Jargon). */
export function memoryScopeText(config: CkConfig): string {
  const mode = memoryScopeMode(config);
  return mode === "project-only"
    ? "Nur dieses Projekt"
    : mode === "global-only"
      ? "Nur Allgemein"
      : "Allgemein + Projekt";
}

/** Vollständiges Label, z. B. für Einstellungen: "Gedächtnis: Allgemein + Projekt". */
export function memoryScopeLabel(config: CkConfig): string {
  return `Gedächtnis: ${memoryScopeText(config)}`;
}

/** Theme-Name aus der Config (Validierung passiert in applyTheme). */
export function themeName(config: CkConfig): string | undefined {
  return config.theme;
}

/** Thinking aktiv? Default ist bewusst AUS (schnelle Tool-Calls). */
export function thinkEnabled(config: CkConfig): boolean {
  return config.think === true;
}

/** Denktiefe-Stufen von schnell bis Maximum. */
export const EFFORT_LEVELS = ["low", "medium", "high", "max"] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

export interface EffortInfo {
  /** Deutscher Name für die UI. */
  label: string;
  /** Kurzform für Sidebar/Statuszeile. */
  short: string;
  /** Ein Satz Alltagssprache. */
  description: string;
}

/** Eine Quelle für Beschriftung und Erklärung – TUI, Hilfe und Tests nutzen sie gemeinsam. */
export const EFFORT_INFO: Record<EffortLevel, EffortInfo> = {
  low: {
    label: "Schnell",
    short: "schnell",
    description: "kurze Antworten, minimale Denktiefe, schnellste Reaktion",
  },
  medium: {
    label: "Ausgewogen",
    short: "ausgewogen",
    description: "Standard für normale Aufgaben",
  },
  high: {
    label: "Gründlich",
    short: "gründlich",
    description: "tieferes Nachdenken für komplexe Architektur & Debugging",
  },
  max: {
    label: "Maximum",
    short: "maximum",
    description: "maximale Denktiefe & ausführliche Analyse für große Aufgaben",
  },
};

export function isEffortLevel(value: unknown): value is EffortLevel {
  return typeof value === "string" && (EFFORT_LEVELS as readonly string[]).includes(value);
}

/** Denktiefe aus der Config – Standard ist "medium" (ausgewogen). */
export function effortLevel(config: CkConfig): EffortLevel {
  return isEffortLevel(config.effort) ? config.effort : "medium";
}

/** "/effort gründlich", "/effort 3" oder "max" → Stufe (null = unbekannt). */
export function parseEffortLevel(value: string): EffortLevel | null {
  const text = value.trim().toLowerCase();
  if (!text) return null;
  if (isEffortLevel(text)) return text;
  const index = Number.parseInt(text, 10);
  if (Number.isInteger(index) && index >= 1 && index <= EFFORT_LEVELS.length) {
    return EFFORT_LEVELS[index - 1];
  }
  if (["schnell", "fast", "kurz", "niedrig"].includes(text)) return "low";
  if (["ausgewogen", "normal", "standard", "mittel"].includes(text)) return "medium";
  if (["gründlich", "gruendlich", "hoch", "tief", "genau"].includes(text)) return "high";
  if (["maximum", "maximal", "alles"].includes(text)) return "max";
  return null;
}

/** Deutsches Etikett mit technischem Kürzel, z. B. "Gründlich (high)". */
export function effortLabel(level: EffortLevel): string {
  return `${EFFORT_INFO[level].label} (${level})`;
}

/**
 * Hält Denktiefe und Thinking zusammen: "Gründlich"/"Maximum" aktivieren
 * Thinking bei Reasoning-Modellen (auch wenn es vorher aus war), "Schnell"
 * schaltet es ab, "Ausgewogen" lässt die gespeicherte Wahl unberührt.
 */
export function effortThink(level: EffortLevel, current: boolean, reasoningCapable: boolean): boolean {
  if (level === "low") return false;
  if (level === "high" || level === "max") return reasoningCapable ? true : current;
  return current;
}

/** Modelle, die Reasoning-Effort wirklich verstehen (OpenAI & kompatible). */
export function reasoningCapableModel(model: string): boolean {
  return /(^|[/:_-])(o[1-4]|gpt-5|gpt-oss|deepseek-r1|qwen3|qwq|reasoning)([/:_-]|$)/i.test(model.trim());
}

/** OpenAI-Effort ist dreistufig – "max" nutzt die höchste vorhandene Stufe. */
function openAiReasoningEffort(level: EffortLevel): "low" | "medium" | "high" {
  return level === "max" ? "high" : level;
}

/**
 * Provider-Optionen der Denktiefe für Cloud-Modelle (Vercel AI SDK):
 * OpenAI → reasoningEffort, Anthropic → thinking-Budget,
 * Google → thinkingConfig.thinkingBudget. Lokale Ollama-Modelle regeln das
 * über num_ctx/think im Provider selbst.
 */
export function effortProviderOptions(config: CkConfig): SharedV4ProviderOptions | undefined {
  const effort = effortLevel(config);
  const model = process.env.CK_MODEL ?? config.model;
  switch (config.provider) {
    case "openai":
      if (!reasoningCapableModel(model)) return undefined;
      return { openai: { reasoningEffort: openAiReasoningEffort(effort) } };
    case "anthropic":
      if (effort === "low") return { anthropic: { thinking: { type: "disabled" } } };
      if (effort === "high") return { anthropic: { thinking: { type: "enabled", budgetTokens: 8192 } } };
      if (effort === "max") return { anthropic: { thinking: { type: "enabled", budgetTokens: 16384 } } };
      return undefined;
    case "google": {
      const budgets: Record<EffortLevel, number> = { low: 0, medium: 4096, high: 12288, max: 24576 };
      return { google: { thinkingConfig: { thinkingBudget: budgets[effort] } } };
    }
    default:
      return undefined;
  }
}

/** Arbeitsmodus, für den ein Modell gewählt werden kann (Smart-Dual). */
export type ModeModelSlot = "planner" | "coder";

/** Gespeicherten Modus-Slot lesen – nur vollständige, gültige Einträge zählen. */
function modeModelSlot(
  config: CkConfig,
  mode: "build" | "plan",
): { provider: ProviderName; model: string } | null {
  const slot = mode === "plan" ? config.planner : config.coder;
  const model = slot?.model?.trim();
  if (!model) return null;
  const provider = slot?.provider && isProvider(slot.provider) ? slot.provider : config.provider;
  return { provider, model };
}

/**
 * Effektives Modell eines Arbeitsmodus: Smart-Dual-Slot, sonst das aktive
 * Modell. Der Provider-Slot erlaubt z. B. lokalen Coder plus Cloud-Planer.
 */
export function modeModelInfo(config: CkConfig, mode: "build" | "plan"): { provider: ProviderName; model: string } {
  return modeModelSlot(config, mode) ?? { provider: config.provider, model: config.model };
}

/** Ist der Smart-Dual-Modus aktiv (mindestens ein Modus-Modell gesetzt)? */
export function dualModeEnabled(config: CkConfig): boolean {
  return Boolean(modeModelSlot(config, "plan") ?? modeModelSlot(config, "build"));
}

/** Modell für einen Arbeitsmodus auflösen – inkl. Keys des Slot-Providers. */
export function resolveModelForMode(config: CkConfig, mode: "build" | "plan"): LanguageModel {
  const target = modeModelInfo(config, mode);
  if (target.provider === config.provider && target.model === (process.env.CK_MODEL ?? config.model)) {
    return resolveModel(config);
  }
  return resolveModel({ ...config, provider: target.provider, model: target.model });
}

export const DEFAULT_MODELS: Record<ProviderName, string> = {
  ollama: "qwen2.5-coder",
  opencode: "big-pickle",
  openai: "gpt-4o-mini",
  anthropic: "claude-sonnet-4-5",
  // AI Studio Free Tier: Flash kann Bild, Audio und Video nativ lesen.
  google: "gemini-2.5-flash",
  groq: "openai/gpt-oss-120b",
  openrouter: "openrouter/free",
  custom: "gpt-4o-mini",
};

/** OpenRouter ist OpenAI-kompatibel – nur mit anderer Base-URL. */
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

/** Groq ist OpenAI-kompatibel und bietet ein großzügiges Free Tier. */
export const GROQ_BASE_URL = "https://api.groq.com/openai/v1";

/** OpenCode Zen/Console: OpenAI-kompatibles Gateway (Free-Tier + bezahlte Modelle). */
export const OPENCODE_BASE_URL = "https://opencode.ai/zen/v1";
/** Offizieller Model-Katalog der OpenCode-Console. */
export const OPENCODE_CONSOLE_MODELS_URL = "https://opencode.ai/console/api/v1/models";
/** Zen-Gateway-Modelle (OpenAI-kompatibel). */
export const OPENCODE_ZEN_MODELS_URL = "https://opencode.ai/zen/v1/models";

/**
 * Kuratierte Free-Modelle als Fallback, wenn der Katalog nicht erreichbar ist –
 * Reihenfolge = Favoriten für Auto-Auswahl und Fallback-Router.
 */
export const OPENCODE_FREE_MODELS = [
  "deepseek-v4.1-flash-free",
  "subq-savant-1.4-free",
  "big-pickle",
  "mimo-v2.6-flash-free",
  "nemotron-3.5-super-vl-free",
  "glm-4.7-free",
] as const;

/** Eigene Session-ID je Tab/Prozess – geht als x-opencode-session raus. */
let openCodeSessionId = `ok-${process.pid}-${Date.now().toString(36)}`;

export function setOpenCodeSessionId(id: string): void {
  openCodeSessionId = id;
}

export function currentOpenCodeSessionId(): string {
  return openCodeSessionId;
}

/** Header, die opencode.ai bei jedem Request erwartet. */
export function openCodeRequestHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "User-Agent": `openkot/${openKotVersionNumber()}`,
    "x-opencode-session": openCodeSessionId,
    ...extra,
  };
}

/** Bestes verfügbares Free-Modell – Katalog zuerst, sonst die kuratierte Liste. */
export function bestOpenCodeFreeModel(available?: readonly string[]): string {
  const free = (available ?? []).filter((model) => isFreeOpenCodeModel(model));
  if (free.length > 0) return free[0];
  return OPENCODE_FREE_MODELS[0];
}

/**
 * Öffentlicher Bearer für OpenCode Free/Zen. `*-free`-Modelle (und big-pickle)
 * akzeptieren ihn ohne Account – ein echter Key ist dafür nicht nötig.
 */
export const OPENCODE_PUBLIC_API_KEY = "public";

const OPENCODE_FREE_WITHOUT_SUFFIX = new Set(["big-pickle"]);

/** Kostenlos über OpenCode Free/Zen? */
export function isFreeOpenCodeModel(model: string): boolean {
  const name = model.trim();
  return /-free$/i.test(name) || OPENCODE_FREE_WITHOUT_SUFFIX.has(name);
}

/**
 * Bearer für ein OpenCode-Modell: ein expliziter Key gewinnt, kostenlose
 * Modelle laufen ohne Key mit dem öffentlichen `public`-Token.
 * `undefined` heißt: für dieses Modell ist ein echter Zen-Key nötig.
 */
export function opencodeApiKeyFor(model: string, explicit?: string): string | undefined {
  const key = explicit?.trim();
  if (key && key !== OPENCODE_PUBLIC_API_KEY) return key;
  return isFreeOpenCodeModel(model) ? OPENCODE_PUBLIC_API_KEY : undefined;
}

export const DEFAULT_OLLAMA_URL = "http://localhost:11434";

/** Konfigurationsfehler, die wir dem Nutzer freundlich erklären wollen. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

/**
 * Globaler Basis-Ordner ist ~/.openkot/ (analog zu ~/.claude/ und ~/.codex/).
 * Ältere Installationen lagen unter ~/.config/openkot, ~/.config/openkumpel
 * oder ~/.config/codekumpel – deren Inhalte werden beim ersten Start
 * verlustfrei nach ~/.openkot/ übernommen (Move, sonst Copy).
 */
export function globalBaseDir(home = homedir()): string {
  return join(home, ".openkot");
}

/** Alle alten Config-Orte, in Migrations-Reihenfolge. */
function legacyConfigDirs(home = homedir()): string[] {
  return ["openkot", "openkumpel", "codekumpel"].map((name) => join(home, ".config", name));
}

/** Verschiebt jeden Eintrag eines alten Ordners nach target – ohne Overwrite. */
function migrateDirContents(legacy: string, target: string): void {
  if (!existsSync(legacy)) return;
  let entries: string[];
  try {
    entries = readdirSync(legacy);
  } catch {
    return;
  }
  for (const entry of entries) {
    const from = join(legacy, entry);
    const to = join(target, entry);
    if (existsSync(to)) continue;
    try {
      renameSync(from, to);
    } catch {
      // Cross-Device oder Rechte: dann kopieren, Altes bleibt als Backup liegen.
      try {
        cpSync(from, to, { recursive: true });
      } catch {
        // Nichts verloren – der Eintrag bleibt am alten Ort.
      }
    }
  }
}

/** Globaler Config-Ordner: ~/.openkot (migriert einmalig die alten Pfade). */
export function configDir(home = homedir()): string {
  const dir = globalBaseDir(home);
  if (!existsSync(dir)) {
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      return dir;
    }
    for (const legacy of legacyConfigDirs(home)) migrateDirContents(legacy, dir);
  }
  return dir;
}

/**
 * Stabiler Projekt-Slug aus dem absoluten Pfad: lesbarer Ortsname plus
 * 8-Zeichen-Hash, damit gleichnamige Projekte nicht kollidieren. Unter
 * Windows zählt der Pfad case-insensitiv.
 */
export function projectSlug(cwd = process.cwd()): string {
  const resolved = resolve(cwd).replace(/\\/g, "/");
  const normalized = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  const readable =
    basename(resolved)
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "projekt";
  const hash = createHash("sha1").update(normalized).digest("hex").slice(0, 8);
  return `${readable}-${hash}`;
}

/** Projekt-Isolierter Store: ~/.openkot/projects/<slug>/ (Sessions, Memory, Context). */
export function projectStoreDir(cwd = process.cwd(), home = homedir()): string {
  return join(globalBaseDir(home), "projects", projectSlug(cwd));
}

/**
 * Legt den Projekt-Store an (Sessions-Unterordner + Pfad-Metadaten) und
 * migriert alte globale Sessions, die zu diesem Projekt gehören.
 */
export function ensureProjectStore(cwd = process.cwd(), home = homedir()): string {
  const dir = projectStoreDir(cwd, home);
  try {
    mkdirSync(join(dir, "sessions"), { recursive: true });
    const meta = join(dir, "project.json");
    if (!existsSync(meta)) {
      writeFileSync(meta, `${JSON.stringify({ path: resolve(cwd), slug: projectSlug(cwd) }, null, 2)}\n`, "utf8");
    }
  } catch {
    // Rechte: der Store ist optional, alles andere läuft weiter.
    return dir;
  }
  migrateLegacySessions(cwd, home, dir);
  return dir;
}

/**
 * Alte Sessions lagen global in ~/.openkot/sessions. Jede Datei kennt ihren
 * cwd – passende wandern in den Projekt-Store, Sessions ohne cwd bleiben im
 * alten Ordner und werden dort weiter angeboten.
 */
function migrateLegacySessions(cwd: string, home: string, store: string): void {
  const legacy = join(globalBaseDir(home), "sessions");
  if (!existsSync(legacy)) return;
  const target = join(store, "sessions");
  const project = resolve(cwd).toLowerCase();
  let entries: string[];
  try {
    entries = readdirSync(legacy);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.endsWith(".json")) continue;
    const from = join(legacy, entry);
    try {
      const raw = JSON.parse(readFileSync(from, "utf8")) as { cwd?: string };
      // Sessions ohne cwd (Altbestand) gehören zum ersten geöffneten Projekt.
      if (raw.cwd && resolve(raw.cwd).toLowerCase() !== project) continue;
      const to = join(target, entry);
      if (existsSync(to)) continue;
      renameSync(from, to);
    } catch {
      // Kaputte Session: liegen lassen, nicht anfassen.
    }
  }
}

export function configPath(): string {
  return join(configDir(), "config.json");
}

/** Bereits gespeicherte Config (null = noch nie gespeichert) – z. B. für Zero-Setup. */
export function storedConfig(): CkConfig | null {
  return readStoredConfig();
}

function isProvider(value: string | undefined): value is ProviderName {
  return value !== undefined && (PROVIDERS as readonly string[]).includes(value);
}

/**
 * Zugriffsstufe aus der config.json – migriert die alten Einzel-Schalter:
 * autoApproveCommands=true → full, autoApprove=false → ask, sonst auto.
 */
function normalizePermissionMode(raw: {
  permissionMode?: unknown;
  autoApprove?: unknown;
  autoApproveCommands?: unknown;
}): PermissionMode | undefined {
  if (raw.permissionMode === "ask" || raw.permissionMode === "auto" || raw.permissionMode === "full") {
    return raw.permissionMode;
  }
  if (raw.autoApproveCommands === true) return "full";
  if (raw.autoApprove === false) return "ask";
  if (raw.autoApprove === true) return "auto";
  return undefined;
}

/** Roh-Wert aus der config.json → MemoryScopeMode (inkl. Alt-Werten). */
function normalizeMemoryScope(value: unknown): MemoryScopeMode | undefined {
  if (value === "hybrid" || value === "project-only" || value === "global-only") return value;
  if (value === "project") return "project-only";
  if (value === "global") return "global-only";
  return undefined;
}

/** Roh-Wert aus der config.json → Modus-Modell (provider optional, model nötig). */
function normalizeModeModel(value: unknown): ModeModelSettings | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as { provider?: unknown; model?: unknown };
  const model = typeof raw.model === "string" ? raw.model.trim() : "";
  if (!model) return undefined;
  return {
    provider: typeof raw.provider === "string" && isProvider(raw.provider) ? raw.provider : undefined,
    model,
  };
}

function readStoredConfig(): CkConfig | null {
  try {
    const raw = readTextCached(configPath());
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as Partial<CkConfig>;
    return {
      provider: isProvider(parsed.provider) ? parsed.provider : "ollama",
      model: typeof parsed.model === "string" ? parsed.model : "",
      providers: parsed.providers ?? {},
      media: parsed.media && typeof parsed.media === "object" ? parsed.media : undefined,
      think: parsed.think === true,
      effort: isEffortLevel((parsed as { effort?: unknown }).effort)
        ? ((parsed as { effort: EffortLevel }).effort)
        : undefined,
      ollamaNumCtx: typeof parsed.ollamaNumCtx === "number" && parsed.ollamaNumCtx > 0 ? parsed.ollamaNumCtx : undefined,
      permissionMode: normalizePermissionMode(parsed as { permissionMode?: unknown; autoApprove?: unknown; autoApproveCommands?: unknown }),
      tone:
        parsed.tone === "wurst" || parsed.tone === "balanced" || parsed.tone === "pro"
          ? parsed.tone
          : undefined,
      theme: typeof parsed.theme === "string" ? (parsed.theme as ThemeName) : undefined,
      autoCompress: typeof parsed.autoCompress === "boolean" ? parsed.autoCompress : undefined,
      compressThreshold:
        typeof parsed.compressThreshold === "number" ? parsed.compressThreshold : undefined,
      // Alte Werte ("global"/"project") bleiben als sinnvolle Modi erhalten.
      memoryScope: normalizeMemoryScope((parsed as { memoryScope?: unknown }).memoryScope),
      planner: normalizeModeModel((parsed as { planner?: unknown }).planner),
      coder: normalizeModeModel((parsed as { coder?: unknown }).coder),
      updateCheck: typeof (parsed as { updateCheck?: unknown }).updateCheck === "boolean"
        ? (parsed as { updateCheck: boolean }).updateCheck
        : undefined,
    };
  } catch {
    return null;
  }
}

/** Provider, der aus gesetzten API-Keys geraten wird – sonst Ollama. */
function detectProvider(): ProviderName {
  if (process.env.OPENAI_API_KEY) return "openai";
  if (process.env.ANTHROPIC_API_KEY) return "anthropic";
  if (process.env.GOOGLE_GENERATIVE_AI_API_KEY || process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY) {
    return "google";
  }
  if (process.env.OPENCODE_API_KEY) return "opencode";
  if (process.env.GROQ_API_KEY) return "groq";
  if (process.env.OPENROUTER_API_KEY) return "openrouter";
  return "ollama";
}

export function envApiKey(provider: ProviderName): string | undefined {
  switch (provider) {
    case "openai":
      return process.env.CK_API_KEY ?? process.env.OPENAI_API_KEY;
    case "anthropic":
      return process.env.ANTHROPIC_API_KEY;
    case "google":
      return process.env.GOOGLE_GENERATIVE_AI_API_KEY ?? process.env.GOOGLE_API_KEY ?? process.env.GEMINI_API_KEY;
    case "groq":
      return process.env.GROQ_API_KEY ?? process.env.CK_API_KEY;
    case "openrouter":
      return process.env.OPENROUTER_API_KEY ?? process.env.CK_API_KEY;
    case "opencode":
      // Nur ein expliziter OpenCode-Key zählt – das interne service.json-Passwort
      // ist kein Zen-API-Key und führt sonst nur zu 401 Unauthorized.
      return process.env.OPENCODE_API_KEY;
    case "custom":
      return process.env.CK_API_KEY ?? process.env.OPENAI_API_KEY;
    default:
      return undefined;
  }
}

export function ollamaBaseURL(config: CkConfig): string {
  const raw =
    process.env.OLLAMA_BASE_URL ?? process.env.OLLAMA_HOST ?? config.providers.ollama?.baseURL ?? DEFAULT_OLLAMA_URL;
  // 0.0.0.0 & Co. sind Bind-Adressen: als Ziel wird daraus 127.0.0.1,
  // nackte Hosts bekommen Schema und Ollama-Port.
  const configured = normalizeOllamaHost(raw) ?? DEFAULT_OLLAMA_URL;
  // Der in dieser Session gefundene Endpunkt (IPv4 oder IPv6) gewinnt bei
  // lokalen Zielen – sonst zeigt z. B. localhost weiter auf die falsche Familie.
  const cached = cachedOllamaUrl();
  return cached && isLocalOllamaUrl(configured) ? cached : configured;
}

/**
 * Datei-Config plus Env-Overrides:
 * CK_PROVIDER, CK_MODEL, CK_API_KEY, CK_BASE_URL, OPENAI_API_KEY,
 * ANTHROPIC_API_KEY, GOOGLE_GENERATIVE_AI_API_KEY, GEMINI_API_KEY,
 * GROQ_API_KEY, OPENROUTER_API_KEY, OLLAMA_BASE_URL.
 */
export function loadConfig(): CkConfig {
  const stored = readStoredConfig();
  const envProvider = process.env.CK_PROVIDER;
  const provider: ProviderName = isProvider(envProvider)
    ? envProvider
    : (stored?.provider ?? detectProvider());
  const model = process.env.CK_MODEL ?? stored?.model ?? "";

  return {
    provider,
    model: model || DEFAULT_MODELS[provider],
    providers: stored?.providers ?? {},
    media: stored?.media,
    think: stored?.think,
    effort: stored?.effort,
    ollamaNumCtx: stored?.ollamaNumCtx,
    permissionMode: stored?.permissionMode,
    tone: stored?.tone,
    theme: stored?.theme,
    autoCompress: stored?.autoCompress,
    compressThreshold: stored?.compressThreshold,
    memoryScope: stored?.memoryScope,
    planner: stored?.planner,
    coder: stored?.coder,
    updateCheck: stored?.updateCheck,
  };
}

export function saveConfig(config: CkConfig): void {
  // API-Keys liegen hier drin: Ordner 0700, Datei 0600 (auf POSIX; Windows ignoriert die Modi).
  mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  writeFileSync(configPath(), `${JSON.stringify(config, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  invalidateFileCache(configPath());
}

export function apiKeyFor(config: CkConfig, provider: ProviderName): string | undefined {
  return envApiKey(provider) ?? config.providers[provider]?.apiKey;
}

function requireApiKey(config: CkConfig, provider: ProviderName, hint: string): string {
  const key = apiKeyFor(config, provider);
  if (!key) {
    throw new ConfigError(
      `Kein API-Key für ${provider}. Setze ${hint} oder führe \`ok config\` aus.`,
    );
  }
  return key;
}

/**
 * Kein Chat-/Tool-Modell: Whisper, TTS, Guard, Embeddings, Moderation und
 * Vision-Preview-Modelle ohne Tool-Calling liefern 400 „tool calling is not
 * supported" – sie gehören weder in /models noch in die Fallback-Kette.
 */
const NON_CHAT_MODEL = /(whisper|guard|tts|playai|orpheus|canopylabs|embed|moderation|vision-preview)/i;

/** Kann das Modell (laut ID) Chat-Completions mit Tool-Calling? */
export function isChatCapableModel(model: string): boolean {
  return !NON_CHAT_MODEL.test(model);
}

/**
 * Modelle mit sehr engem Request-/TPM-Fenster – nie automatisch als Ausweichziel.
 * gpt-oss-20b läuft im Free Tier sofort in „Request too large".
 */
const GROQ_TIGHT_LIMIT_MODEL = /gpt-oss-20b/i;

/**
 * Groq-Modelle ohne Tool-Calling (z. B. allam-2-7b, Gemma) – sie würden mit
 * „tool calling is not supported" abbrechen, daher nie als Ausweichziel.
 */
const GROQ_NO_TOOL_MODEL = /allam|gemma/i;

/**
 * Bevorzugte Ausweich-Reihenfolge: bewährte tool-fähige Modelle mit
 * großzügigerem TPM-Fenster. llama-3.3-70b-versatile bleibt bewusst draußen –
 * es wurde beim Provider entfernt und lieferte 404 model_not_found.
 */
const GROQ_FALLBACK_PREFERENCE = [
  "openai/gpt-oss-120b",
  "moonshotai/kimi-k2-instruct",
  "qwen/qwen3-32b",
  "meta-llama/llama-4-scout-17b-16e-instruct",
];

/**
 * Ausweichmodelle für Groq: ausschließlich tool-fähige Modelle aus der
 * dynamischen /models-Liste des Keys (bei /connect gespeichert) – niemals
 * hartcodierte IDs, die beim Provider inzwischen 404 model_not_found liefern.
 * Modelle ohne Tool-Calling oder mit engen Limiten fliegen raus, bewährte
 * tool-fähige Modelle stehen vorn.
 */
export function groqFallbackModels(config: CkConfig, current = config.model): string[] {
  const catalog = config.providers.groq?.models ?? [];
  const rank = (model: string): number => {
    const index = GROQ_FALLBACK_PREFERENCE.indexOf(model.toLowerCase());
    return index === -1 ? GROQ_FALLBACK_PREFERENCE.length : index;
  };
  return [
    ...new Set(
      catalog.filter(
        (model) =>
          model &&
          model !== current &&
          isChatCapableModel(model) &&
          !GROQ_TIGHT_LIMIT_MODEL.test(model) &&
          !GROQ_NO_TOOL_MODEL.test(model),
      ),
    ),
  ].sort((a, b) => rank(a) - rank(b));
}

/** Kurzer TUI-Hinweis, bevor auf ein Rate-Limit gewartet wird. */
function groqRateLimitNotice(): void {
  getUiOutput()?.write(`${hint("▸ Rate-Limit (429) – warte kurz und setze fort…")}\n`);
}

/** Baut aus der Config ein Sprachmodell für den aktiven Provider. */
export function resolveModel(config: CkConfig = loadConfig()): LanguageModel {
  const base = resolveModelBase(config);
  const modelId = process.env.CK_MODEL ?? config.model;
  // Free-Modelle fallen bei 429/„unavailable“ transparent aufs nächste Free-Modell zurück.
  if (config.provider === "opencode" && isFreeOpenCodeModel(modelId)) {
    return withOpenCodeFallback(base, {
      current: modelId,
      candidates: OPENCODE_FREE_MODELS,
      create: (model) => resolveModelBase({ ...config, provider: "opencode", model }, model),
    });
  }
  // Groq: Bei 429/TPM erst kurz warten und dasselbe Modell erneut versuchen.
  // Ausweichen nur auf Modelle aus der dynamischen /models-Liste des Keys.
  if (config.provider === "groq") {
    return withModelFallback(base, {
      current: modelId,
      candidates: groqFallbackModels(config, modelId),
      create: (model) => resolveModelBase({ ...config, provider: "groq", model }, model),
      isRetryable: isRetryableGroqError,
      retry: {
        when: isRateLimitError,
        attempts: 2,
        onRetry: groqRateLimitNotice,
      },
    });
  }
  return base;
}

function resolveModelBase(config: CkConfig, overrideModel?: string): LanguageModel {
  const provider = config.provider;
  const modelId = overrideModel ?? process.env.CK_MODEL ?? config.model;

  switch (provider) {
    case "openai": {
      const apiKey = requireApiKey(config, provider, "OPENAI_API_KEY");
      const baseURL = process.env.CK_BASE_URL ?? config.providers.openai?.baseURL;
      return createOpenAI({ apiKey, baseURL, name: "ok" }).chat(modelId);
    }
    case "anthropic": {
      const apiKey = requireApiKey(config, provider, "ANTHROPIC_API_KEY");
      return createAnthropic({ apiKey })(modelId);
    }
    case "google": {
      const apiKey = requireApiKey(config, provider, "GEMINI_API_KEY");
      return createGoogle({ apiKey })(modelId);
    }
    case "groq": {
      const apiKey = requireApiKey(config, provider, "GROQ_API_KEY");
      const baseURL = process.env.CK_BASE_URL ?? config.providers.groq?.baseURL ?? GROQ_BASE_URL;
      return createOpenAI({ apiKey, baseURL, name: "groq" }).chat(modelId);
    }
    case "openrouter": {
      const apiKey = requireApiKey(config, provider, "OPENROUTER_API_KEY");
      const baseURL = process.env.CK_BASE_URL ?? config.providers.openrouter?.baseURL ?? OPENROUTER_BASE_URL;
      return createOpenAI({ apiKey, baseURL, name: "openrouter" }).chat(modelId);
    }
    case "opencode": {
      // Free-Modelle starten ohne Key mit dem öffentlichen `public`-Bearer;
      // nur bezahlte Modelle brauchen einen echten Zen-Key.
      const apiKey = opencodeApiKeyFor(modelId, apiKeyFor(config, provider));
      if (!apiKey) {
        throw new ConfigError(
          `Kein API-Key für opencode · ${modelId}. Kostenlose *-free-Modelle laufen ohne Key – für dieses Modell brauchst du einen Zen-Key von https://opencode.ai (im Model-Hub per Enter eingeben) oder OPENCODE_API_KEY.`,
        );
      }
      const baseURL = process.env.CK_BASE_URL ?? config.providers.opencode?.baseURL ?? OPENCODE_BASE_URL;
      // Header pro Request frisch setzen (User-Agent + x-opencode-session).
      const openCodeFetch: typeof fetch = (input, init) => {
        const headers = new Headers(init?.headers);
        for (const [name, value] of Object.entries(openCodeRequestHeaders())) {
          if (!headers.has(name)) headers.set(name, value);
        }
        return fetch(input, { ...init, headers });
      };
      return createOpenAI({ apiKey, baseURL, name: "opencode", fetch: openCodeFetch }).chat(modelId);
    }
    case "custom": {
      const apiKey = requireApiKey(config, provider, "CK_API_KEY");
      const baseURL = process.env.CK_BASE_URL ?? config.providers.custom?.baseURL;
      if (!baseURL) {
        throw new ConfigError(
          "Kein Base-URL für den Custom-Endpoint. Setze CK_BASE_URL oder führe `ok config` aus.",
        );
      }
      return createOpenAI({ apiKey, baseURL, name: "custom" }).chat(modelId);
    }
    case "ollama":
      // Nativer /api/chat-Provider: num_ctx, think und keep_alive wirklich steuerbar.
      return createOllamaChatModel(modelId, {
        baseURL: ollamaBaseURL(config),
        think: thinkEnabled(config),
        // Denktiefe steuert Thinking und das Kontextfenster mit.
        effort: effortLevel(config),
        // Nur ein ausdrücklich gesetzter Wert gewinnt – sonst wählt der
        // Local-Model-Optimizer das Kontextfenster nach VRAM und Modellgröße.
        numCtx: config.ollamaNumCtx,
      });
  }
}

export function describeModel(config: CkConfig = loadConfig()): string {
  const model = process.env.CK_MODEL ?? config.model;
  return `${config.provider} · ${model}`;
}

export function maskKey(key: string | undefined): string {
  if (!key) return "(nicht gesetzt)";
  if (key.length <= 8) return "••••";
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}
