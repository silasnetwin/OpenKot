import {
  generateText,
  isStepCount,
  streamText,
  type Experimental_Steering,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
  type UserContent,
} from "ai";
import { compressMessages, estimateMessageTokens, type CompressionResult } from "./compress.js";
import { describeAgentError, isAbortError } from "./errors.js";
import type { AgentEvent } from "./events.js";
import { repairJsonToolCall } from "./toolRepair.js";
import { selectMcpToolsForPrompt } from "./toolBudget.js";

export interface TurnOptions {
  model: LanguageModel;
  system: string;
  messages: ModelMessage[];
  tools?: ToolSet;
  maxSteps?: number;
  onEvent?: (event: AgentEvent) => void;
  abortSignal?: AbortSignal;
  /** Native Steering: User-Nachrichten werden am nächsten Step-Ende injiziert. */
  steering?: Experimental_Steering;
}

export interface TurnResult {
  /** Der sichtbare Text der Antwort (über alle Schritte). */
  text: string;
  /** Assistant-/Tool-Nachrichten, die in den Verlauf gehören. */
  responseMessages: ModelMessage[];
}

/** Kurzer, verständlicher Fehler aus einem fehlgeschlagenen Turn – ohne Node-Stacktrace. */
export class AgentRequestError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AgentRequestError";
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Nur den Text einer User-Nachricht – für die Tool-Auswahl (Medien-Parts zählen nicht). */
function contentText(input: string | UserContent): string {
  if (typeof input === "string") return input;
  return input
    .map((part) => {
      const record = part as { text?: unknown };
      return typeof record.text === "string" ? record.text : "";
    })
    .join(" ");
}

/**
 * Ein Agent-Turn: ReAct-Loop über streamText – Modell denkt, ruft Tools auf,
 * bekommt Ergebnisse und antwortet am Ende. Events werden live gemeldet.
 */
export async function runAgentTurn(options: TurnOptions): Promise<TurnResult> {
  const { model, system, messages, tools, maxSteps = 15, onEvent, abortSignal, steering } = options;

  let text = "";
  let streamError: unknown;
  let hasStreamError = false;
  const result = streamText({
    model,
    system,
    messages,
    tools,
    stopWhen: isStepCount(maxSteps),
    abortSignal,
    experimental_steering: steering,
    // JSON-Tool-Call-Fallback: kaputte Argumente oder halluzinierte Toolnamen retten.
    repairToolCall: async ({ toolCall, tools: available }) =>
      repairJsonToolCall({ toolCall, tools: available }) as typeof toolCall | null,
    // Fehler sammeln wir selbst ein – das SDK soll keinen langen Stacktrace loggen.
    onError: ({ error }) => {
      streamError = error;
      hasStreamError = true;
    },
  });

  try {
    for await (const part of result.stream) {
      switch (part.type) {
        case "text-delta":
          text += part.text;
          onEvent?.({ type: "text", text: part.text });
          break;
        case "tool-call":
          onEvent?.({ type: "tool-start", name: part.toolName, input: part.input });
          break;
        case "tool-result":
          onEvent?.({ type: "tool-end", name: part.toolName, ok: true });
          break;
        case "tool-error":
          onEvent?.({ type: "tool-end", name: part.toolName, ok: false });
          onEvent?.({ type: "error", message: `${part.toolName}: ${errorMessage(part.error)}` });
          break;
        case "finish-step":
          // Echte Token-Zahlen für die Live-Statistik (Kontext, Kosten, Speed).
          onEvent?.({
            type: "usage",
            inputTokens: part.usage.inputTokens,
            outputTokens: part.usage.outputTokens,
            totalTokens: part.usage.totalTokens,
          });
          break;
        case "abort": {
          const abort = new Error(part.reason ?? "abgebrochen");
          abort.name = "AbortError";
          throw abort;
        }
        case "error":
          // Nicht sofort ausgeben – unten einmal, kurz und verständlich.
          streamError = part.error;
          hasStreamError = true;
          break;
        default:
          break;
      }
    }

    // `steps` wirft bei Stream-Fehlern nur ein generisches "No output generated" –
    // die eigentliche Ursache steckt im Stream, die zeigen wir lieber.
    let steps;
    try {
      steps = await result.steps;
    } catch (stepsError) {
      throw hasStreamError ? streamError : stepsError;
    }
    if (hasStreamError) throw streamError;
    const responseMessages = steps.flatMap((step) => step.response.messages);
    return { text, responseMessages };
  } catch (error) {
    // Ctrl+C & Co. unverändert weiterreichen – die TUI erklärt das selbst.
    if (isAbortError(error)) throw error;
    // Statt langem AI-SDK-/Node-Fehler nur eine kurze, verständliche Meldung.
    throw new AgentRequestError(describeAgentError(error), { cause: error });
  }
}

