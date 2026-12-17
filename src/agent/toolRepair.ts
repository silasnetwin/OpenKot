/**
 * JSON-Tool-Call-Fallback: Manche Modelle (besonders kleine lokale) liefern
 * Tool-Calls mit kaputtem JSON oder einem halluzinierten Toolnamen, während
 * die echten Argumente sauber im Input stecken. Hier wird der Call repariert,
 * statt den ganzen Turn scheitern zu lassen.
 */

export interface RawToolCall {
  toolCallId: string;
  toolName: string;
  input: string;
  [extra: string]: unknown;
}

/** Parst JSON großzügig: Codefences, trailing commas, einfache Quotes, nackte Keys. */
export function parseLooseJson(raw: string | undefined): unknown | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed);
  } catch {
    // weiter mit Reparaturversuchen
  }

  let text = trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  text = text.replace(/,\s*([}\]])/g, "$1"); // trailing commas
  if (!text.includes('"')) text = text.replace(/'/g, '"'); // einfache Quotes
  text = text.replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":'); // nackte Keys

  // Einzelnes Objekt aus Fließtext schneiden.
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first >= 0 && last > first) text = text.slice(first, last + 1);
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const NAME_KEYS = ["name", "tool", "toolName", "tool_name", "function", "action"];
const ARG_KEYS = ["arguments", "args", "input", "parameters", "params", "argument"];

/**
 * Repariert einen fehlgeschlagenen Tool-Call:
 * 1. Unbekannter Toolname → echter Name + Argumente stecken im JSON-Input.
 * 2. Bekannter Name, kaputtes JSON → Argumente lose geparst.
 */
export function repairJsonToolCall(options: {
  toolCall: RawToolCall;
  tools: Record<string, unknown>;
}): RawToolCall | null {
  const { toolCall, tools } = options;
  const known = Object.keys(tools);
  const parsed = parseLooseJson(toolCall.input);

  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const object = parsed as Record<string, unknown>;

    if (!known.includes(toolCall.toolName)) {
      const candidate = NAME_KEYS.map((key) => object[key]).find(
        (value): value is string => typeof value === "string" && known.includes(value),
      );
      if (candidate) {
        const args = ARG_KEYS.map((key) => object[key]).find((value) => value !== undefined) ?? {};
        return { ...toolCall, toolName: candidate, input: JSON.stringify(args) };
      }
      return null;
    }

    // Bekanntes Tool: nur reparieren, wenn das Original-JSON wirklich kaputt war.
    try {
      JSON.parse(toolCall.input);
      return null;
    } catch {
      return { ...toolCall, input: JSON.stringify(object) };
    }
  }

  return null;
}
