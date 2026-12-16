import { isStepCount, streamText, type LanguageModel, type ModelMessage, type ToolSet } from "ai";
import type { AgentEvent } from "./events.js";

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
  const result = streamText({
    model,
    system,
    messages,
    tools,
    stopWhen: isStepCount(maxSteps),
    abortSignal,
  });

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
      case "error":
        onEvent?.({ type: "error", message: errorMessage(part.error) });
        break;
      default:
        break;
    }
  }

  const steps = await result.steps;
  const responseMessages = steps.flatMap((step) => step.response.messages);
  return { text, responseMessages };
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

  /** Wechselt das Modell (z. B. via /model), ohne den Verlauf zu verlieren. */
  setModel(model: LanguageModel): void {
    this.options.model = model;
  }
}
