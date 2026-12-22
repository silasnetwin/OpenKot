/**
 * Local-Model-Optimizer: erkennt Familie und Größe eines Ollama-Modells und
 * liefert sichere Coding-Parameter (Temperatur, Sampling, Kontextfenster).
 * Rein und ohne Terminal-Bezug – direkt testbar.
 */

import type { EffortLevel } from "./config.js";

export type ModelFamily =
  | "qwen"
  | "deepseek"
  | "llama"
  | "gemma"
  | "mistral"
  | "codestral"
  | "phi"
  | "gpt-oss"
  | "unknown";

const FAMILY_PATTERNS: Array<[ModelFamily, RegExp]> = [
  ["gpt-oss", /gpt[-_]?oss/i],
  ["codestral", /codestral/i],
  ["qwen", /qwen/i],
  ["deepseek", /deepseek/i],
  ["gemma", /gemma/i],
  ["llama", /llama/i],
  ["mistral", /mistral|mixtral/i],
  ["phi", /phi-?\d/i],
];

/** Modell-Familie aus der ID (z. B. "qwen2.5-coder:14b" -> "qwen"). */
export function detectModelFamily(model: string): ModelFamily {
  for (const [family, pattern] of FAMILY_PATTERNS) if (pattern.test(model)) return family;
  return "unknown";
}

/** Parameter-Größe in Milliarden aus "…:14b" (auch "1.5b", "gpt-oss-120b"). */
export function detectParameterSize(model: string): number | null {
  const match = /(?:^|[:\-_/])(\d+(?:\.\d+)?)b\b/i.exec(model);
  return match ? Number(match[1]) : null;
}

/** "7.6B" / "120b" / "500m" (z. B. aus Ollama /api/show) -> Milliarden Parameter. */
export function parseParameterSizeLabel(label: string | null | undefined): number | null {
  if (!label) return null;
  const match = /(\d+(?:[.,]\d+)?)\s*([bm])\b/i.exec(label);
  if (!match) return null;
  const value = Number(match[1].replace(",", "."));
  if (!Number.isFinite(value) || value <= 0) return null;
  return match[2].toLowerCase() === "m" ? value / 1000 : value;
}

/** Vom Ollama-Server gelernte Modell-Details (Familie/Größe aus /api/show). */
interface KnownModelDetails {
  family?: ModelFamily;
  parametersB?: number;
}
const knownDetails = new Map<string, KnownModelDetails>();
/** Erkannter Grafikspeicher (Bytes), sobald ein Hardware-Scan ihn geliefert hat. */
let knownVramBytes: number | null = null;

function modelKey(model: string): string {
  return model.trim().toLowerCase();
}

/**
 * Merkt sich Details, die der Ollama-Server über /api/show verrät – nötig für
 * Modelle, deren Name keine Familie oder Größe enthält (z. B. hf.co-Repos).
 */
export function rememberModelDetails(
  model: string,
  details: { family?: string | null; parametersB?: number | null },
): void {
  const family = details.family ? detectModelFamily(details.family) : "unknown";
  const entry: KnownModelDetails = {};
  if (family !== "unknown") entry.family = family;
  if (typeof details.parametersB === "number" && details.parametersB > 0) {
    entry.parametersB = details.parametersB;
  }
  if (Object.keys(entry).length > 0) knownDetails.set(modelKey(model), entry);
}

/** Merkt sich den VRAM eines Hardware-Scans – die Optimierung nutzt ihn danach. */
export function rememberVramBytes(bytes: number | null | undefined): void {
  if (typeof bytes === "number" && bytes > 0) knownVramBytes = bytes;
}

/** Nur für Tests: gelernte Details und VRAM zurücksetzen. */
export function clearModelOptimizerCache(): void {
  knownDetails.clear();
  knownVramBytes = null;
}

/**
 * Sicheres Kontextfenster: groß genug für echte Codebasen, klein genug gegen
 * OOM. VRAM (Bytes) hat Vorrang, sonst entscheidet die Modellgröße. Große
 * Modelle bekommen auch bei viel VRAM weniger Kontext – der KV-Cache wächst
 * mit den Parametern.
 */
