import type { ModelMessage } from "ai";
import { compressMessages, estimateMessageTokens } from "./compress.js";

/**
 * Rollierende Kontext-Diät: läuft während des Runs vor jedem Step und kürzt
 * ältere Tool-Ausgaben (Datei-Inhalte, Terminal-Logs, Diffs) zu kompakten
 * 1–2-Zeilen-Zusammenfassungen, sobald der Verlauf die Schwelle des
 * Kontextfensters überschreitet. Die letzten N Turns, der System-Prompt und
 * die aktive Task-Liste bleiben unberührt.
 */

/** Standard-Schwelle: 50 % des Modell-Kontextfensters (früh und rollierend). */
export const DEFAULT_COMPACT_THRESHOLD = 0.5;
/** So viele Turn-Gruppen bleiben immer vollständig. */
export const DEFAULT_KEEP_TURNS = 2;
/** Ab so vielen Zeichen wird eine alte Tool-Ausgabe zusammengefasst. */
const KEEP_TOOL_RESULT_CHARS = 600;
/** Max. Länge einer Zusammenfassung. */
const MAX_SUMMARY_CHARS = 220;

export interface CompactionOptions {
  /** Kontextfenster in Tokens (0 = unbekannt, dann passiert nur die Basis-Diät). */
  contextWindow: number;
  /** Schwelle 0–1 (Default 0.5). */
  threshold?: number;
  /** Geschützte letzte Turn-Gruppen (Default 2). */
  keepTurns?: number;
}

export interface CompactionResult {
  messages: ModelMessage[];
  /** Wurde die Schwelle überschritten und zusammengefasst? */
  triggered: boolean;
  before: number;
  after: number;
  /** Anzahl zusammengefasster Tool-Ausgaben. */
  compacted: number;
}

interface ToolCallInfo {
  toolName: string;
  input: unknown;
}

/** toolCallId → Toolname + Input aus den Assistant-Nachrichten. */
function toolCallMap(messages: readonly ModelMessage[]): Map<string, ToolCallInfo> {
  const map = new Map<string, ToolCallInfo>();
  for (const message of messages) {
    if (message.role !== "assistant" || typeof message.content === "string") continue;
    for (const part of message.content) {
      if (part.type === "tool-call") map.set(part.toolCallId, { toolName: part.toolName, input: part.input });
    }
  }
  return map;
}

function oneLine(text: string, max = 72): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function inputString(input: unknown, key: string): string | undefined {
  if (!input || typeof input !== "object") return undefined;
  const value = (input as Record<string, unknown>)[key];
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : undefined;
}

function inputNumber(input: unknown, key: string): number | undefined {
  if (!input || typeof input !== "object") return undefined;
  const value = (input as Record<string, unknown>)[key];
  return typeof value === "number" ? value : undefined;
}

/** Kurzes Thema einer gelesenen Datei: Imports, Titel oder erste inhaltliche Zeile. */
export function topicOfFileContent(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\d+\s+/, "").trim())
    .filter(Boolean);
  const imports = lines
    .filter((line) => /^import\b/.test(line))
    .slice(0, 2)
    .map((line) => /from\s+["']([^"']+)["']/.exec(line)?.[1]?.split("/").pop() ?? "")
    .filter(Boolean);
  if (imports.length > 0) return `Imports ${imports.join(", ")}`;
  const first = lines[0] ?? "";
  if (/^(#|\/\/)/.test(first)) return oneLine(first.replace(/^[#/\s]+/, ""), 56);
  return oneLine(first, 56);
}

/** Anzahl numerierter Zeilen in einer readFile-Ausgabe. */
function numberedLineCount(text: string): number {
  return text.split(/\r?\n/).filter((line) => /^\s*\d+\s{2}/.test(line)).length;
}

/** Eine Tool-Ausgabe als 1–2-Zeilen-Zusammenfassung (null = unverändert lassen). */
export function summarizeToolOutput(
  toolName: string,
  input: unknown,
  value: string,
): string | null {
  const chars = value.length;
  switch (toolName) {
    case "readFile": {
      const path = inputString(input, "path") ?? "Datei";
      const start = inputNumber(input, "startLine") ?? inputNumber(input, "offset") ?? 1;
      const count = numberedLineCount(value);
      const end = inputNumber(input, "endLine") ?? (count > 0 ? start + count - 1 : start);
      return `[Bereits gelesen: ${path} Zeilen ${start}–${end} -> ${topicOfFileContent(value)}]`;
    }
    case "searchCode": {
      const pattern = inputString(input, "pattern") ?? "Suche";
      const hits = value.split(/\r?\n/).filter((line) => /:\d+:/.test(line)).length;
      return `[Suche: ${oneLine(pattern, 40)} -> ${hits} Treffer]`;
    }
    case "runCommand": {
      const command = inputString(input, "command") ?? "Befehl";
      const exit = /Exit-Code:\s*(\d+)/.exec(value)?.[1] ?? "?";
      const lines = value.split(/\r?\n/).length;
      return `[Befehl: ${oneLine(command, 52)} -> Exit ${exit} · ${lines} Zeilen Ausgabe]`;
    }
    case "gitInfo": {
      const command = inputString(input, "command") ?? "git";
      return `[Git ${command}: ${value.split(/\r?\n/).length} Zeilen – Details bei Bedarf neu abrufen]`;
    }
    case "writeFile":
      return `[Bearbeitet: ${inputString(input, "path") ?? "Datei"}]`;
    case "deleteFile":
      return `[Gelöscht: ${inputString(input, "path") ?? "Datei"}]`;
    case "updatePlan":
      // Die aktive Task-Liste bleibt unberührt.
      return null;
    default:
      return chars > KEEP_TOOL_RESULT_CHARS ? `[Tool ${toolName}: ${chars} Zeichen gekürzt]` : null;
  }
}

/** Text einer Tool-Result-Part – für die Größenprüfung. */
function outputText(output: { type: string; value?: unknown }): string | null {
  if (output.type === "text" || output.type === "error-text") return typeof output.value === "string" ? output.value : null;
  if (output.type === "json" || output.type === "error-json") return JSON.stringify(output.value);
  return null;
}

/** Findet die letzte Task-Liste aus updatePlan-Aufrufen (für Re-Injection). */
export function latestPlanLines(messages: readonly ModelMessage[]): { index: number; lines: string[] } | null {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role !== "assistant" || typeof message.content === "string") continue;
    for (const part of message.content) {
      if (part.type !== "tool-call" || part.toolName !== "updatePlan") continue;
      const input = part.input as { tasks?: Array<{ title?: unknown; status?: unknown } | string> } | undefined;
      const tasks = input?.tasks ?? [];
      const lines = tasks
        .map((task, position) => {
          const title = typeof task === "string" ? task : typeof task.title === "string" ? task.title : "";
          const status = typeof task === "object" && task !== null && typeof task.status === "string" ? task.status : "";
          const marker = status === "done" ? "✓" : status === "active" ? "▸" : "•";
          return title ? `${marker} ${position + 1}. ${title}` : "";
        })
        .filter(Boolean);
      if (lines.length > 0) return { index, lines };
    }
  }
  return null;
}

