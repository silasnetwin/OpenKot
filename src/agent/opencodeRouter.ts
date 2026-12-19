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
  return /\b(413|429|500|502|503|504)\b|rate.?limit|too many requests|request too large|tokens per minute|\bTPM\b|payload too large|context.?length|model.?(un)?available|unavailable|overloaded|capacity|no such model|not found/i.test(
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
 * Fehlversuch kostet.
 */
export function withModelFallback(model: LanguageModel, options: ModelFallbackOptions): LanguageModel {
  const chain = [options.current, ...options.candidates.filter((id) => id !== options.current)];
  const retryable = options.isRetryable ?? isRetryableOpenCodeError;
  let preferred = 0;
  const order = (): number[] => [preferred, ...chain.map((_, index) => index).filter((index) => index !== preferred)];

  const middleware: LanguageModelMiddleware = {
    wrapGenerate: async ({ doGenerate, params }) => {
      let lastError: unknown;
      const tried: string[] = [];
      for (const index of order()) {
        tried.push(chain[index]);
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
          if (!retryable(error)) throw error;
        }
      }
      throw exhausted(lastError, tried);
    },
    wrapStream: async ({ doStream, params }) => {
      let lastError: unknown;
      const tried: string[] = [];
      for (const index of order()) {
        tried.push(chain[index]);
        try {
          const result = index === preferred ? await doStream() : await callStream(options.create(chain[index]), params);
          if (index !== preferred) {
            options.onFallback?.({ from: chain[preferred], to: chain[index], reason: errorText(lastError) });
          }
          preferred = index;
          return result;
        } catch (error) {
          lastError = error;
          if (!retryable(error)) throw error;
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
