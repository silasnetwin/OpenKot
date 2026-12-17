import type { LanguageModel, ModelMessage, ToolSet } from "ai";
import { runAgentTurn } from "./engine.js";
import { createAgentTools, type ToolRuntime } from "./tools.js";
import { baseSystemPrompt } from "./system.js";
import { isAbortError } from "./errors.js";

/**
 * Sub-Agents: isolierte Worker mit eigenem Verlauf, eigenem Step-Limit und
 * derselben Bestätigungs-Queue wie der Haupt-Agent. Der Haupt-Chat bekommt nur
 * das kompakte Endergebnis plus geänderte Dateien zurück.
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
  onEvent?: (event: SubAgentEvent) => void;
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
 * Toolset je Rolle: research strikt read-only, reviewer ohne Schreibzugriff,
 * coder/general voll, mcp/blender mit den MCP-Tools.
 */
export function toolsForRole(role: SubAgentRole, runtime: ToolRuntime, mcpTools: ToolSet = {}): ToolSet {
  const tools = createAgentTools("full", runtime);
  if (role === "research") {
    for (const name of ["writeFile", "deleteFile", "runCommand", "remember", "updateContext"]) delete tools[name];
  } else if (role === "reviewer") {
    delete tools.writeFile;
    delete tools.deleteFile;
  }

  if (role === "mcp" || role === "general") Object.assign(tools, mcpTools);
  else if (role === "blender") {
    // Blender-Rolle: bevorzugt die blender-Tools, sonst alle MCP-Tools.
    const blenderTools = Object.fromEntries(
      Object.entries(mcpTools).filter(([name]) => name.toLowerCase().startsWith("mcp_blender")),
    );
    Object.assign(tools, Object.keys(blenderTools).length > 0 ? blenderTools : mcpTools);
  }
  return tools;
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
  const { id, role, task, model, cwd, runtime, mcpTools, signal, onEvent } = options;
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
    onFileWrite: (path, before) => {
      changed.add(path);
      runtime.onFileWrite?.(path, before);
    },
  };
  const tools = toolsForRole(role, subRuntime, mcpTools);
  // Keine Verschachtelung: ein Sub-Agent startet keine weiteren Sub-Agents.
  delete tools.spawnSubAgent;
  const messages: ModelMessage[] = [{ role: "user", content: task }];
  const system = `${baseSystemPrompt(cwd)}

<sub-agent rolle="${role}">
Du läufst als isolierter Sub-Agent des Haupt-Agenten – ohne dessen Chat-Verlauf.
${ROLE_INSTRUCTIONS[role]}
Arbeite selbstständig mit max. ${maxSteps} Tool-Steps. Antworte am Ende kompakt mit:
- Ergebnis/Zusammenfassung (was ist jetzt anders?)
- geänderten Dateien
- offenen Punkten
Keine langen Code-Dumps – der Haupt-Agent bekommt nur dein Endergebnis.
</sub-agent>`;

  try {
    const result = await runAgentTurn({
      model,
      system,
      messages,
      tools,
      maxSteps,
      abortSignal: controller.signal,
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

/** Kompaktes, strukturiertes Endergebnis für den Haupt-Agenten. */
export function formatSubAgentResult(result: SubAgentResult): string {
  const status = result.ok ? "ok" : result.aborted ? "abgebrochen" : "fehler";
  const seconds = (result.durationMs / 1000).toFixed(1);
  const lines = [
    `<sub-agent ergebnis="${status}" rolle="${result.role}" dauer="${seconds}s" tools="${result.toolCalls}">`,
    `Aufgabe: ${result.task}`,
    `Ergebnis:\n${result.summary}`,
  ];
  lines.push(
    result.changedFiles.length > 0
      ? `Geänderte Dateien:\n${result.changedFiles.map((file) => `- ${file}`).join("\n")}`
      : "Geänderte Dateien: keine",
  );
  lines.push("</sub-agent>");
  return lines.join("\n");
}