/** Turn-Gruppen (jede User-Nachricht beginnt eine) – wie in compress.ts. */
function turnStartIndices(messages: readonly ModelMessage[]): number[] {
  const starts: number[] = [];
  messages.forEach((message, index) => {
    if (message.role === "user") starts.push(index);
  });
  return starts;
}

/**
 * Fasst ältere Tool-Ausgaben zusammen, wenn der Verlauf über der Schwelle
 * liegt. Danach – falls immer noch zu voll – werden ganze alte Turns über
 * compressMessages verdichtet. Aktive Task-Liste wird bei Bedarf re-injiziert.
 */
export function compactContext(
  messages: readonly ModelMessage[],
  options: CompactionOptions,
): CompactionResult {
  const threshold = options.threshold && options.threshold > 0 ? options.threshold : DEFAULT_COMPACT_THRESHOLD;
  const keepTurns = Math.max(1, options.keepTurns ?? DEFAULT_KEEP_TURNS);
  const before = estimateMessageTokens(messages);
  const limit = options.contextWindow > 0 ? options.contextWindow * threshold : Number.POSITIVE_INFINITY;

  const calls = toolCallMap(messages);
  const starts = turnStartIndices(messages);
  const keepFrom = starts.length > keepTurns ? starts[starts.length - keepTurns] : 0;
  let compacted = 0;

  // Stufe 1 (immer, nicht erst an der Schwelle): ältere Tool-Ausgaben auf
  // 1-Zeilen-Zusammenfassungen kürzen – riesige Datei-Inhalte sollen nicht
  // über Dutzende Runden im Prompt mitgeschleppt werden.
  let next: ModelMessage[] = messages.map((message, index) => {
    if (index >= keepFrom) return message;
    if (message.role === "assistant" && typeof message.content !== "string") {
      // Altes Reasoning zählt nur Tokens – raus damit.
      const content = message.content.filter((part) => part.type !== "reasoning" && part.type !== "reasoning-file");
      return content.length === message.content.length ? message : { ...message, content };
    }
    if (message.role !== "tool" || typeof message.content === "string") return message;
    const content = message.content.map((part) => {
      if (part.type !== "tool-result") return part;
      const text = outputText(part.output);
      if (text === null || text.length <= KEEP_TOOL_RESULT_CHARS) return part;
      const call = calls.get(part.toolCallId);
      const summary = summarizeToolOutput(call?.toolName ?? part.toolName, call?.input, text);
      if (!summary) return part;
      compacted++;
      return {
        ...part,
        output: { type: "text" as const, value: summary.slice(0, MAX_SUMMARY_CHARS) },
      };
    });
    return { ...message, content };
  });

  let after = estimateMessageTokens(next);
  if (after < limit) {
    return { messages: next, triggered: compacted > 0, before, after, compacted };
  }

  // Plan merken: falls die Turn-Kompression ihn gleich wegwirft, wieder einsetzen.
  const plan = latestPlanLines(messages);
  if (options.contextWindow > 0 && after >= options.contextWindow * threshold) {
    const compressed = compressMessages(next, options.contextWindow, threshold, Math.max(0.35, threshold - 0.2));
    if (compressed.result) {
      next = compressed.messages;
      // Aktive Task-Liste bleibt erhalten, auch wenn ihr Turn gefallen ist.
      if (plan && plan.index < keepFrom) {
        next = [
          next[0],
          { role: "user", content: `[Aktive Task-Liste]\n${plan.lines.join("\n")}` },
          ...next.slice(1),
        ];
      }
      after = estimateMessageTokens(next);
    }
  }

  return { messages: next, triggered: compacted > 0 || after < before, before, after, compacted };
}
