import { wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from "ai";

/**
 * Transparenter Fallback-Router: Liefert ein Modell gerade 429 (Rate-Limit),
 * 413 (Request zu groß / TPM), 5xx oder „model unavailable“, wird im
 * Hintergrund das nächste Modell versucht – der User sieht keine kryptische
 * Fehlermeldung.
 */

export interface ModelFallbackOptions {
  /** Aktuell gewähltes Modell. */
  current: string;
  /** Kandidaten in Wunschreihenfolge (current wird automatisch übersprungen). */
  candidates: readonly string[];
  /** Erzeugt ein Modell für eine ID – darf selbst NICHT erneut wrappen. */
  create: (model: string) => LanguageModel;
  /** Wird bei einem echten Wechsel gerufen (für Log/Status). */
  onFallback?: (info: { from: string; to: string; reason: string }) => void;
  /** Welche Fehler einen Modellwechsel rechtfertigen (Default: OpenCode-Regeln). */
  isRetryable?: (error: unknown) => boolean;
  /** Rate-Limit: erst kurz warten und dasselbe Modell erneut versuchen. */
  retry?: ModelRetryOptions;
}

/** Wartezeit vor einem Retry auf demselben Modell, wenn der Provider nichts vorgibt. */
export const DEFAULT_RETRY_WAIT_MS = 4000;
/** Obergrenze: lieber kurz warten und dann wechseln als lange hängen. */
export const MAX_RETRY_WAIT_MS = 10_000;

export interface ModelRetryOptions {
  /** Nur diese Fehler werden auf demselben Modell erneut versucht (Default: isRetryable). */
  when?: (error: unknown) => boolean;
  /** Versuche pro Modell inkl. dem ersten (Default 2 = ein Retry). */
  attempts?: number;
  /** Status-Hinweis (TUI/Log) vor dem Warten. */
  onRetry?: (info: { model: string; attempt: number; delayMs: number; reason: string }) => void;
  /** Test-Hook statt echtem Warten. */
  sleep?: (ms: number) => Promise<void>;
}

/** Bestehender Name für den OpenCode-Free-Router. */
export type OpenCodeFallbackOptions = ModelFallbackOptions;

type GenerateParams = Parameters<NonNullable<LanguageModelMiddleware["wrapGenerate"]>>[0]["params"];
type StreamParams = Parameters<NonNullable<LanguageModelMiddleware["wrapStream"]>>[0]["params"];
type GenerateResult = Awaited<ReturnType<NonNullable<LanguageModelMiddleware["wrapGenerate"]>>>;
type StreamResult = Awaited<ReturnType<NonNullable<LanguageModelMiddleware["wrapStream"]>>>;

function errorText(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as { cause?: unknown }).cause;
    return cause ? `${error.message} ${String(cause)}` : error.message;
  }
  return String(error);
}

