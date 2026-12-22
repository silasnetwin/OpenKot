import {
  generateText,
  isStepCount,
  pruneMessages,
  streamText,
  type Experimental_Steering,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
  type UserContent,
} from "ai";
import type { SharedV4ProviderOptions } from "@ai-sdk/provider";
import { compressMessages, estimateMessageTokens, type CompressionResult } from "./compress.js";
import { compactContext } from "./contextCompactor.js";
import { extractQuestionsFromAssistantText, hasToolCall, type ParsedQuestion } from "./askParser.js";
import { describeAgentError, isAbortError } from "./errors.js";
import type { AgentEvent } from "./events.js";
import { isPayloadTooLargeError } from "./opencodeRouter.js";
import { PLAN_MODE_RULES } from "./system.js";
import { repairJsonToolCall } from "./toolRepair.js";
import { selectMcpToolsForPrompt } from "./toolBudget.js";

export type AgentMode = "build" | "plan";

/**
 * Tools, die im Plan Mode angeboten werden: nur Lesen/Suchen, Git-Reads,
 * Rückfragen und die nicht-destruktive Task-Liste. Alles Schreibende und
 * Ausführende fehlt damit schon im Tool-Schema.
 */
export const PLAN_MODE_TOOLS: readonly string[] = [
  "readFile",
  "searchCode",
  "findSymbol",
  "gitInfo",
  "askUser",
  "updatePlan",
  "manageOllama",
];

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
  /** Kontextfenster des Modells – ältere Steps werden darunter gehalten (0 = kein Limit). */
  contextWindow?: number;
  /** Ab welcher Auslastung (0–1) während des Turns komprimiert wird (Default 0.5). */
  compressThreshold?: number;
  /** Wie oft der Provider-Request wiederholt wird (Default des SDK; 0 = nie). */
  maxRetries?: number;
  /** Anbieter-spezifische Optionen (Denktiefe: reasoningEffort, thinking-Budget …). */
  providerOptions?: SharedV4ProviderOptions;
  /**
   * Wird vor einer verlustbehafteten Verdichtung gerufen – z. B. um offene
   * Fakten und Dateipfade vorher in CONTEXT.md zu sichern.
   */
  onBeforeCompress?: (messages: readonly ModelMessage[]) => void;
}

/** Ab so vielen Nachrichten bleiben Tool-Calls/-Ergebnisse unangetastet. */
const KEEP_RECENT_TOOL_MESSAGES = 6;
/** Ältere Tool-Ausgaben werden auf so viele Zeichen gekappt. */
const MAX_OLD_TOOL_RESULT_CHARS = 1_500;

/**
 * Kappt sehr große Tool-Ausgaben in älteren Nachrichten – die letzten
 * `keepRecent` bleiben unverändert. Tool-Call und Ergebnis bleiben gepaart.
 */
export function capOldToolResults(
  messages: readonly ModelMessage[],
  keepRecent = KEEP_RECENT_TOOL_MESSAGES,
  cap = MAX_OLD_TOOL_RESULT_CHARS,
): ModelMessage[] {
  const cutoff = messages.length - keepRecent;
  return messages.map((message, index) => {
    if (index >= cutoff || message.role !== "tool" || typeof message.content === "string") return message;
    let changed = false;
    const content = message.content.map((part) => {
      if (part.type !== "tool-result") return part;
      const output = part.output;
      if (output.type === "text" && output.value.length > cap) {
        changed = true;
        return { ...part, output: { ...output, value: `${output.value.slice(0, cap)}\n… (ältere Tool-Ausgabe gekürzt)` } };
      }
      if ((output.type === "json" || output.type === "error-json") && JSON.stringify(output.value).length > cap) {
        changed = true;
        return {
          ...part,
          output: { ...output, value: { hinweis: "ältere Tool-Ausgabe gekürzt", auszug: JSON.stringify(output.value).slice(0, cap) } },
        };
      }
      return part;
    });
    return changed ? { ...message, content } : message;
  });
}

/**
 * Kontext-Diät vor jedem Step: Reasoning raus, alte Tool-Calls/-Ergebnisse
 * prune (die letzten bleiben vollständig), riesige alte Ausgaben kappen und –
 * bei Bedarf – über dem Schwellwert alte Turns zusammenfassen.
 */
