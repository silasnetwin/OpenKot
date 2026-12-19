import {
  GROQ_BASE_URL,
  loadConfig,
  OPENROUTER_BASE_URL,
  saveConfig,
  storedConfig,
  type ProviderName,
} from "./config.js";

/**
 * Erstklassige Presets für kostenlose Cloud-APIs: Groq, OpenRouter und
 * Google AI Studio. Ein Key genügt – Base-URL und Startmodell kommen aus dem
 * Preset, die Modellliste direkt aus dem Provider-Katalog.
 */

export interface CloudModel {
  /** Modell-ID, wie sie an den Provider geht. */
  model: string;
  /** Anzeigename für den Model-Hub. */
  label: string;
  /** Kostenlos im Free Tier? */
  free: boolean;
}

export interface ProviderPreset {
  provider: ProviderName;
  label: string;
  hint: string;
  /** Feste, OpenAI-kompatible Base-URL (leer bei nativen APIs wie Gemini). */
  baseURL?: string;
  /** Modell-Katalog (GET, OpenAI-kompatibel) – leer, wenn es keinen gibt. */
  modelsURL?: string;
  keyPrefix: string;
  keyPlaceholder: string;
  /** Kurzer Hinweis, wo der Key herkommt. */
  keyHint: string;
  /** Kuratierte Free-Modelle als Fallback, wenn der Katalog offline ist. */
  freeModels: readonly string[];
}

/**
 * Kuratierte Free-Tier-Modelle – nur Anzeige-Fallback, der Live-Katalog
 * (/models des Keys) gewinnt. Ausweichmodelle im Router kommen ausschließlich
 * aus diesem Katalog, nie aus dieser Liste.
 */
export const GROQ_FREE_MODELS = ["openai/gpt-oss-120b", "qwen/qwen3-32b", "llama-3.1-8b-instant"] as const;
export const OPENROUTER_FREE_MODELS = ["openrouter/free"] as const;
/** AI Studio Free Tier mit multimodaler Eingabe (Bild, Audio, Video). */
export const GOOGLE_FREE_MODELS = ["gemini-2.5-flash", "gemini-2.5-flash-lite"] as const;

export const PROVIDER_PRESETS: Partial<Record<ProviderName, ProviderPreset>> = {
  groq: {
    provider: "groq",
    label: "Groq",
    hint: "Free Tier, sehr schnell",
    baseURL: GROQ_BASE_URL,
    modelsURL: `${GROQ_BASE_URL}/models`,
    keyPrefix: "gsk_",
    keyPlaceholder: "gsk_…",
    keyHint: "https://console.groq.com/keys",
    freeModels: GROQ_FREE_MODELS,
  },
  openrouter: {
    provider: "openrouter",
    label: "OpenRouter",
    hint: "viele Modelle, ein Key",
    baseURL: OPENROUTER_BASE_URL,
    modelsURL: `${OPENROUTER_BASE_URL}/models`,
    keyPrefix: "sk-or-",
    keyPlaceholder: "sk-or-…",
    keyHint: "https://openrouter.ai/keys",
    freeModels: OPENROUTER_FREE_MODELS,
  },
  google: {
    provider: "google",
    label: "Google AI Studio",
    hint: "Gemini Free Tier",
    keyPrefix: "AIza",
    keyPlaceholder: "AIza…",
    keyHint: "https://aistudio.google.com/apikey",
    freeModels: GOOGLE_FREE_MODELS,
  },
};

export function providerPreset(provider: ProviderName): ProviderPreset | undefined {
  return PROVIDER_PRESETS[provider];
}

// ── Katalog-Parsing (rein, ohne Netz) ─────────────────────────────────

export interface RawModelEntry {
  id: string;
  name?: string;
}

/**
 * Tolerant gegen OpenAI-, Groq- und OpenRouter-Shapes:
 * {data:[{id,name}]}, {models:[…]}, nackte Arrays oder Strings.
 */
export function parseModelEntries(payload: unknown): RawModelEntry[] {
  const found = new Map<string, RawModelEntry>();
  const add = (id: string, name?: string): void => {
    const clean = id.trim();
    if (!clean) return;
    const existing = found.get(clean);
    if (existing) {
      if (!existing.name && name) existing.name = name;
      return;
    }
    found.set(clean, { id: clean, name });
  };
  const collect = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) collect(item);
      return;
    }
    if (typeof node === "string") {
      add(node);
      return;
    }
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    const id = ["id", "model", "slug"].find((key) => typeof record[key] === "string" && (record[key] as string).trim());
    if (id) add(record[id] as string, typeof record.name === "string" ? record.name : undefined);
    for (const key of ["data", "models", "items", "results"]) {
      if (record[key] !== undefined) collect(record[key]);
    }
  };
  collect(payload);
  return [...found.values()];
}

export function parseModelIds(payload: unknown): string[] {
  return parseModelEntries(payload).map((entry) => entry.id);
}

/** Chat-Modelle von Groq – Whisper/TTS/Guard/Embeddings gehören nicht in den Hub. */
const GROQ_NON_CHAT = /(whisper|tts|guard|embed)/i;