export function recommendedNumCtx(input: { vramBytes?: number | null; parametersB?: number | null }): number {
  const params = input.parametersB ?? 7;
  const vramGb = (input.vramBytes ?? 0) / 1024 ** 3;
  if (vramGb >= 16) return params <= 14 ? 32_768 : 16_384;
  if (vramGb >= 8) return 16_384;
  if (vramGb > 0) return 8_192;
  return params <= 9 ? 16_384 : 8_192;
}

/**
 * Kann das Modell überhaupt "denken" (Reasoning-Tokens ausgeben)? Ollama
 * unterstützt `think` nur bei Reasoning-Modellen – bei anderen würde der
 * Request mit 400 abgelehnt. Qwen3, DeepSeek-R1 und gpt-oss sind die sicheren
 * Familien; qwen2.5-coder & Co. bleiben beim schnellen Modus.
 */
export function supportsThinkingModel(model: string): boolean {
  const family = detectModelFamily(model);
  if (family === "gpt-oss") return true;
  if (family === "deepseek") return /r1|reason|think/i.test(model);
  if (family === "qwen") return /qwen3|qwq|think/i.test(model);
  return false;
}

/**
 * Kontextfenster je Denktiefe: "Schnell" bleibt bewusst klein (8k, weniger
 * KV-Cache, schnellste Reaktion), "Ausgewogen" nutzt die sichere
 * Optimizer-Wahl. "Gründlich"/"Maximum" öffnen mehr Raum für lange
 * Gedankengänge – gedeckelt auf 32k, damit es im VRAM-Rahmen bleibt.
 */
export function effortNumCtx(baseNumCtx: number, effort: EffortLevel): number {
  const base = Number.isFinite(baseNumCtx) && baseNumCtx > 0 ? Math.round(baseNumCtx) : 8_192;
  if (effort === "low") return Math.min(base, 8_192);
  if (effort === "medium") return base;
  const factor = effort === "high" ? 1.5 : 2;
  return Math.min(32_768, Math.round((base * factor) / 1024) * 1024);
}

/** Coding-Sampling: präzise im Build Mode, etwas offener beim Planen. */
export function codingSampling(mode: "build" | "plan" = "build"): {
  temperature: number;
  topP: number;
  repeatPenalty: number;
} {
  return mode === "plan"
    ? { temperature: 0.3, topP: 0.95, repeatPenalty: 1.05 }
    : { temperature: 0.15, topP: 0.9, repeatPenalty: 1.05 };
}

export interface LocalModelProfile {
  family: ModelFamily;
  parametersB: number | null;
  numCtx: number;
  temperature: number;
  topP: number;
  repeatPenalty: number;
}

/** Komplettes Profil für ein Modell (optional mit VRAM und Modus). */
export function optimizeLocalModel(
  model: string,
  options: { vramBytes?: number | null; mode?: "build" | "plan" } = {},
): LocalModelProfile {
  const learned = knownDetails.get(modelKey(model));
  const fromName = detectModelFamily(model);
  const family = fromName !== "unknown" ? fromName : (learned?.family ?? "unknown");
  const parametersB = detectParameterSize(model) ?? learned?.parametersB ?? null;
  const sampling = codingSampling(options.mode);
  return {
    family,
    parametersB,
    numCtx: recommendedNumCtx({ vramBytes: options.vramBytes ?? knownVramBytes, parametersB }),
    ...sampling,
  };
}

/** Eine Beschreibung auf das Wesentliche kürzen (ein Satz, harte Obergrenze). */
export function compactToolDescription(description: string, max = 90): string {
  const firstSentence = description.split(/(?<=\.)\s/)[0] ?? description;
  const base = firstSentence.trim() || description.trim();
  return base.length > max ? `${base.slice(0, max - 1).trimEnd()}…` : base;
}

/**
 * JSON-Schema rekursiv entschlacken: `description`-Felder auf einen kurzen
 * Satz kappen. Spart bei lokalen Modellen 30–40 % Schema-Tokens.
 */
export function compactSchema<T>(schema: T, max = 60): T {
  if (Array.isArray(schema)) return schema.map((item) => compactSchema(item, max)) as T;
  if (!schema || typeof schema !== "object") return schema;
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (key === "description" && typeof value === "string") copy[key] = compactToolDescription(value, max);
    else copy[key] = compactSchema(value, max);
  }
  return copy as T;
}
