import type {
  JSONSchema7,
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4Content,
  LanguageModelV4FinishReason,
  LanguageModelV4GenerateResult,
  LanguageModelV4Prompt,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
  LanguageModelV4Usage,
  SharedV4FileData,
} from "@ai-sdk/provider";
import { OLLAMA_VRAM_HINT } from "./errors.js";
import type { EffortLevel } from "./config.js";
import {
  codingSampling,
  compactSchema,
  compactToolDescription,
  effortNumCtx,
  optimizeLocalModel,
  supportsThinkingModel,
} from "./localModelOptimizer.js";
import { extractTextToolCalls, stripTextToolCalls } from "./localToolRepair.js";
import { resolveWorkingOllamaUrl } from "./ollamaEndpoint.js";
import { smallestOllamaModels, stopOllamaModels } from "./ollamaManager.js";

/** Text eines VRAM-/OOM-Fehlers von llama-server (auch abgestürzter Model-Runner). */
const OUT_OF_MEMORY =
  /out of memory|cudaMalloc failed|llama-server startup failed|failed to allocate|cuda error: out of memory|model runner has unexpectedly stopped|resource limitations/i;
/** Reduzierter Kontext für den einen OOM-Retry. */
const REDUCED_NUM_CTX = 8192;

/**
 * Nativer Ollama-Chat-Provider über POST /api/chat.
 *
 * Warum nicht der OpenAI-kompatible Endpoint? Der ignoriert `num_ctx` und
 * `think` komplett – Ollama lädt dann mit dem Server-Default (z. B. 64k KV-Cache),
 * der bei 9B-Modellen aus dem VRAM kippt und auf 0.7 tok/s einbricht. Nativ
 * lassen sich Kontextfenster, Thinking und keep_alive pro Request steuern.
 */

export interface OllamaChatSettings {
  baseURL: string;
  /** KV-Cache-Größe für diese Anfrage (klein = bleibt im VRAM). */
  numCtx?: number;
  /** Thinking an/aus (qwen3.5 & andere Reasoning-Modelle). */
  think?: boolean;
  /** Denktiefe: steuert Thinking und das Kontextfenster mit. */
  effort?: EffortLevel;
  /** Wie lange das Modell nach dem Turn geladen bleibt. */
  keepAlive?: string;
  temperature?: number;
  topP?: number;
  topK?: number;
  /** Max. Tokens pro Antwort (num_predict). */
  maxOutputTokens?: number;
}

interface OllamaToolCall {
  function: { name: string; arguments?: Record<string, unknown> };
}

interface OllamaMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  images?: string[];
  tool_calls?: OllamaToolCall[];
  tool_name?: string;
}

interface OllamaChatChunk {
  message?: { role?: string; content?: string; thinking?: string; tool_calls?: OllamaToolCall[] };
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  prompt_eval_cached_count?: number;
  eval_count?: number;
  error?: string;
}

/** Ollama-Versionen, die `think` im Body nicht kennen – einmal gelernt, nie wieder gesendet. */
const thinkUnsupported = new Set<string>();

/**
 * Wirksames Thinking je Denktiefe: "Schnell" schaltet es immer aus,
 * "Gründlich"/"Maximum" an, wenn das Modell wirklich Reasoning kann (sonst
 * bleibt die Nutzer-Einstellung). "Ausgewogen" überlässt alles der Config.
 */
export function effectiveOllamaThink(
  model: string,
  settings: Pick<OllamaChatSettings, "think" | "effort">,
): boolean | undefined {
  const effort = settings.effort ?? "medium";
  if (effort === "low") return false;
  if ((effort === "high" || effort === "max") && supportsThinkingModel(model)) return true;
  return settings.think;
}

/** Nur für Tests: den think-Fähigkeits-Cache zurücksetzen. */
export function resetOllamaThinkCache(): void {
  thinkUnsupported.clear();
}

function base64Of(data: SharedV4FileData): string | null {
  if (data.type === "data") {
    if (typeof data.data === "string") return data.data;
    return Buffer.from(data.data).toString("base64");
  }
  return null;
}

type ToolResultPromptPart = Extract<
  Extract<LanguageModelV4Prompt[number], { role: "tool" }>["content"][number],
  { type: "tool-result" }
>;

function toolResultText(output: ToolResultPromptPart["output"]): string {
  switch (output.type) {
    case "text":
    case "error-text":
      return output.value;
    case "json":
    case "error-json":
      return JSON.stringify(output.value);
    case "execution-denied":
      return output.reason ?? "Tool-Aufruf wurde abgelehnt.";
    case "content":
      return output.value
        .map((entry) => (entry.type === "text" ? entry.text : "[Datei-Anhang]"))
        .join("\n");
    default:
      return "";
  }
}

