import type { LanguageModel, ModelMessage, ToolSet } from "ai";
import { runAgentTurn } from "./engine.js";
import { createEditFileGuard } from "./editGuard.js";
import { createAgentTools, type ToolRuntime } from "./tools.js";
import { withOllamaSettings } from "./ollamaProvider.js";
import { isAbortError } from "./errors.js";

/**
 * Sub-Agents: isolierte Worker mit eigenem Verlauf, eigenem Step-Limit und
 * derselben Bestätigungs-Queue wie der Haupt-Agent. Der Haupt-Chat bekommt nur
 * das kompakte Endergebnis plus geänderte Dateien zurück.
 *
 * Wichtig für kleine lokale Modelle: Der Sub-Agent sieht NIE den Haupt-Verlauf,
 * bekommt einen minimalen System-Prompt, nur rollenrelevante Tools und ein
 * kleines Kontextfenster – sonst bricht die Geschwindigkeit ein.
 */

export const SUB_AGENT_ROLES = ["research", "coder", "reviewer", "blender", "mcp", "general"] as const;
export type SubAgentRole = (typeof SUB_AGENT_ROLES)[number];

export function isSubAgentRole(value: string): value is SubAgentRole {
  return (SUB_AGENT_ROLES as readonly string[]).includes(value);
}

export interface SubAgentRun {
  id: number;
  role: SubAgentRole;
  task: string;
  status: "running" | "done" | "error" | "aborted";
  /** Aktuell laufendes Tool (null = denkt nach). */
  tool: string | null;
  startedAt: number;
  endedAt?: number;
  changedFiles: string[];
  toolCalls: number;
}

export type SubAgentEvent =
  | { type: "start"; run: SubAgentRun }
  | { type: "tool"; id: number; tool: string }
  | { type: "tool-end"; id: number }
  | { type: "done"; run: SubAgentRun; result: SubAgentResult }
  | { type: "error"; run: SubAgentRun; message: string };

export interface SubAgentResult {
  ok: boolean;
  role: SubAgentRole;
  task: string;
  summary: string;
  changedFiles: string[];
  toolCalls: number;
  durationMs: number;
  aborted?: boolean;
}

export interface SubAgentOptions {
  id: number;
  role: SubAgentRole;
  task: string;
  model: LanguageModel;
  cwd: string;
  /** Geteilte Runtime des Tabs: gleiche Confirm-Queue, gleiches Journal. */
  runtime: ToolRuntime;
  mcpTools?: ToolSet;
  signal?: AbortSignal;
  maxSteps?: number;
  /** Kontextfenster des Modells für die Step-Diät (0 = kein Limit). */
  contextWindow?: number;
  /** Provider-Retries (0 = nie, z. B. Ollama bei VRAM-Fehlern). */
  maxRetries?: number;
  onEvent?: (event: SubAgentEvent) => void;
}

/**
 * Begrenzt parallele Sub-Agenten. Cloud-Provider wie Groq mögen keine
 * gleichzeitigen Requests (429 für alle) – dort wird seriell gearbeitet,
 * lokal dürfen mehrere Worker parallel laufen. Die Grenze darf sich zur
 * Laufzeit ändern (Modellwechsel).
 */
export interface SubAgentGate {
  run<T>(task: () => Promise<T>): Promise<T>;
}

export function createSubAgentGate(limit: number | (() => number) = 1): SubAgentGate {
  const cap = (): number => Math.max(1, typeof limit === "function" ? limit() : limit);
  let active = 0;
  const waiting: Array<() => void> = [];
  const acquire = (): Promise<void> =>
    new Promise((resolve) => {
      if (active < cap()) {
        active++;
        resolve();
      } else {
        waiting.push(() => {
          active++;
          resolve();
        });
      }
    });
  const release = (): void => {
    active--;
    waiting.shift()?.();
  };
  return {
    async run<T>(task: () => Promise<T>): Promise<T> {
      await acquire();
      try {
        return await task();
      } finally {
        release();
      }
    },
  };
}

