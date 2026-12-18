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

const UNSUPPORTED_KEYS = new Set(["propertyNames", "$schema"]);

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

/** Tool-Definition klonen und nur das inputSchema bereinigen (execute bleibt erhalten). */
export function sanitizeToolDefinition<T extends object>(definition: T): T {
  const record = definition as Record<string, unknown>;
  if (!record.inputSchema || typeof record.inputSchema !== "object") return definition;
  return { ...record, inputSchema: sanitizeJsonSchema(record.inputSchema) } as T;
}
