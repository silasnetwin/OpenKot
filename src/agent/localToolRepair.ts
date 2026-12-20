/**
 * Universal-Tool-Call-Parser für lokale Modelle: erkennt Tool-Aufrufe, die
 * als JSON-/XML-Block im normalen Antworttext stehen, repariert leicht
 * defektes JSON und hilft bei fehlgeschlagenen editFile-Aufrufen mit dem
 * passenden Datei-Ausschnitt. Rein und ohne Terminal-Bezug.
 */

export interface EmbeddedToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

/** Schließt fehlende Klammern, entfernt trailing commas, normalisiert Quotes. */
export function repairJson(input: string): string {
  let text = input.trim();
  // Nur den JSON-Teil behalten, falls Prosa drumherum steht.
  const start = text.search(/[[{]/);
  if (start > 0) text = text.slice(start);
  const end = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
  if (end >= 0) text = text.slice(0, end + 1);

  text = text.replace(/,\s*([}\]])/g, "$1"); // trailing commas
  text = text.replace(/([{,]\s*)'([^']*)'\s*:/g, '$1"$2":'); // 'key':
  text = text.replace(/:\s*'([^']*)'/g, ': "$1"'); // : 'value'
  text = text.replace(/\bTrue\b/g, "true").replace(/\bFalse\b/g, "false").replace(/\bNone\b/g, "null");

  // Fehlende Klammern am Ende ergänzen.
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (const char of text) {
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{" || char === "[") stack.push(char === "{" ? "}" : "]");
    else if (char === "}" || char === "]") stack.pop();
  }
  if (inString) text += '"';
  return text + stack.reverse().join("");
}

/** Tolerant parsen: erst normal, dann repariert. null = kein JSON. */
export function parseLooseJson(input: string): unknown {
  const text = input.trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    try {
      return JSON.parse(repairJson(text));
    } catch {
      return null;
    }
  }
}

/** Ein geparstes Objekt in einen Tool-Aufruf übersetzen (mehrere Formate). */
function toToolCall(value: unknown): EmbeddedToolCall | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const fn = (record.function ?? record) as Record<string, unknown>;
  const name =
    typeof fn.name === "string"
      ? fn.name
      : typeof record.tool === "string"
        ? record.tool
        : typeof record.tool_name === "string"
          ? record.tool_name
          : "";
  if (!name) return null;
  const rawArgs = fn.arguments ?? record.arguments ?? record.parameters ?? record.input;
  if (typeof rawArgs === "string") {
    const parsed = parseLooseJson(rawArgs);
    return { name, arguments: parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {} };
  }
  return { name, arguments: rawArgs && typeof rawArgs === "object" ? (rawArgs as Record<string, unknown>) : {} };
}

/**
 * Im Text eingebettete Tool-Aufrufe finden: <tool_call>…</tool_call> und
 * ```json-Blöcke mit {name, arguments}. Duplikate werden entfernt.
 */
export function extractTextToolCalls(text: string): EmbeddedToolCall[] {
  if (!text) return [];
  const calls: EmbeddedToolCall[] = [];
  const seen = new Set<string>();
  const push = (call: EmbeddedToolCall | null): void => {
    if (!call) return;
    const key = `${call.name}:${JSON.stringify(call.arguments)}`;
    if (seen.has(key)) return;
    seen.add(key);
    calls.push(call);
  };

  for (const match of text.matchAll(/<tool_call>([\s\S]*?)<\/tool_call>/gi)) push(toToolCall(parseLooseJson(match[1])));
  for (const match of text.matchAll(/```(?:json|tool_call|tool)?\s*\r?\n([\s\S]*?)```/gi)) {
    const parsed = parseLooseJson(match[1]);
    if (Array.isArray(parsed)) for (const item of parsed) push(toToolCall(item));
    else push(toToolCall(parsed));
  }
  return calls;
}

/** Text ohne eingebettete Tool-Call-Blöcke (für die sichtbare Antwort). */
export function stripTextToolCalls(text: string): string {
  return text
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "")
    .replace(/```(?:json|tool_call|tool)\s*\r?\n[\s\S]*?(?:\{[\s\S]*?\})[\s\S]*?```/gi, (block) =>
      extractTextToolCalls(block).length > 0 ? "" : block,
    )
    .trim();
}

/**
 * editFile-Hilfe: findet die ähnlichste Stelle zu oldText und liefert sie mit
 * Zeilennummern zurück, damit der zweite Versuch des Modells sitzt.
 */
export function editFileContextHelp(content: string, oldText: string, maxLines = 14): string {
  const lines = content.split(/\r?\n/);
  const wanted = oldText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  let bestIndex = -1;
  let bestScore = 0;
  for (let index = 0; index < lines.length; index++) {
    let score = 0;
    for (let offset = 0; offset < wanted.length && index + offset < lines.length; offset++) {
      const actual = lines[index + offset].trim();
      if (actual === wanted[offset]) score += 1;
      else if (actual && wanted[offset] && actual.includes(wanted[offset].slice(0, 10))) score += 0.4;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIndex = index;
    }
  }
  const start = Math.max(0, (bestIndex >= 0 ? bestIndex : 0) - 2);
  const end = Math.min(lines.length, start + maxLines);
  return [
    bestIndex >= 0
      ? `Ähnlichste Stelle ab Zeile ${bestIndex + 1} – oldText exakt daraus übernehmen:`
      : "Keine ähnliche Stelle gefunden – Datei-Auszug:",
    ...lines.slice(start, end).map((line, index) => `${String(start + index + 1).padStart(5)}  ${line}`),
  ].join("\n");
}