/** Tool-Argumente kommen im Provider-Format als JSON-String – Ollama will ein Objekt. */
function toolArguments(input: unknown): Record<string, unknown> {
  if (input && typeof input === "object") return input as Record<string, unknown>;
  if (typeof input === "string") {
    try {
      const parsed = JSON.parse(input) as unknown;
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return {};
}

/** AI-SDK-Prompt → Ollama-Nachrichten (System, User/Bilder, Assistant/Tool-Calls, Tool-Results). */
export function toOllamaMessages(prompt: LanguageModelV4Prompt): OllamaMessage[] {
  const out: OllamaMessage[] = [];
  for (const message of prompt) {
    if (message.role === "system") {
      out.push({ role: "system", content: message.content });
      continue;
    }
    if (message.role === "user") {
      const texts: string[] = [];
      const images: string[] = [];
      for (const part of message.content) {
        if (part.type === "text") texts.push(part.text);
        else if (part.type === "file" && part.mediaType.startsWith("image/")) {
          const encoded = base64Of(part.data);
          if (encoded) images.push(encoded);
        }
      }
      out.push({ role: "user", content: texts.join("\n"), ...(images.length > 0 ? { images } : {}) });
      continue;
    }
    if (message.role === "assistant") {
      const texts: string[] = [];
      const calls: OllamaToolCall[] = [];
      for (const part of message.content) {
        if (part.type === "text") texts.push(part.text);
        else if (part.type === "tool-call") {
          calls.push({ function: { name: part.toolName, arguments: toolArguments(part.input) } });
        }
        // Reasoning-Parts werden bewusst nicht zurückgeschickt – spart Tokens.
      }
      if (texts.length > 0 || calls.length > 0) {
        out.push({
          role: "assistant",
          content: texts.join(""),
          ...(calls.length > 0 ? { tool_calls: calls } : {}),
        });
      }
      continue;
    }
    // role === "tool": jede Tool-Antwort wird eine eigene Ollama-Nachricht.
    for (const part of message.content) {
      if (part.type !== "tool-result") continue;
      out.push({ role: "tool", content: toolResultText(part.output), tool_name: part.toolName });
    }
  }
  return out;
}

function finishReason(raw: string | undefined, sawToolCalls: boolean): LanguageModelV4FinishReason {
  if (sawToolCalls) return { unified: "tool-calls", raw };
  if (raw === "length") return { unified: "length", raw };
  if (raw === "stop" || raw === undefined) return { unified: "stop", raw };
  return { unified: "other", raw };
}

function usageOf(chunk: OllamaChatChunk | undefined): LanguageModelV4Usage {
  const input = chunk?.prompt_eval_count;
  const output = chunk?.eval_count;
  return {
    inputTokens: {
      total: input,
      noCache: input,
      cacheRead: chunk?.prompt_eval_cached_count,
      cacheWrite: undefined,
    },
    outputTokens: { total: output, text: output, reasoning: undefined },
  };
}

function toolNameOf(call: OllamaToolCall): string {
  return call.function?.name ?? "tool";
}

function toolArgsOf(call: OllamaToolCall): string {
  try {
    return JSON.stringify(call.function?.arguments ?? {});
  } catch {
    return "{}";
  }
}

/** Chat-Modell für einen Ollama-Server – EIN Request = EIN Modellaufruf. */
export class OllamaChatModel implements LanguageModelV4 {
  readonly specificationVersion = "v4" as const;
  readonly provider = "ollama";
  readonly supportedUrls: Record<string, RegExp[]> = {};
  /** Aktuell genutzter Endpunkt – wird nach einem Verbindungsfehler auf IPv4/IPv6 umgestellt. */
  private activeBaseURL: string;

  constructor(
    readonly modelId: string,
    readonly settings: OllamaChatSettings,
  ) {
    this.activeBaseURL = settings.baseURL;
  }

  /** Kopie mit anderen Laufzeit-Optionen (z. B. Sub-Agent: num_ctx 8192, think aus). */
  withSettings(overrides: Partial<OllamaChatSettings>): OllamaChatModel {
    const next = new OllamaChatModel(this.modelId, { ...this.settings, ...overrides });
    // Ein schon gefundener Endpunkt bleibt auch für die Kopie gültig.
    next.activeBaseURL = this.activeBaseURL;
    return next;
  }

  private chatUrl(): string {
    return `${this.activeBaseURL.replace(/\/+$/, "")}/api/chat`;
  }

  private buildBody(options: LanguageModelV4CallOptions, stream: boolean): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: this.modelId,
      messages: toOllamaMessages(options.prompt),
      stream,
    };
    if (this.settings.keepAlive) body.keep_alive = this.settings.keepAlive;
    const optimized = optimizeLocalModel(this.modelId);
    const rawOptions: Record<string, unknown> = {};
    // Kontext: explizite Einstellung gewinnt, sonst sichere Optimizer-Wahl –
    // die Denktiefe skaliert das Fenster innerhalb des sicheren Rahmens.
    rawOptions.num_ctx = effortNumCtx(this.settings.numCtx ?? optimized.numCtx, this.settings.effort ?? "medium");
    if (this.settings.temperature !== undefined) rawOptions.temperature = this.settings.temperature;
    if (this.settings.topP !== undefined) rawOptions.top_p = this.settings.topP;
    if (this.settings.topK !== undefined) rawOptions.top_k = this.settings.topK;
    // Lokale Coding-Defaults nur setzen, wenn nichts vorgegeben ist.
    if (rawOptions.temperature === undefined && options.temperature === undefined) {
      rawOptions.temperature = codingSampling().temperature;
    }
    rawOptions.top_p ??= codingSampling().topP;
    rawOptions.repeat_penalty ??= codingSampling().repeatPenalty;
    const maxTokens = options.maxOutputTokens ?? this.settings.maxOutputTokens;
    if (maxTokens !== undefined) rawOptions.num_predict = maxTokens;
    if (Object.keys(rawOptions).length > 0) body.options = rawOptions;
    if (options.temperature !== undefined && rawOptions.temperature === undefined) {
      (body.options as Record<string, unknown>).temperature = options.temperature;
    }
    if (options.tools && options.tools.length > 0) {
      body.tools = options.tools
        .filter((tool) => tool.type === "function")
        .map((tool) => ({
          type: "function",
          function: {
            name: tool.name,
            // Token-Spar-Modus: kurze Beschreibung + entschlacktes Schema.
            description: compactToolDescription(tool.description ?? ""),
            parameters: compactSchema(tool.inputSchema as JSONSchema7),
          },
        }));
    }
    if (options.responseFormat?.type === "json") {
      body.format = options.responseFormat.schema ?? "json";
    }
    return body;
  }

  /** sendet den Request; bei einem alten Ollama ohne `think` wird einmal ohne retryt. */
  private async request(body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
    // Denktiefe: "Schnell" erzwingt think=false, "Gründlich"/"Maximum" true
    // (nur bei Reasoning-Modellen), "Ausgewogen" folgt der Nutzer-Einstellung.
    const think = effectiveOllamaThink(this.modelId, this.settings);
    const send = (withThink: boolean, payload: Record<string, unknown> = body): Promise<Response> =>
      fetch(this.chatUrl(), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(withThink ? { ...payload, think } : payload),
        signal,
      });

    let useThink = think !== undefined && !thinkUnsupported.has(this.chatUrl());
    let response: Response;
    try {
      response = await send(useThink);
    } catch (error) {
      if (signal?.aborted) throw error;
      // Windows: Ollama lauscht je nach Setup nur auf IPv4 oder IPv6. Einmal den
      // tatsächlich erreichbaren Endpunkt suchen und denselben Request wiederholen.
      const working = await resolveWorkingOllamaUrl(this.activeBaseURL);
      if (!working || working === this.activeBaseURL.replace(/\/+$/, "")) throw error;
      this.activeBaseURL = working;
      response = await send(useThink);
    }
    if (useThink && response.status === 400) {
      const text = await response.text().catch(() => "");
      if (/think|reasoning/i.test(text)) {
        thinkUnsupported.add(this.chatUrl());
        useThink = false;
        response = await send(false);
      } else {
        throw new Error(`Ollama HTTP 400: ${text.slice(0, 500) || "Bad Request"}`);
      }
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      if (response.status === 500 && OUT_OF_MEMORY.test(text)) {
        const currentCtx = Number((body.options as Record<string, unknown> | undefined)?.num_ctx ?? 0);
        if (currentCtx !== REDUCED_NUM_CTX) {
          // 1) Hängende/andere Modelle aus dem VRAM werfen (keep_alive: 0).
          await stopOllamaModels(this.activeBaseURL).catch(() => []);
          // 2) Derselbe Request mit kleinerem Kontext (weniger KV-Cache).
          const slim: Record<string, unknown> = {
            ...body,
            options: { ...((body.options as Record<string, unknown> | undefined) ?? {}), num_ctx: REDUCED_NUM_CTX },
          };
          response = await send(useThink, slim);
          if (response.ok) return response;
          const retryText = await response.text().catch(() => "");
          if (!OUT_OF_MEMORY.test(retryText)) {
            throw new Error(`Ollama HTTP ${response.status}${retryText ? `: ${retryText.slice(0, 500)}` : ""}`);
          }
        }
        // 3) Auch 8192 reicht nicht: sofort abbrechen, mit konkreten Alternativen.
        const smaller = await smallestOllamaModels(this.activeBaseURL).catch(() => []);
        const extra = smaller.length > 0 ? ` Kleiner lokal verfügbar: ${smaller.join(", ")}.` : "";
        throw new Error(`${OLLAMA_VRAM_HINT}${extra}`);
      }
      throw new Error(`Ollama HTTP ${response.status}${text ? `: ${text.slice(0, 500)}` : ""}`);
    }
    return response;
  }

  async doGenerate(options: LanguageModelV4CallOptions): Promise<LanguageModelV4GenerateResult> {
    const response = await this.request(this.buildBody(options, false), options.abortSignal);
    const json = (await response.json()) as OllamaChatChunk;
    if (json.error) throw new Error(`Ollama: ${json.error}`);

    const content: LanguageModelV4Content[] = [];
    const nativeCalls = json.message?.tool_calls ?? [];
    const rawText = json.message?.content ?? "";
    // Manche lokale Modelle schreiben Tool-Aufrufe als JSON/XML in den Text.
    const embedded = nativeCalls.length === 0 ? extractTextToolCalls(rawText) : [];
    const text = embedded.length > 0 ? stripTextToolCalls(rawText) : rawText;
    if (text) content.push({ type: "text", text });
    nativeCalls.forEach((call, index) => {
      content.push({
        type: "tool-call",
        toolCallId: `ollama-call-${index}-${Date.now().toString(36)}`,
        toolName: toolNameOf(call),
        input: toolArgsOf(call),
      });
    });
    embedded.forEach((call, index) => {
      content.push({
        type: "tool-call",
        toolCallId: `ollama-text-${index}-${Date.now().toString(36)}`,
        toolName: call.name,
        input: JSON.stringify(call.arguments),
      });
    });
    return {
      content,
      finishReason: finishReason(json.done_reason, nativeCalls.length + embedded.length > 0),
      usage: usageOf(json),
      warnings: [],
      response: { id: undefined, timestamp: new Date(), modelId: this.modelId },
    };
  }

  async doStream(options: LanguageModelV4CallOptions): Promise<LanguageModelV4StreamResult> {
    const response = await this.request(this.buildBody(options, true), options.abortSignal);
    if (!response.body) throw new Error("Ollama hat keinen Stream geliefert.");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const modelId = this.modelId;

    const stream = new ReadableStream<LanguageModelV4StreamPart>({
      async start(controller) {
        controller.enqueue({ type: "stream-start", warnings: [] });
        let buffer = "";
        let textStarted = false;
        let textId = "text-0";
        let textBlocks = 0;
        let sawToolCalls = false;
        let toolCounter = 0;
        let finalChunk: OllamaChatChunk | undefined;

        /**
         * Textblöcke sauber trennen: Ein Tool-Call beendet den laufenden
         * Textblock, danach beginnt ein neuer – nie zwei Segmente ohne
         * text-start/text-end zusammenhängen.
         */
        const startText = (): void => {
          if (textStarted) return;
          textId = `text-${textBlocks++}`;
          textStarted = true;
          controller.enqueue({ type: "text-start", id: textId });
        };

        const endText = (): void => {
          if (!textStarted) return;
          controller.enqueue({ type: "text-end", id: textId });
          textStarted = false;
        };

        const emitText = (value: string): void => {
          if (!value) return;
          startText();
          controller.enqueue({ type: "text-delta", id: textId, delta: value });
        };

        const emitToolCall = (name: string, args: string): void => {
          // Tool-Call beginnt: Textblock abschließen (eigener Block danach).
          endText();
          sawToolCalls = true;
          const id = `ollama-call-${toolCounter++}-${Date.now().toString(36)}`;
          controller.enqueue({ type: "tool-input-start", id, toolName: name });
          controller.enqueue({ type: "tool-input-delta", id, delta: args });
          controller.enqueue({ type: "tool-input-end", id });
          controller.enqueue({ type: "tool-call", toolCallId: id, toolName: name, input: args });
        };

        // Hält Text zurück, der noch ein eingebetteter Tool-Call werden könnte
        // (lokale Modelle schreiben oft ```json {name, arguments} statt tool_calls).
        let pending = "";
        const OPEN_FENCE = /```(?:json|tool_call|tool)?\s*\r?\n/i;
        const drainPending = (final: boolean): void => {
          for (;;) {
            const fence = OPEN_FENCE.exec(pending);
            const tag = /<tool_call>/i.exec(pending);
            const open =
              fence && (!tag || fence.index <= tag.index)
                ? { index: fence.index, close: "```", openLength: fence[0].length }
                : tag
                  ? { index: tag.index, close: "</tool_call>", openLength: tag[0].length }
                  : null;
            if (!open) {
              // Möglichen Marker-Anfang am Ende noch zurückhalten.
              const keep = final ? 0 : Math.min(pending.length, 24);
              emitText(pending.slice(0, pending.length - keep));
              pending = pending.slice(pending.length - keep);
              return;
            }
            emitText(pending.slice(0, open.index));
            const rest = pending.slice(open.index);
            // Erst nach dem öffnenden Marker suchen – sonst trifft "```" sich selbst.
            const closeIndex = rest.toLowerCase().indexOf(open.close, open.openLength);
            if (closeIndex < 0) {
              pending = rest; // auf den Rest des Blocks warten
              if (final) {
                emitText(pending);
                pending = "";
              }
              return;
            }
            const block = rest.slice(0, closeIndex + open.close.length);
            const calls = extractTextToolCalls(block);
            if (calls.length > 0) {
              for (const call of calls) emitToolCall(call.name, JSON.stringify(call.arguments));
            } else {
              emitText(block);
            }
            pending = rest.slice(block.length);
          }
        };

        const handleLine = (line: string): void => {
          const trimmed = line.trim();
          if (!trimmed) return;
          let chunk: OllamaChatChunk;
          try {
            chunk = JSON.parse(trimmed) as OllamaChatChunk;
          } catch {
            return;
          }
          if (chunk.error) throw new Error(`Ollama: ${chunk.error}`);
          const content = chunk.message?.content;
          if (content) {
            pending += content;
            drainPending(false);
          }
          for (const call of chunk.message?.tool_calls ?? []) {
            // Vorher gestreamten Text vollständig ausgeben und den Block
            // beenden – der Tool-Call beginnt einen neuen Abschnitt.
            drainPending(true);
            emitToolCall(toolNameOf(call), toolArgsOf(call));
          }
          if (chunk.done) finalChunk = chunk;
        };

        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let index: number;
            while ((index = buffer.indexOf("\n")) >= 0) {
              const line = buffer.slice(0, index);
              buffer = buffer.slice(index + 1);
              handleLine(line);
            }
          }
          if (buffer.trim()) handleLine(buffer);
          drainPending(true);
          endText();
          controller.enqueue({
            type: "finish",
            finishReason: finishReason(finalChunk?.done_reason, sawToolCalls),
            usage: usageOf(finalChunk),
          });
          controller.close();
        } catch (error) {
          // Offenen Textblock abschließen, damit der Fehler nicht als
          // unvollständiger Stream-Teil hängen bleibt.
          try {
            endText();
          } catch {
            // Controller schon geschlossen – egal.
          }
          if (options.abortSignal?.aborted) controller.error(error);
          else {
            controller.enqueue({ type: "error", error });
            controller.close();
          }
        } finally {
          reader.releaseLock();
        }
      },
      cancel(reason) {
        void reader.cancel(reason).catch(() => {});
      },
    });

    return { stream, response: { headers: {} }, request: { url: this.chatUrl() } };
  }
}

/** Erzeugt ein natives Ollama-Chat-Modell. */
export function createOllamaChatModel(modelId: string, settings: OllamaChatSettings): OllamaChatModel {
  return new OllamaChatModel(modelId, settings);
}

/**
 * Setzt Laufzeit-Optionen (num_ctx, think …) nur, wenn wirklich ein
 * Ollama-Modell vorliegt – andere Provider bleiben unverändert.
 */
export function withOllamaSettings(
  model: import("ai").LanguageModel,
  overrides: Partial<OllamaChatSettings>,
): import("ai").LanguageModel {
  return model instanceof OllamaChatModel ? model.withSettings(overrides) : model;
}