/** Fehlertext inklusive cause/responseBody – Provider verstecken Details dort. */
function errorChainText(error: unknown, depth = 0): string {
  if (error === null || error === undefined || depth > 4) return "";
  if (typeof error === "string") return error;
  if (error instanceof Error) {
    const record = error as { cause?: unknown; responseBody?: unknown };
    const body = typeof record.responseBody === "string" ? record.responseBody : "";
    return [error.message, body, errorChainText(record.cause, depth + 1)].filter(Boolean).join(" ");
  }
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/** 413 / „Request too large": Payload schrumpfen und einmal erneut versuchen. */
export function isPayloadTooLargeError(error: unknown): boolean {
  return /\b413\b|request too large|payload too large|too large for model|maximum context|context.?length exceeded/i.test(
    errorChainText(error),
  );
}

/** HTTP-Status aus dem Fehler selbst oder seinem cause (APICallError-Shape). */
function statusCodeOf(error: unknown): number | null {
  const read = (node: unknown): number | null => {
    if (!node || typeof node !== "object") return null;
    const value = (node as { statusCode?: unknown; status?: unknown }).statusCode ?? (node as { status?: unknown }).status;
    return typeof value === "number" ? value : null;
  };
  const direct = read(error);
  if (direct !== null) return direct;
  return read((error as { cause?: unknown } | null)?.cause);
}

/** 429/Rate-Limit/TPM – kurz warten und dasselbe Modell erneut versuchen. */
export function isRateLimitError(error: unknown): boolean {
  if (statusCodeOf(error) === 429) return true;
  const text = errorText(error);
  return /(^|\D)429(\D|$)|rate.?limit|too many requests|tokens per minute|\bTPM\b/i.test(text);
}

/**
 * 400 „tool calling is not supported": Das Modell kann keine Tools – ein
 * Wechsel auf das nächste Chat-Modell hilft, ein Retry auf demselben nicht.
 * Sucht auch in cause/responseBody, weil Provider die Meldung dort verstecken.
 */
export function isToolCallingUnsupportedError(error: unknown): boolean {
  return /tool.?calling.{0,40}not supported|not supported.{0,40}tool.?calling|does not support tool|tool.?use.{0,30}not supported|tools? (are|is) not supported/i.test(
    errorChainText(error),
  );
}

/**
 * Modelle, die in dieser Session kein Tool-Calling konnten (400) – sie werden
 * nie wieder als Fallback angeboten. Prozessweit, weil eine TUI-Session viele
 * Router-Instanzen erzeugt.
 */
const unsuitableModels = new Set<string>();

/** Session-Merke zurücksetzen (Tests oder bewusst neuer Zustand). */
export function resetUnsuitableModels(): void {
  unsuitableModels.clear();
}

/** Wurde das Modell in dieser Session als nicht tool-fähig erkannt? */
export function isModelUnsuitable(model: string): boolean {
  return unsuitableModels.has(model);
}

/** Retry-After (Sekunden oder HTTP-Datum) aus den Fehler-Headern, falls vorhanden. */
export function retryAfterMs(error: unknown): number | null {
  const seen = new Set<unknown>();
  let node: unknown = error;
  while (node && typeof node === "object" && !seen.has(node)) {
    seen.add(node);
    const record = node as {
      responseHeaders?: Record<string, string | undefined>;
      headers?: Record<string, string | undefined>;
      cause?: unknown;
    };
    const headers = record.responseHeaders ?? record.headers;
    if (headers) {
      for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() !== "retry-after" || !value) continue;
        const seconds = Number(value);
        if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));
        const date = Date.parse(value);
        if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
      }
    }
    node = record.cause;
  }
  return null;
}

/** Wartezeit für einen Retry: Retry-After, sonst 4 s – gedeckelt für die TUI. */
function retryDelayMs(error: unknown): number {
  return Math.min(MAX_RETRY_WAIT_MS, Math.max(0, retryAfterMs(error) ?? DEFAULT_RETRY_WAIT_MS));
}

/** Kurz warten; ein Abbruch (Esc) beendet die Pause sofort. */
function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** 429/Rate-Limit, 5xx oder „Model unavailable“ – ein anderes Free-Modell hilft. */
export function isRetryableOpenCodeError(error: unknown): boolean {
  const text = errorText(error);
  return /(^|\D)(429|500|502|503|504)(\D|$)|rate.?limit|too many requests|model.?(un)?available|unavailable|overloaded|capacity|no such model|not found/i.test(
    text,
  );
}

/**
 * Groq: 413 („Request too large“ / tokens per minute) und 429 wechseln aufs
 * nächste Modell – gpt-oss-120b hat im Free Tier z. B. nur ein kleines TPM-Limit.
 */
export function isRetryableGroqError(error: unknown): boolean {
  const text = errorText(error);
  return /\b(413|429|500|502|503|504)\b|rate.?limit|too many requests|request too large|tokens per minute|\bTPM\b|payload too large|context.?length|model.?(un)?available|unavailable|overloaded|capacity|no such model|model_not_found|does not exist|not found/i.test(
    text,
  );
}

/** Klare Meldung statt roher Provider-Fehler, wenn wirklich alle Modelle dicht sind. */
function exhausted(lastError: unknown, tried: readonly string[]): Error {
  return new Error(
    `Alle Modelle in der Fallback-Kette sind ausgelastet oder nicht verfügbar (versucht: ${tried.join(", ")}). Letzter Fehler: ${errorText(lastError)}. Kurz warten oder in /models ein anderes Modell wählen.`,
  );
}

async function callGenerate(model: LanguageModel, params: GenerateParams): Promise<GenerateResult> {
  if (typeof model === "string") throw new Error(`Modell ${model} ist nicht auflösbar.`);
  // Der Router wird nur um echte V4-Modelle gelegt – der Cast hält den Retry-Typ sauber.
  // Wichtig: als Methode auf dem Modell aufrufen (this binden), sonst crasht der
  // Provider intern mit "Cannot read properties of undefined (reading 'getArgs')".
  const call = model.doGenerate as unknown as (options: GenerateParams) => Promise<GenerateResult>;
  return call.call(model, params);
}