/**
 * Ersetzt binäre Bild-/Datei-Parts durch kurze Text-Platzhalter. Wird nach
 * jedem Turn und beim Persistieren genutzt, damit Base64 nie in Session-JSON
 * oder dauerhaft im RAM landet.
 */
export function stripBinaryContent(messages: readonly ModelMessage[]): ModelMessage[] {
  return messages.map((message) => {
    if (!Array.isArray(message.content)) return message;
    const content = message.content.map((part) => {
      if (part && typeof part === "object" && (part.type === "image" || part.type === "file")) {
        const filename = "filename" in part && part.filename ? `: ${part.filename}` : "";
        return { type: "text" as const, text: `[Medien-Anhang${filename} – auf der Platte gespeichert]` };
      }
      return part;
    });
    return { ...message, content } as ModelMessage;
  });
}

export interface AgentSessionOptions {
  model: LanguageModel;
  system: string;
  tools?: ToolSet;
  maxSteps?: number;
  onEvent?: (event: AgentEvent) => void;
}

export interface RunTurnOptions {
  onEvent?: (event: AgentEvent) => void;
  abortSignal?: AbortSignal;
  steering?: Experimental_Steering;
}

/** Zustandsbehaftete Unterhaltung: Verlauf, Undo, Clear. */
export class AgentSession {
  private messages: ModelMessage[] = [];
  private undoStack: ModelMessage[][] = [];
  /** Zusätzliche Tools (z. B. MCP), die pro Turn dazugemischt werden. */
  private extraTools: ToolSet = {};
  /** Bei vielen MCP-Tools nur die zur Nachricht passenden Server mitschicken. */
  private extraToolsLazy = false;

  constructor(private readonly options: AgentSessionOptions) {}

  get history(): readonly ModelMessage[] {
    return this.messages;
  }

  async runTurn(input: string | UserContent, turnOptions: RunTurnOptions = {}): Promise<string> {
    this.undoStack.push([...this.messages]);
    this.messages.push({ role: "user", content: input });

    try {
      const result = await runAgentTurn({
        model: this.options.model,
        system: this.options.system,
        tools: this.toolsForTurn(input),
        maxSteps: this.options.maxSteps,
        onEvent: turnOptions.onEvent ?? this.options.onEvent,
        abortSignal: turnOptions.abortSignal,
        steering: turnOptions.steering,
        messages: this.messages,
      });
      this.messages.push(...result.responseMessages);
      return result.text;
    } catch (error) {
      // Abgebrochene/fehlgeschlagene Turns hinterlassen keinen halben Verlauf.
      this.messages.pop();
      this.undoStack.pop();
      throw error;
    }
  }

  /** Nimmt den letzten Austausch zurück. */
  undo(): boolean {
    const previous = this.undoStack.pop();
    if (!previous) return false;
    this.messages = previous;
    return true;
  }

  clear(): void {
    this.messages = [];
    this.undoStack = [];
  }

  /** Schneidet den Verlauf auf die ersten `length` Nachrichten zurück (Edit/Löschen alter Turns). */
  truncate(length: number): void {
    this.messages = this.messages.slice(0, Math.max(0, length));
    this.undoStack = [];
  }

  /** Lädt einen gespeicherten Verlauf (aus ~/.config/openkot/sessions/). */
  restore(messages: ModelMessage[]): void {
    this.messages = [...messages];
    this.undoStack = [];
  }