export function groqFreeModels(payload: unknown): CloudModel[] {
  const order = new Map<string, number>(GROQ_FREE_MODELS.map((model, index) => [model, index]));
  return [...new Set(parseModelIds(payload))]
    .filter((model) => !GROQ_NON_CHAT.test(model))
    .sort((a, b) => (order.get(a) ?? Number.MAX_SAFE_INTEGER) - (order.get(b) ?? Number.MAX_SAFE_INTEGER) || a.localeCompare(b))
    .map((model) => ({ model, label: model, free: true }));
}

/**
 * OpenRouter: `openrouter/free` steht immer oben, dazu alle Modelle mit
 * `:free`-Suffix aus dem Katalog. Bezahlte Modelle werden ausgeblendet.
 */
export function openRouterFreeModels(payload: unknown): CloudModel[] {
  const models: CloudModel[] = [{ model: "openrouter/free", label: "OpenRouter Free", free: true }];
  const seen = new Set(models.map((entry) => entry.model));
  for (const entry of parseModelEntries(payload)) {
    if (!/:free$/i.test(entry.id) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    models.push({ model: entry.id, label: entry.name?.trim() || entry.id, free: true });
  }
  return models;
}

/** Google AI Studio: die multimodalen Free-Modelle, ohne Netzabfrage. */
export function googleFreeModels(): CloudModel[] {
  return GOOGLE_FREE_MODELS.map((model) => ({
    model,
    label: model
      .split("-")
      .map((part) => (/^\d/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1)))
      .join(" "),
    free: true,
  }));
}

/** Kuratierte Fallback-Liste eines Presets. */
export function presetModels(provider: ProviderName): CloudModel[] {
  const preset = providerPreset(provider);
  if (!preset) return [];
  if (provider === "google") return googleFreeModels();
  return preset.freeModels.map((model) => ({ model, label: model, free: true }));
}

/**
 * Fragt den Free-Tier-Katalog eines Presets ab. Google hat keinen nötigen
 * Katalog – dort kommen direkt die multimodalen Free-Modelle zurück.
 */
export async function fetchCloudModels(provider: ProviderName, apiKey?: string): Promise<CloudModel[]> {
  const preset = providerPreset(provider);
  if (!preset) return [];
  if (provider === "google" || !preset.modelsURL) return presetModels(provider);

  const headers: Record<string, string> = { Accept: "application/json" };
  const key = apiKey?.trim();
  if (key) headers.Authorization = `Bearer ${key}`;
  const response = await fetch(preset.modelsURL, { headers, signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const payload = (await response.json()) as unknown;
  const models = provider === "openrouter" ? openRouterFreeModels(payload) : groqFreeModels(payload);
  if (models.length === 0) throw new Error("Katalog leer");
  return models;
}

// ── Env-Auto-Import ──────────────────────────────────────────────────

export interface EnvProviderKey {
  provider: ProviderName;
  apiKey: string;
  baseURL?: string;
  models?: string[];
}

/** Free-Tier-Keys aus der Umgebung – rein, gut testbar. */
export function providerEnvKeys(env: NodeJS.ProcessEnv = process.env): EnvProviderKey[] {
  const out: EnvProviderKey[] = [];
  const groq = env.GROQ_API_KEY?.trim();
  if (groq) out.push({ provider: "groq", apiKey: groq, baseURL: GROQ_BASE_URL });
  const openrouter = env.OPENROUTER_API_KEY?.trim();
  if (openrouter) out.push({ provider: "openrouter", apiKey: openrouter, baseURL: OPENROUTER_BASE_URL });
  const gemini = (env.GEMINI_API_KEY ?? env.GOOGLE_GENERATIVE_AI_API_KEY ?? env.GOOGLE_API_KEY)?.trim();
  if (gemini) out.push({ provider: "google", apiKey: gemini, models: [...GOOGLE_FREE_MODELS] });
  return out;
}

/**
 * Beim Start: gesetzte Env-Keys einmalig in die Config übernehmen, damit sie
 * auch nach dem Schließen des Terminals im Hub verfügbar bleiben. Eine
 * bewusste Provider-/Modellwahl wird dabei nie überschrieben.
 */
export function ensureProviderEnvSetup(env: NodeJS.ProcessEnv = process.env): ProviderName[] {
  const keys = providerEnvKeys(env);
  if (keys.length === 0) return [];

  let next = storedConfig() ?? loadConfig();
  const imported: ProviderName[] = [];
  for (const entry of keys) {
    const settings = next.providers[entry.provider] ?? {};
    if (settings.apiKey) continue;
    next = {
      ...next,
      providers: {
        ...next.providers,
        [entry.provider]: {
          ...settings,
          apiKey: entry.apiKey,
          ...(entry.baseURL && !settings.baseURL ? { baseURL: entry.baseURL } : {}),
          ...(entry.models && !settings.models ? { models: entry.models } : {}),
        },
      },
    };
    imported.push(entry.provider);
  }
  if (imported.length > 0) saveConfig(next);
  return imported;
}
