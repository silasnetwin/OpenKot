import { apiKeyFor, type CkConfig, type ProviderName } from "../agent/config.js";
import type { MediaKind } from "./types.js";

/** Heuristik, welche Modelle welche Medien nativ verstehen (Provider-Fähigkeiten). */

export function supportsModality(provider: ProviderName, model: string, modality: MediaKind): boolean {
  const name = model.toLowerCase();
  if (modality === "image") {
    if (provider === "google" || provider === "anthropic" || provider === "openrouter") return true;
    if (provider === "openai") return /gpt-4o|gpt-4\.1|gpt-5|o[1-9]|chatgpt-4o/.test(name);
    if (provider === "ollama") {
      return /llava|bakllava|vision|qwen.*vl|gemma3|minicpm-v|moondream|llama3\.2-vision/.test(name);
    }
    if (provider === "custom") return /gpt-4o|vision|vl|gemini/.test(name);
    return false;
  }
  if (modality === "audio") {
    if (provider === "google") return /gemini/.test(name);
    if (provider === "openai") return /audio/.test(name);
    return false;
  }
  // Video (natives Datei-Part): praktisch nur Gemini.
  return provider === "google" && /gemini/.test(name);
}

/** Kurzes Label für Statuszeilen. */
export function modalityLabel(modality: MediaKind): string {
  return modality === "image" ? "Bild" : modality === "audio" ? "Audio" : "Video";
}

/** Analyse-Modell je Provider (muss das Medium nativ lesen können). */
export function defaultAnalysisModel(provider: ProviderName, modality: MediaKind): string {
  if (provider === "google") return "gemini-2.5-flash";
  if (provider === "openai") return modality === "audio" ? "gpt-4o-audio-preview" : "gpt-4o";
  if (provider === "anthropic") return "claude-sonnet-4-5";
  if (provider === "openrouter") return "openai/gpt-4o-mini";
  return "gemini-2.5-flash";
}

/**
 * Reihenfolge der Fallback-Provider für ein Medium: erst die Media-Config,
 * dann alle Provider mit gesetztem Key (Google zuerst für Audio/Video).
 */
export function fallbackProviderOrder(config: CkConfig, modality: MediaKind): ProviderName[] {
  const preferred =
    modality === "image"
      ? config.media?.imageProvider
      : modality === "audio"
        ? config.media?.ttsProvider
        : config.media?.videoProvider;
  const base: ProviderName[] =
    modality === "image"
      ? ["google", "openai", "anthropic", "openrouter", "custom", "opencode"]
      : ["google", "openai", "anthropic", "openrouter"];
  const order: ProviderName[] = [];
  if (preferred) order.push(preferred);
  for (const provider of base) if (!order.includes(provider)) order.push(provider);
  return order.filter((provider) => Boolean(apiKeyFor(config, provider)));
}

/** Nimmt das erste Fallback-Modell, das dieses Medium wirklich versteht. */
export function pickAnalysisFallback(
  config: CkConfig,
  modality: MediaKind,
): { provider: ProviderName; model: string } | null {
  for (const provider of fallbackProviderOrder(config, modality)) {
    const model = defaultAnalysisModel(provider, modality);
    if (supportsModality(provider, model, modality)) return { provider, model };
  }
  return null;
}