async function callStream(model: LanguageModel, params: StreamParams): Promise<StreamResult> {
  if (typeof model === "string") throw new Error(`Modell ${model} ist nicht auflösbar.`);
  const call = model.doStream as unknown as (options: StreamParams) => Promise<StreamResult>;
  return call.call(model, params);
}

/**
 * Wickelt ein Modell in einen Fallback-Verbund. Das zuletzt erfolgreiche Modell
 * bleibt bevorzugt, damit ein einmaliger Ausfall nicht bei jedem Turn erneut den
 * Fehlversuch kostet. Bei Rate-Limits wird – wenn konfiguriert – zuerst dasselbe
 * Modell nach kurzer Pause erneut versucht, erst danach ein Kandidat.
 */
export function withModelFallback(model: LanguageModel, options: ModelFallbackOptions): LanguageModel {
  const chain = [options.current, ...options.candidates.filter((id) => id !== options.current)];
  const retryable = options.isRetryable ?? isRetryableOpenCodeError;
  const retry = options.retry;
  const retryWhen = retry?.when ?? retryable;
  const attempts = retry ? Math.max(1, retry.attempts ?? 2) : 1;
  let preferred = 0;
  const order = (): number[] => {
    const all = [preferred, ...chain.map((_, index) => index).filter((index) => index !== preferred)];
    const usable = all.filter((index) => !unsuitableModels.has(chain[index]));
    // Alles ungeeignet: den aktuellen trotzdem versuchen, damit der echte Fehler ankommt.
    return usable.length > 0 ? usable : all.slice(0, 1);
  };

  const waitBeforeRetry = async (
    error: unknown,
    modelId: string,
    attempt: number,
    signal?: AbortSignal,
  ): Promise<void> => {
    const delayMs = retryDelayMs(error);
    retry?.onRetry?.({ model: modelId, attempt, delayMs, reason: errorText(error) });
    if (retry?.sleep) await retry.sleep(delayMs);
    else await wait(delayMs, signal);
  };

  const middleware: LanguageModelMiddleware = {
    wrapGenerate: async ({ doGenerate, params }) => {
      let lastError: unknown;
      const tried: string[] = [];
      for (const index of order()) {
        tried.push(chain[index]);
        for (let attempt = 1; attempt <= attempts; attempt++) {
          try {
            const result =
              index === preferred ? await doGenerate() : await callGenerate(options.create(chain[index]), params);
            if (index !== preferred) {
              options.onFallback?.({ from: chain[preferred], to: chain[index], reason: errorText(lastError) });
            }
            preferred = index;
            return result;
          } catch (error) {
            lastError = error;
            // Modell kann kein Tool-Calling: in der Session merken und sofort weiter.
            if (isToolCallingUnsupportedError(error)) {
              unsuitableModels.add(chain[index]);
              break;
            }
            if (!retryable(error)) throw error;
            if (attempt >= attempts || !retryWhen(error)) break;
            await waitBeforeRetry(error, chain[index], attempt, params.abortSignal);
          }
        }
      }
      throw exhausted(lastError, tried);
    },
    wrapStream: async ({ doStream, params }) => {
      let lastError: unknown;
      const tried: string[] = [];
      for (const index of order()) {
        tried.push(chain[index]);
        for (let attempt = 1; attempt <= attempts; attempt++) {
          try {
            const result = index === preferred ? await doStream() : await callStream(options.create(chain[index]), params);
            if (index !== preferred) {
              options.onFallback?.({ from: chain[preferred], to: chain[index], reason: errorText(lastError) });
            }
            preferred = index;
            return result;
          } catch (error) {
            lastError = error;
            // Modell kann kein Tool-Calling: in der Session merken und sofort weiter.
            if (isToolCallingUnsupportedError(error)) {
              unsuitableModels.add(chain[index]);
              break;
            }
            if (!retryable(error)) throw error;
            if (attempt >= attempts || !retryWhen(error)) break;
            await waitBeforeRetry(error, chain[index], attempt, params.abortSignal);
          }
        }
      }
      throw exhausted(lastError, tried);
    },
  };

  return wrapLanguageModel({
    model: model as Parameters<typeof wrapLanguageModel>[0]["model"],
    middleware,
  });
}

/** Bestehender Export für den OpenCode-Free-Router. */
export const withOpenCodeFallback = withModelFallback;
