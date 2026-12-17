import { isStepCount, streamText, type LanguageModel, type ModelMessage, type ToolSet } from "ai";
import { compressMessages, type CompressionResult } from "./compress.js";
import { describeAgentError, isAbortError } from "./errors.js";
import type { AgentEvent } from "./events.js";
import { repairJsonToolCall } from "./toolRepair.js";

export interface TurnOptions {
  model: LanguageModel;
  system: string;
  messages: ModelMessage[];
  tools?: ToolSet;
  maxSteps?: number;
  onEvent?: (event: AgentEvent) => void;
  abortSignal?: AbortSignal;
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

/**
 * Ein Agent-Turn: ReAct-Loop über streamText – Modell denkt, ruft Tools auf,
 * bekommt Ergebnisse und antwortet am Ende. Events werden live gemeldet.
 */
export async function runAgentTurn(options: TurnOptions): Promise<TurnResult> {
  const { model, system, messages, tools, maxSteps = 15, onEvent, abortSignal } = options;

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
}

/** Zustandsbehaftete Unterhaltung: Verlauf, Undo, Clear. */
export class AgentSession {
  private messages: ModelMessage[] = [];
  private undoStack: ModelMessage[][] = [];

  constructor(private readonly options: AgentSessionOptions) {}

  get history(): readonly ModelMessage[] {
    return this.messages;
  }

  async runTurn(input: string, turnOptions: RunTurnOptions = {}): Promise<string> {
    this.undoStack.push([...this.messages]);
    this.messages.push({ role: "user", content: input });

    try {
      const result = await runAgentTurn({
        model: this.options.model,
        system: this.options.system,
        tools: this.options.tools,
        maxSteps: this.options.maxSteps,
        onEvent: turnOptions.onEvent ?? this.options.onEvent,
        abortSignal: turnOptions.abortSignal,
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

  /** Wechselt das Modell (z. B. via /model), ohne den Verlauf zu verlieren. */
  setModel(model: LanguageModel): void {
    this.options.model = model;
  }
}