  /**
   * Komprimiert alte Turns, wenn der Verlauf 80 % des Kontextfensters erreicht
   * hat – Tool-Calls und Ergebnisse bleiben dabei paarweise zusammen.
   */
  compressHistory(maxContextTokens: number): CompressionResult | null {
    const { messages, result } = compressMessages(this.messages, maxContextTokens);
    if (result) this.messages = messages;
    return result;
  }

  /**
   * /compact: fasst den bisherigen Verlauf mit dem Modell zu einem dichten
   * Kontext-Block zusammen (Entscheidungen, Dateien, offene Aufgaben bleiben)
   * und behält die letzte Turn-Gruppe unverändert.
   */
  async compact(): Promise<CompressionResult | null> {
    const before = estimateMessageTokens(this.messages);
    if (this.messages.length < 3 || before < 1200) return null;

    const transcript = this.messages
      .map((message) => {
        const content = typeof message.content === "string" ? message.content : JSON.stringify(message.content);
        return `${message.role.toUpperCase()}: ${content}`;
      })
      .join("\n\n");
    const capped =
      transcript.length > 48_000
        ? `${transcript.slice(0, 24_000)}\n… (Mitte gekürzt)\n${transcript.slice(-24_000)}`
        : transcript;

    const summary = await generateText({
      model: this.options.model,
      system:
        "Du komprimierst einen Coding-Chat-Verlauf für ein Sprachmodell. Bewahre ALLE Fakten, Entscheidungen, Dateipfade, Fehlermeldungen, offenen Aufgaben und den aktuellen Stand. Keine Floskeln, keine Einleitung.",
      prompt: `Fasse den folgenden Verlauf als dichten Kontext-Block zusammen (max. ~400 Wörter). Er soll den Verlauf vollständig ersetzen können:\n\n${capped}`,
      maxOutputTokens: 1500,
    });
    const summaryText = summary.text.trim();
    if (!summaryText) return null;

    // Die letzte Turn-Gruppe bleibt frisch – Gruppen beginnen bei User-Nachrichten.
    const groupStarts: number[] = [];
    this.messages.forEach((message, index) => {
      if (message.role === "user") groupStarts.push(index);
    });
    const keepFrom = groupStarts.length > 1 ? groupStarts[groupStarts.length - 1] : this.messages.length;
    const kept = this.messages.slice(keepFrom);
    const removed = this.messages.length - kept.length;
    const next: ModelMessage[] = [
      {
        role: "user",
        content: `[Kontext komprimiert] Zusammenfassung des bisherigen Verlaufs:\n${summaryText}`,
      },
      ...kept,
    ];
    this.messages = next;
    this.undoStack = [];
    return {
      removed,
      turns: Math.max(1, groupStarts.filter((start) => start < keepFrom).length),
      before,
      after: estimateMessageTokens(next),
    };
  }

  /** Wechselt das Modell (z. B. via /model), ohne den Verlauf zu verlieren. */
  setModel(model: LanguageModel): void {
    this.options.model = model;
  }

  /** Erneuert den System-Prompt (z. B. frisches CONTEXT.md vor jedem Turn). */
  setSystem(system: string): void {
    this.options.system = system;
  }

  /** Entfernt binäre Medien-Parts aus dem Verlauf (nach dem Turn/beim Speichern). */
  stripMediaParts(): void {
    this.messages = stripBinaryContent(this.messages);
  }

  /** Hängt zusätzliche Tools (MCP) an – ersetzt das vorherige Extra-Set. */
  setExtraTools(tools: ToolSet, options: { lazy?: boolean } = {}): void {
    this.extraTools = tools;
    this.extraToolsLazy = options.lazy ?? false;
  }

  /** Basis-Tools plus MCP – im Lazy-Modus nur die Server, die zum Prompt passen. */
  private toolsForTurn(input: string | UserContent): ToolSet {
    const extra = this.extraToolsLazy
      ? selectMcpToolsForPrompt(this.extraTools, contentText(input))
      : this.extraTools;
    return { ...this.options.tools, ...extra };
  }
}