const ROLE_INSTRUCTIONS: Record<SubAgentRole, string> = {
  research:
    "Du bist ein Research-Sub-Agent und arbeitest read-only: durchsuche das Repo, lies Dateien und fasse Funde mit konkreten Pfaden zusammen. Ändere nichts.",
  coder:
    "Du bist ein Coder-Sub-Agent: implementiere die Aufgabe vollständig, prüfe deine Änderungen und halte Diffs klein. Schreibende Tools brauchen die Bestätigung des Users.",
  reviewer:
    "Du bist ein Reviewer-Sub-Agent: prüfe Diffs, Bugs, Tests und Risiken. Du darfst Builds/Tests ausführen (Bestätigung nötig), aber keine Dateien ändern.",
  blender:
    "Du bist ein MCP-Sub-Agent für Blender/MCP: nutze die MCP-Tools des verbundenen Servers für die Aufgabe und beschreibe knapp, was du getan hast.",
  mcp:
    "Du bist ein MCP-Sub-Agent: nutze die verbundenen MCP-Server für die Aufgabe. Externe Aufrufe brauchen die Bestätigung des Users.",
  general:
    "Du bist ein General-Sub-Agent: erfülle die Aufgabe mit den verfügbaren Tools und liefere ein kompaktes Ergebnis.",
};

/**
 * Toolset je Rolle – strikt whitelisted statt „alles, dann löschen“.
 * blender/mcp bekommen AUSSCHLIESSLICH MCP-Tools: bei 9B-Modellen spart das
 * tausende Schema-Tokens pro Step (kein readFile/writeFile/searchCode/…).
 * spawnSubAgent ist in keiner Rolle enthalten – Sub-Agents spawnen nie weiter.
 */
const ROLE_TOOL_NAMES: Record<SubAgentRole, readonly string[]> = {
  research: ["readFile", "searchCode", "gitInfo"],
  coder: ["readFile", "writeFile", "deleteFile", "searchCode", "gitInfo", "runCommand"],
  reviewer: ["readFile", "searchCode", "gitInfo", "runCommand"],
  blender: [],
  mcp: [],
  general: ["readFile", "writeFile", "deleteFile", "searchCode", "gitInfo", "runCommand"],
};

export function toolsForRole(role: SubAgentRole, runtime: ToolRuntime, mcpTools: ToolSet = {}): ToolSet {
  const all = createAgentTools("full", runtime);
  const tools: ToolSet = {};
  for (const name of ROLE_TOOL_NAMES[role]) {
    if (all[name]) tools[name] = all[name];
  }
  if (role === "mcp" || role === "general") {
    Object.assign(tools, mcpTools);
  } else if (role === "blender") {
    // Blender-Rolle: bevorzugt die blender-Tools, sonst alle MCP-Tools.
    const blenderTools = Object.fromEntries(
      Object.entries(mcpTools).filter(([name]) => name.toLowerCase().startsWith("mcp_blender")),
    );
    Object.assign(tools, Object.keys(blenderTools).length > 0 ? blenderTools : mcpTools);
  }
  delete tools.spawnSubAgent;
  return tools;
}