export function pruneStepMessages(
  messages: readonly ModelMessage[],
  contextWindow = 0,
  threshold = 0.85,
): ModelMessage[] {
  const pruned = pruneMessages({
    messages: [...messages],
    reasoning: "all",
    toolCalls: `before-last-${KEEP_RECENT_TOOL_MESSAGES}-messages`,
    emptyMessages: "remove",
  });
  const capped = capOldToolResults(pruned);
  if (contextWindow > 0) {
    return compressMessages(capped, contextWindow, threshold, Math.max(0.4, threshold - 0.25)).messages;
  }
  return capped;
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
  const {
    model,
    system,
    messages,
    tools,
    maxSteps = 15,
    onEvent,
    abortSignal,
    steering,
    contextWindow,
    compressThreshold = 0.5,
    onBeforeCompress,
    maxRetries,
    providerOptions,
  } = options;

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
    maxRetries,
    providerOptions,
    experimental_steering: steering,
    // Ab Step 2 läuft die rollierende Kontext-Diät: alte Tool-Ausgaben werden
    // zusammengefasst, notfalls alte Turns verdichtet – letzte Turns, System-
    // Prompt und aktive Task-Liste bleiben unberührt.
    prepareStep: ({ messages: stepMessages, stepNumber }) => {
      if (stepNumber === 0) return undefined;
      // Vor verlustbehafteter Verdichtung: Fakten/Dateipfade ins Handoff sichern.
      if (contextWindow && estimateMessageTokens(stepMessages) >= contextWindow * compressThreshold) {
        onBeforeCompress?.(stepMessages);
      }
      const compacted = compactContext(stepMessages, {
        contextWindow: contextWindow ?? 0,
        threshold: compressThreshold,
      });
      // Erst wenn die Zusammenfassungen nicht reichen: harte Diät als Notbremse.
      const next =
        contextWindow && estimateMessageTokens(compacted.messages) >= contextWindow * 0.9
          ? pruneStepMessages(compacted.messages, contextWindow, 0.9)
          : compacted.messages;
      return { messages: next };
    },
    // JSON-Tool-Call-Fallback: kaputte Argumente oder halluzinierte Toolnamen retten.
    repairToolCall: async ({ toolCall, tools: available }) =>
      repairJsonToolCall({ toolCall, tools: available }) as typeof toolCall | null,
    // Fehler sammeln wir selbst ein – das SDK soll keinen langen Stacktrace loggen.
    onError: ({ error }) => {
      streamError = error;
      hasStreamError = true;
    },
  });

  let step = 0;
  try {
    for await (const part of result.stream) {
      switch (part.type) {
        case "start-step":
          step++;
          onEvent?.({ type: "step-start", step });
          break;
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
            cachedInputTokens: part.usage.inputTokenDetails.cacheReadTokens,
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
  /** Kontextfenster des aktiven Modells für die Step-Diät (0 = kein Limit). */
  contextWindow?: number;
  /** Kompressions-Schwelle während des Turns (0–1). */
  compressThreshold?: number;
  /** Provider-Retries (0 = nie, z. B. Ollama bei VRAM-Fehlern). */
  maxRetries?: number;
  /** Anbieter-spezifische Optionen (Denktiefe: reasoningEffort, thinking-Budget …). */
  providerOptions?: SharedV4ProviderOptions;
  /** Vor verlustbehafteter Verdichtung (Sicherung von Fakten/Dateipfaden). */
  onBeforeCompress?: (messages: readonly ModelMessage[]) => void;
  /**
   * Rückfrage-Karte der TUI. Fängt Modelle ab, die Rückfragen nur als Text
   * schreiben, und liefert die gesammelten <antworten> zurück.
   */
  askUser?: (input: { questions: ParsedQuestion[]; allowCustom?: boolean }) => Promise<string>;
  /** Arbeitsmodus: build (Default) oder plan (nur Lesen/Analyse). */
  mode?: AgentMode;
}

/**
 * Macht den Verlauf für einen erneuten Versuch nach 413 deutlich kleiner:
 * die letzten beiden Turns bleiben vollständig, ältere Tool-Ausgaben und
 * lange Textblöcke werden stark gekürzt.
 */
export function slimMessagesForRetry(messages: readonly ModelMessage[], keepTurns = 2): ModelMessage[] {
  const starts: number[] = [];
  messages.forEach((message, index) => {
    if (message.role === "user") starts.push(index);
  });
  const keepFrom = starts.length > keepTurns ? starts[starts.length - keepTurns] : 0;
  const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);
  return messages.map((message, index): ModelMessage => {
    if (index >= keepFrom) return message;
    if (typeof message.content === "string") {
      return message.content.length > 600 ? ({ ...message, content: cut(message.content, 600) } as ModelMessage) : message;
    }
    return {
      ...message,
      content: message.content.map((part) => {
        if (part.type === "tool-result") {
          const output = part.output as { type?: string; value?: unknown };
          const text =
            typeof output.value === "string"
              ? output.value
              : output.value !== undefined
                ? JSON.stringify(output.value)
                : "";
          if (text.length <= 300) return part;
          return { ...part, output: { type: "text" as const, value: cut(text, 300) } };
        }
        if (part.type === "text" && part.text.length > 600) return { ...part, text: cut(part.text, 600) };
        return part;
      }),
    } as ModelMessage;
  });
}

/** Kürzt den System-Prompt für einen Retry (Kontext-/Memory-Blöcke am Ende). */
export function slimSystemPrompt(system: string, maxChars = 6000): string {
  if (system.length <= maxChars) return system;
  return `${system.slice(0, maxChars)}\n… (für den Retry gekürzt)`;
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

  /** Step-Budget eines Turns (für die Fortschritts-Anzeige). */
  get stepBudget(): number {
    return this.options.maxSteps ?? 15;
  }

  async runTurn(input: string | UserContent, turnOptions: RunTurnOptions = {}): Promise<string> {
    this.undoStack.push([...this.messages]);
    const previous = [...this.messages];
    this.messages.push({ role: "user", content: input });

    const runOnce = (system: string) => {
      const mode = turnOptions.mode ?? "build";
      return runAgentTurn({
        model: this.options.model,
        system: mode === "plan" ? `${system}\n\n${PLAN_MODE_RULES}` : system,
        tools: this.toolsForTurn(input, mode),
        maxSteps: this.options.maxSteps,
        onEvent: turnOptions.onEvent ?? this.options.onEvent,
        abortSignal: turnOptions.abortSignal,
        steering: turnOptions.steering,
        contextWindow: turnOptions.contextWindow,
        compressThreshold: turnOptions.compressThreshold,
        maxRetries: turnOptions.maxRetries,
        providerOptions: turnOptions.providerOptions,
        onBeforeCompress: turnOptions.onBeforeCompress,
        messages: this.messages,
      });
    };

    try {
      let result = await runOnce(this.options.system);
      this.messages.push(...result.responseMessages);

      // Interceptor: Das Modell hat Rückfragen als Text gestellt, statt askUser
      // aufzurufen. Karte öffnen, Antworten anhängen und direkt weiterlaufen.
      if (turnOptions.askUser && !hasToolCall(result.responseMessages)) {
        const askedForQuestions =
          typeof input === "string" && /r(?:ü|u)ckfrage|frag(?:e)? mich|nachfrag/i.test(input);
        const questions = extractQuestionsFromAssistantText(result.text, askedForQuestions);
        if (questions) {
          const answers = await turnOptions.askUser({ questions, allowCustom: true });
          this.messages.push({
            role: "user",
            content: `${answers}\n\nBitte setze die Aufgabe jetzt mit diesen Antworten um.`,
          });
          result = await runOnce(this.options.system);
          this.messages.push(...result.responseMessages);
        }
      }
      return result.text;
    } catch (error) {
      // Zu großer Request (413 / „Request too large"): Verlauf und System-
      // Kontext aggressiv kürzen und genau einmal schlanker wiederholen.
      if (!isPayloadTooLargeError(error)) {
        // Abgebrochene/fehlgeschlagene Turns hinterlassen keinen halben Verlauf.
        this.messages = previous;
        this.undoStack.pop();
        throw error;
      }
      this.messages = slimMessagesForRetry(this.messages);
      try {
        const result = await runOnce(slimSystemPrompt(this.options.system));
        this.messages.push(...result.responseMessages);
        return result.text;
      } catch (retryError) {
        this.messages = previous;
        this.undoStack.pop();
        throw retryError;
      }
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

  /** Lädt einen gespeicherten Verlauf (aus dem Projekt-Store unter ~/.openkot). */
  restore(messages: ModelMessage[]): void {
    this.messages = [...messages];
    this.undoStack = [];
  }

  /**
   * Komprimiert alte Turns, wenn der Verlauf 80 % des Kontextfensters erreicht
   * hat – Tool-Calls und Ergebnisse bleiben dabei paarweise zusammen.
   */
  compressHistory(maxContextTokens: number, threshold = 0.8): CompressionResult | null {
    const { messages, result } = compressMessages(this.messages, maxContextTokens, threshold, Math.max(0.4, threshold - 0.25));
    if (result) this.messages = messages;
    return result;
  }

  /**
   * Nach dem Turn: Ballast aus dem Verlauf werfen (altes Reasoning, alte
   * Tool-Calls/-Ergebnisse) – die letzten Nachrichten bleiben vollständig.
   */
  pruneHistory(): void {
    this.messages = pruneStepMessages(this.messages);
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

  /** Aktuell aktives Modell (Smart-Dual: je nach Arbeitsmodus verschieden). */
  get model(): LanguageModel {
    return this.options.model;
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
  private toolsForTurn(input: string | UserContent, mode: AgentMode = "build"): ToolSet {
    const extra = this.extraToolsLazy
      ? selectMcpToolsForPrompt(this.extraTools, contentText(input))
      : this.extraTools;
    const all = { ...this.options.tools, ...extra };
    if (mode !== "plan") return all;
    // Plan Mode: strikt nur Lese-/Such-Tools, askUser und die Task-Liste.
    // MCP-Tools sind nicht klassifizierbar und bleiben deshalb außen vor.
    const filtered: ToolSet = {};
    for (const name of PLAN_MODE_TOOLS) if (all[name]) filtered[name] = all[name];
    return filtered;
  }
}
