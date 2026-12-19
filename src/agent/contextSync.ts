import { generateText, type LanguageModel, type ModelMessage } from "ai";
import {
  contextTemplate,
  mergeContextUpdate,
  readContextFile,
  resolveContextLocation,
  writeContextFile,
  type ContextSectionId,
} from "./contextFile.js";
import { parseLooseJson } from "./toolRepair.js";

/**
 * Fasst einen Chat-Verlauf zu einem Handoff zusammen und merged ihn in
 * CONTEXT.md – getriggert vor /new, /clear, /compact, Tab-Schließen oder
 * manuell über /context sync.
 */

export interface ContextSyncOptions {
  model: LanguageModel;
  messages: readonly ModelMessage[];
  cwd?: string;
  home?: string;
  signal?: AbortSignal;
}

export interface ContextSyncResult {
  ok: boolean;
  path: string;
  added: number;
  reason?: string;
}

/**
 * Kompakte Handoff-Fakten aus dem Verlauf: zuletzt berührte Dateipfade und die
 * letzte Nutzer-Anweisung. Rein und ohne Modellaufruf – gedacht für die
 * Sicherung direkt vor einer verlustbehafteten Verdichtung.
 */
export function handoffFacts(messages: readonly ModelMessage[]): { files: string[]; notes: string[] } {
  const files = new Set<string>();
  let lastUser = "";
  for (const message of messages) {
    if (message.role === "user" && typeof message.content === "string") {
      lastUser = message.content;
      continue;
    }
    if (message.role !== "assistant" || typeof message.content === "string") continue;
    for (const part of message.content) {
      if (part.type !== "tool-call") continue;
      const input = part.input as Record<string, unknown> | undefined;
      const path =
        typeof input?.path === "string" ? input.path : typeof input?.cwd === "string" ? input.cwd : undefined;
      if (path) files.add(path);
    }
  }
  const note = lastUser
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean);
  return {
    files: [...files].slice(-8),
    notes: note ? [`Zuletzt: ${note.slice(0, 120)}`] : [],
  };
}

const MAX_TRANSCRIPT_CHARS = 36_000;

function transcriptOf(messages: readonly ModelMessage[]): string {
  const text = messages
    .map((message) => {
      const content = typeof message.content === "string" ? message.content : JSON.stringify(message.content);
      return `${message.role.toUpperCase()}: ${content}`;
    })
    .join("\n\n");
  if (text.length <= MAX_TRANSCRIPT_CHARS) return text;
  const half = MAX_TRANSCRIPT_CHARS / 2;
  return `${text.slice(0, half)}\n… (Mitte gekürzt)\n${text.slice(-half)}`;
}

const SYNC_SYSTEM_PROMPT = `Du pflegst CONTEXT.md, das Handoff für den nächsten Chat eines Coding-Agenten.
Extrahiere nur Fakten aus dem Verlauf: aktuelles Ziel, erledigte Schritte, Architektur-Entscheidungen, offene Punkte, relevante Dateien.
Keine Floskeln, keine Wiederholungen, nichts erfinden. Antworte ausschließlich mit JSON in genau diesem Schema:
{"focus":"...","done":["..."],"decisions":["..."],"next":["..."],"files":["..."]}
Jede Liste max. 8 kurze Einträge; leere Felder weglassen.`;

/**
 * Lässt das Modell den bisherigen Verlauf zusammenfassen und schreibt das
 * Ergebnis dedupliziert in CONTEXT.md. Bestehende Einträge bleiben erhalten.
 */
export async function syncContextFromChat(options: ContextSyncOptions): Promise<ContextSyncResult> {
  const { model, messages, cwd = process.cwd(), home, signal } = options;
  const location = resolveContextLocation(cwd, home);
  if (messages.length === 0) return { ok: false, path: location.path, added: 0, reason: "kein Verlauf" };

  const summary = await generateText({
    model,
    system: SYNC_SYSTEM_PROMPT,
    prompt: `Fasse diesen Chat-Verlauf als aktuellen Stand zusammen:\n\n${transcriptOf(messages)}`,
    maxOutputTokens: 900,
    abortSignal: signal,
  });
  const text = summary.text.trim();
  if (!text) return { ok: false, path: location.path, added: 0, reason: "leere Antwort" };

  const parsed = parseLooseJson(text);
  const entries: Array<[ContextSectionId, string]> = [];
  const push = (id: ContextSectionId, value: unknown): void => {
    if (typeof value === "string" && value.trim()) entries.push([id, value.trim()]);
    else if (Array.isArray(value)) {
      for (const item of value) if (typeof item === "string" && item.trim()) entries.push([id, item.trim()]);
    }
  };
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const object = parsed as Record<string, unknown>;
    push("focus", object.focus);
    push("done", object.done);
    push("decisions", object.decisions);
    push("next", object.next);
    push("files", object.files);
  } else {
    // Kaputtes JSON: die Rohantwort als Handoff-Notiz retten statt sie zu verlieren.
    entries.push(["done", `Handoff: ${text.replace(/\s+/g, " ").slice(0, 400)}`]);
  }
  if (entries.length === 0) return { ok: false, path: location.path, added: 0, reason: "nichts extrahiert" };

  let content = readContextFile(location).content;
  if (!content.trim()) content = contextTemplate();
  let added = 0;
  for (const [section, entry] of entries) {
    const merged = mergeContextUpdate(content, { section, text: entry, mode: "append" });
    content = merged.content;
    added += merged.added.length;
  }
  try {
    writeContextFile(location, content);
  } catch {
    return { ok: false, path: location.path, added: 0, reason: "CONTEXT.md nicht schreibbar" };
  }
  return { ok: true, path: location.path, added };
}
