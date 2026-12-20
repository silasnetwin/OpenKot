/**
 * Local-Model-Optimizer: erkennt Familie und Größe eines Ollama-Modells und
 * liefert sichere Coding-Parameter (Temperatur, Sampling, Kontextfenster).
 * Rein und ohne Terminal-Bezug – direkt testbar.
 */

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

/**
 * Sicheres Kontextfenster: groß genug für echte Codebasen, klein genug gegen
 * OOM. VRAM (Bytes) hat Vorrang, sonst entscheidet die Modellgröße.
 */
export function recommendedNumCtx(input: { vramBytes?: number | null; parametersB?: number | null }): number {
  const vramGb = (input.vramBytes ?? 0) / 1024 ** 3;
  if (vramGb >= 16) return 32_768;
  if (vramGb >= 8) return 16_384;
  if (vramGb > 0) return 8_192;
  // Ohne VRAM-Angabe konservativ nach Modellgröße.
  const params = input.parametersB ?? 7;
  return params <= 9 ? 16_384 : 8_192;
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
  const family = detectModelFamily(model);
  const parametersB = detectParameterSize(model);
  const sampling = codingSampling(options.mode);
  return {
    family,
    parametersB,
    numCtx: recommendedNumCtx({ vramBytes: options.vramBytes, parametersB }),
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
