/**
 * JSON-Schema-Bereinigung für MCP-Tools.
 *
 * MCP-Server liefern oft volles JSON Schema (Draft 2020-12) mit Keys, die
 * OpenAI-/Ollama-Kompatibilitätsschichten nicht verstehen – das AI SDK warnt
 * dann („JSON Schema propertyNames is used in a compatibility mode“) und
 * lokale Modelle zahlen die zusätzlichen Schema-Tokens bei jedem Step mit.
 * Entfernt werden deshalb nur nicht unterstützte/überflüssige Keys, nie
 * Struktur (properties, required, type, enum …).
 */

import { jsonSchema } from "ai";

const UNSUPPORTED_KEYS = new Set(["propertyNames", "$schema"]);

/** AI-SDK markiert seine Schema-Wrapper mit diesem globalen Symbol. */
const SCHEMA_SYMBOL = Symbol.for("vercel.ai.schema");

/** Keys, an denen ein rohes JSON-Schema erkennbar ist (Zod hat sie nicht). */
const JSON_SCHEMA_KEYS = ["type", "properties", "$schema", "anyOf", "oneOf", "allOf", "items", "required"];

function looksLikeJsonSchema(value: Record<string, unknown>): boolean {
  return JSON_SCHEMA_KEYS.some((key) => key in value);
}

/** Rekursive Bereinigung – Arrays, Objekte und verschachtelte Schemas inklusive. */
export function sanitizeJsonSchema<T = unknown>(schema: T): T {
  if (Array.isArray(schema)) {
    return schema.map((entry) => sanitizeJsonSchema(entry)) as T;
  }
  if (!schema || typeof schema !== "object") return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (UNSUPPORTED_KEYS.has(key)) continue;
    // additionalProperties:false ist strikt und bei lokalen Modellen problematisch –
    // weglassen heißt „zusätzliche Felder erlaubt“, validiert wird ohnehin im Server.
    if (key === "additionalProperties" && value === false) continue;
    out[key] = sanitizeJsonSchema(value);
  }
  return out as T;
}

/**
 * Tool-Definition klonen und nur das inputSchema bereinigen (execute bleibt erhalten).
 *
 * Wichtig: MCP-Tools kommen bereits als `dynamicTool({ inputSchema: jsonSchema(...) })`
 * aus dem AI SDK. Dieser Wrapper darf niemals als einfaches Objekt geklont werden –
 * dabei geht das interne Schema-Symbol verloren und `asSchema()` ruft später das
 * Objekt als Funktion auf ("schema is not a function"). Deshalb wird nur das
 * enthaltene JSON-Schema bereinigt und wieder sauber gewrappt.
 */
export function sanitizeToolDefinition<T extends object>(definition: T): T {
  const record = definition as Record<string, unknown>;
  const input = record.inputSchema;
  if (!input || typeof input !== "object") return definition;

  const wrapped = input as Record<string | symbol, unknown>;
  let raw: unknown;
  if (wrapped[SCHEMA_SYMBOL] === true && typeof wrapped.jsonSchema === "object" && wrapped.jsonSchema !== null) {
    raw = wrapped.jsonSchema;
  } else if (!("_def" in wrapped) && !("~standard" in wrapped) && looksLikeJsonSchema(wrapped)) {
    // Rohes JSON-Schema (ältere Integrationen): ebenfalls bereinigen und wrappen.
    raw = input;
  } else {
    // Zod- und andere Standard-Schemas bleiben unangetastet.
    return definition;
  }

  const cleaned = sanitizeJsonSchema(raw);
  const objectLike: Record<string, unknown> =
    cleaned && typeof cleaned === "object" && !Array.isArray(cleaned) ? { ...(cleaned as Record<string, unknown>) } : {};
  // Jedes MCP-Tool braucht ein valides Objekt-Schema – sonst scheitert asSchema später.
  if (objectLike.type === undefined) objectLike.type = "object";
  if (objectLike.type === "object" && objectLike.properties === undefined) objectLike.properties = {};

  return { ...record, inputSchema: jsonSchema(objectLike as Parameters<typeof jsonSchema>[0]) } as T;
}
