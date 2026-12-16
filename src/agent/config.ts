import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const PROVIDERS = ["ollama", "openai", "anthropic", "google"] as const;
export type ProviderName = (typeof PROVIDERS)[number];

export interface ProviderSettings {
  apiKey?: string;
  baseURL?: string;
}

export interface CkConfig {
  /** Aktiver Provider. */
  provider: ProviderName;
  /** Aktives Modell. */
  model: string;
  /** Einstellungen pro Provider (Keys, Ollama-URL …). */
  providers: Partial<Record<ProviderName, ProviderSettings>>;
}

export const DEFAULT_MODELS: Record<ProviderName, string> = {
  ollama: "qwen2.5-coder",
  openai: "gpt-4o-mini",
  anthropic: "claude-sonnet-4-5",
  google: "gemini-2.5-pro",
};

export const DEFAULT_OLLAMA_URL = "http://localhost:11434";

/** Konfigurationsfehler, die wir dem Nutzer freundlich erklären wollen. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export function configDir(): string {
  const dir = join(homedir(), ".config", "openkumpel");
  const legacy = join(homedir(), ".config", "codekumpel");
  // Einmalige Migration des alten Verzeichnisses – ohne Datenverlust.
  if (!existsSync(dir) && existsSync(legacy)) {
    try {
      renameSync(legacy, dir);
    } catch {
      // Falls das Rename scheitert, bleibt das alte Verzeichnis einfach liegen.
    }
  }
  return dir;
}

export function configPath(): string {
  return join(configDir(), "config.json");
}

function isProvider(value: string | undefined): value is ProviderName {
  return value !== undefined && (PROVIDERS as readonly string[]).includes(value);
}

function readStoredConfig(): CkConfig | null {
  try {
    const raw = readFileSync(configPath(), "utf8");
    const parsed = JSON.parse(raw) as Partial<CkConfig>;
    return {
      provider: isProvider(parsed.provider) ? parsed.provider : "ollama",
      model: typeof parsed.model === "string" ? parsed.model : "",
      providers: parsed.providers ?? {},
    };
  } catch {
    return null;
  }
}

/** Provider, der aus gesetzten API-Keys geraten wird – sonst Ollama. */
function detectProvider(): ProviderName {
  if (process.env.OPENAI_API_KEY) return "openai";
  if (process.env.ANTHROPIC_API_KEY) return "anthropic";
  if (process.env.GOOGLE_GENERATIVE_AI_API_KEY || process.env.GOOGLE_API_KEY) return "google";
  return "ollama";
}

export function envApiKey(provider: ProviderName): string | undefined {
  switch (provider) {
    case "openai":
      return process.env.CK_API_KEY ?? process.env.OPENAI_API_KEY;
    case "anthropic":
      return process.env.ANTHROPIC_API_KEY;
    case "google":
      return process.env.GOOGLE_GENERATIVE_AI_API_KEY ?? process.env.GOOGLE_API_KEY;
    default:
      return undefined;
  }
}

export function ollamaBaseURL(config: CkConfig): string {
  const raw =
    process.env.OLLAMA_BASE_URL ?? process.env.OLLAMA_HOST ?? config.providers.ollama?.baseURL ?? DEFAULT_OLLAMA_URL;
  return raw.replace(/\/+$/, "");
}

/**
 * Datei-Config plus Env-Overrides:
 * CK_PROVIDER, CK_MODEL, CK_API_KEY, CK_BASE_URL, OPENAI_API_KEY,
 * ANTHROPIC_API_KEY, GOOGLE_GENERATIVE_AI_API_KEY, OLLAMA_BASE_URL.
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
  };
}

export function saveConfig(config: CkConfig): void {
  mkdirSync(configDir(), { recursive: true });
  writeFileSync(configPath(), `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

export function apiKeyFor(config: CkConfig, provider: ProviderName): string | undefined {
  return envApiKey(provider) ?? config.providers[provider]?.apiKey;
}

function requireApiKey(config: CkConfig, provider: ProviderName, hint: string): string {
  const key = apiKeyFor(config, provider);
  if (!key) {
    throw new ConfigError(
      `Kein API-Key für ${provider}. Setze ${hint} oder führe \`ck config\` aus.`,
    );
  }
  return key;
}

/** Baut aus der Config ein Sprachmodell für den aktiven Provider. */
export function resolveModel(config: CkConfig = loadConfig()): LanguageModel {
  const provider = config.provider;
  const modelId = process.env.CK_MODEL ?? config.model;

  switch (provider) {
    case "openai": {
      const apiKey = requireApiKey(config, provider, "OPENAI_API_KEY");
      const baseURL = process.env.CK_BASE_URL ?? config.providers.openai?.baseURL;
      return createOpenAI({ apiKey, baseURL, name: "ck" }).chat(modelId);
    }
    case "anthropic": {
      const apiKey = requireApiKey(config, provider, "ANTHROPIC_API_KEY");
      return createAnthropic({ apiKey })(modelId);
    }
    case "google": {
      const apiKey = requireApiKey(config, provider, "GOOGLE_GENERATIVE_AI_API_KEY");
      return createGoogle({ apiKey })(modelId);
    }
    case "ollama":
      // Ollama über den OpenAI-kompatiblen Endpoint – kein Extra-Paket nötig.
      return createOpenAI({
        baseURL: `${ollamaBaseURL(config)}/v1`,
        apiKey: "ollama",
        name: "ck-ollama",
      }).chat(modelId);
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