/** Ultra-kompakter System-Prompt (~300–500 Tokens statt voller Haupt-Prompt). */
export function subAgentSystemPrompt(role: SubAgentRole, cwd: string, maxSteps: number): string {
  const mcpOnly = role === "blender" || role === "mcp";
  return [
    `Du bist openKot Sub-Agent [${role}] im Ordner ${cwd}.`,
    ROLE_INSTRUCTIONS[role],
    "Regeln:",
    "- Antworte auf Deutsch, per Du, ohne Emojis; keine langen Erklärungen oder Code-Dumps.",
    "- Thinking ist AUS: plane höchstens einen Satz, dann handle direkt – keine Selbstprüfungs-Schleifen.",
    mcpOnly
      ? "- Wenn keine MCP-Tools verbunden sind, sage das kurz und verweise auf /mcp."
      : "- Wenn die Aufgabe Dateien oder Code betrifft: erst suchen (searchCode) oder lesen (readFile) – Dateipfade nie raten.",
    `- Maximal ${maxSteps} Tool-Steps; wiederhole fehlgeschlagene Aufrufe nicht blind.`,
    "Ergebnis am Ende kompakt: was ist jetzt anders, geänderte Dateien, offene Punkte. Belege Pfade mit tatsächlich gelesenen Dateien.",
  ].join("\n");
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function taskTitle(task: string): string {
  const first = task.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? "Sub-Agent";
  return first.length > 80 ? `${first.slice(0, 79)}…` : first;
}

export { taskTitle };

/** Startet einen isolierten Sub-Agenten und liefert dessen kompaktes Ergebnis. */
export async function runSubAgent(options: SubAgentOptions): Promise<SubAgentResult> {
  const { id, role, task, model, cwd, runtime, mcpTools, signal, contextWindow, onEvent } = options;
  const startedAt = Date.now();
  const maxSteps = Math.max(3, Math.min(20, options.maxSteps ?? 12));
  const run: SubAgentRun = {
    id,
    role,
    task,
    status: "running",
    tool: null,
    startedAt,
    changedFiles: [],
    toolCalls: 0,
  };
  onEvent?.({ type: "start", run: { ...run } });

  // Abbruch des Haupt-Turns (Esc/Ctrl+C) reicht sofort an alle Worker weiter.
  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) controller.abort();

  const changed = new Set<string>();
  const subRuntime: ToolRuntime = {
    ...runtime,
    // Eigene Bremse pro Sub-Agent-Lauf statt der des Haupt-Turns.
    editGuard: createEditFileGuard(),
    onFileWrite: (path, before) => {
      changed.add(path);
      runtime.onFileWrite?.(path, before);
    },
  };
  const tools = toolsForRole(role, subRuntime, mcpTools);
  // Isoliert: genau EINE User-Nachricht – der Haupt-Chat-Verlauf wird nie übergeben.
  const messages: ModelMessage[] = [{ role: "user", content: task }];
  const system = subAgentSystemPrompt(role, cwd, maxSteps);
  // num_ctx 8192 + Thinking aus: KV-Cache bleibt im VRAM statt im System-RAM.
  const subModel = withOllamaSettings(model, { numCtx: 8192, think: false });

  try {
    const result = await runAgentTurn({
      model: subModel,
      system,
      messages,
      tools,
      maxSteps,
      abortSignal: controller.signal,
      contextWindow,
      maxRetries: options.maxRetries,
      onEvent: (event) => {
        if (event.type === "tool-start") {
          run.tool = event.name;
          run.toolCalls++;
          onEvent?.({ type: "tool", id, tool: event.name });
        } else if (event.type === "tool-end") {
          run.tool = null;
          onEvent?.({ type: "tool-end", id });
        }
      },
    });
    const durationMs = Date.now() - startedAt;
    const finished: SubAgentRun = {
      ...run,
      status: "done",
      tool: null,
      endedAt: Date.now(),
      changedFiles: [...changed],
    };
    const subResult: SubAgentResult = {
      ok: true,
      role,
      task,
      summary: result.text.trim() || "(keine Antwort)",
      changedFiles: [...changed],
      toolCalls: run.toolCalls,
      durationMs,
    };
    onEvent?.({ type: "done", run: finished, result: subResult });
    return subResult;
  } catch (error) {
    const aborted = controller.signal.aborted || isAbortError(error);
    const finished: SubAgentRun = {
      ...run,
      status: aborted ? "aborted" : "error",
      tool: null,
      endedAt: Date.now(),
      changedFiles: [...changed],
    };
    const message = aborted ? "abgebrochen" : errorText(error);
    onEvent?.({ type: "error", run: finished, message });
    return {
      ok: false,
      role,
      task,
      summary: aborted ? "Sub-Agent abgebrochen." : `Fehler: ${message}`,
      changedFiles: [...changed],
      toolCalls: run.toolCalls,
      durationMs: Date.now() - startedAt,
      aborted,
    };
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

/** Kompaktes, strukturiertes Endergebnis für den Haupt-Agenten (gekappt). */
export function formatSubAgentResult(result: SubAgentResult): string {
  const status = result.ok ? "ok" : result.aborted ? "abgebrochen" : "fehler";
  const seconds = (result.durationMs / 1000).toFixed(1);
  const MAX_SUMMARY_CHARS = 4000;
  const summary =
    result.summary.length > MAX_SUMMARY_CHARS ? `${result.summary.slice(0, MAX_SUMMARY_CHARS)}…` : result.summary;
  const lines = [
    `<sub-agent ergebnis="${status}" rolle="${result.role}" dauer="${seconds}s" tools="${result.toolCalls}">`,
    `Aufgabe: ${result.task}`,
    `Ergebnis:\n${summary}`,
  ];
  lines.push(
    result.changedFiles.length > 0
      ? `Geänderte Dateien:\n${result.changedFiles.map((file) => `- ${file}`).join("\n")}`
      : "Geänderte Dateien: keine",
  );
  lines.push("</sub-agent>");
  return lines.join("\n");
}
