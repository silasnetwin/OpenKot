import { APICallError, RetryError } from "ai";

const CONFIG_HINT = "Tipp: `ok config` prüft Provider, Modell und API-Key.";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Fehler durch Ctrl+C / Abbruch – die erklärt die TUI selbst. */
export function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.message.toLowerCase().includes("aborted"));
}

/** Text aus der ganzen Fehler-Kette (message, cause, responseBody). */
function chainText(error: unknown, depth = 0): string {
  if (error === null || error === undefined || depth > 5) return "";
  if (typeof error === "string") return error;
  if (error instanceof Error) {
    const record = error as { cause?: unknown; responseBody?: unknown };
    return [
      error.message,
      typeof record.responseBody === "string" ? record.responseBody : "",
      chainText(record.cause, depth + 1),
    ]
      .filter(Boolean)
      .join(" ");
  }
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/** Verständliche Meldung bei Speichermangel – ein Retry hilft hier nie blind. */
export const OLLAMA_VRAM_HINT =
  "Der lokale Ollama-Dienst hat die Berechnung wegen Speichermangel gestoppt. Tipp: Mit /ollama stop Speicher freigeben oder ein kleineres Modell in /models wählen.";

/**
 * Ollama meldet fehlenden VRAM als HTTP 500 mit llama-server-/cudaMalloc-Text –
 * oder als abgestürzten Model-Runner ("model runner has unexpectedly stopped",
 * "resource limitations"). Ein Retry startet nur llama-server erneut, deshalb
 * wird das gesondert erkannt.
 */
export function isOllamaOutOfMemoryError(error: unknown): boolean {
  return /out of memory|cudaMalloc failed|llama-server startup failed|failed to allocate|cuda error: out of memory|model runner has unexpectedly stopped|resource limitations/i.test(
    chainText(error),
  );
}

/** Sucht in der cause-Kette nach einem Error-Code wie ECONNREFUSED. */
function errorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Erste sinnvolle Zeile, hart gekürzt – lange Retry-Texte nerven nur. */
function short(text: string, max = 220): string {
  const firstLine =
    text
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  return firstLine.length > max ? `${firstLine.slice(0, max - 1)}…` : firstLine;
}

/** Holt aus einer API-Fehlerantwort die eigentliche Server-Meldung. */
function serverMessage(error: APICallError): string {
  const body = error.responseBody;
  if (body) {
    try {
      const parsed = JSON.parse(body) as { error?: unknown; message?: unknown };
      const value =
        typeof parsed.error === "string" ? parsed.error : typeof parsed.message === "string" ? parsed.message : undefined;
      if (value) return short(value, 160);
    } catch {
      // Kein JSON – unten den Rohtext kurz zeigen.
    }
    const raw = short(body, 160);
    if (raw) return raw;
  }
  return short(error.message, 160);
}

/**
 * Übersetzt AI-SDK- und Netzwerkfehler in eine kurze, verständliche Meldung
 * ohne Node-Stacktrace – inklusive Hinweis auf `ok config`.
 */
export function describeAgentError(error: unknown): string {
  if (isAbortError(error)) return "Abgebrochen.";
  // VRAM-Fehler vor allen Retry-/Status-Meldungen: kein Retry, klare Ansage.
  if (isOllamaOutOfMemoryError(error)) {
    const text = chainText(error);
    // Vom Provider angereicherte Meldung (inkl. kleinerer Modelle) erhalten.
    return text.includes("Zu wenig Grafikspeicher") ? short(text, 400) : OLLAMA_VRAM_HINT;
  }

  const text = messageOf(error);
  // Schon eine freundliche Meldung (z. B. ConfigError oder AgentRequestError)? Dann nichts nochmal wrappen.
  if (text.includes("ok config")) return short(text);

  // RetryError (früher AI_RetryError): nur den letzten Fehler erklären, nicht die ganze Retry-Liste.
  if (RetryError.isInstance(error)) {
    const last =
      (error as { lastError?: unknown }).lastError ?? (error as { errors?: unknown[] }).errors?.at(-1);
    const reason = last ? describeAgentError(last) : "Anfrage nach mehreren Versuchen fehlgeschlagen.";
    return reason.includes("ok config") ? reason : `${reason} ${CONFIG_HINT}`;
  }

  const code = errorCode(error);

  // Netzwerkfehler – auch wenn sie in einem APICallError stecken.
  if (code === "ECONNREFUSED" || text.includes("ECONNREFUSED")) {
    return "Keine Verbindung zum Modell-Server (ECONNREFUSED) – läuft Ollama? Starte es mit `ollama serve` oder prüfe die URL in `ok config`.";
  }
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
    return `Host nicht gefunden – stimmt die Base-URL? ${CONFIG_HINT}`;
  }
  if (code === "ETIMEDOUT" || code === "UND_ERR_CONNECT_TIMEOUT" || code === "UND_ERR_HEADERS_TIMEOUT") {
    return `Zeitüberschreitung beim Modell-Server – läuft Ollama bzw. ist das Netz da? ${CONFIG_HINT}`;
  }

  if (APICallError.isInstance(error)) {
    const status = error.statusCode;
    if (status === 401 || status === 403) {
      return `API-Key abgelehnt (${status}). ${CONFIG_HINT}`;
    }
    if (status === 404) {
      const detail = serverMessage(error);
      return `Modell oder Endpoint nicht gefunden (404)${detail ? `: ${detail}` : ""} – stimmt der Modellname? ${CONFIG_HINT}`;
    }
    if (status === 429) {
      return "Zu viele Anfragen (429) – kurz warten und nochmal versuchen.";
    }
    if (status !== undefined && status >= 500) {
      return `Der Modell-Server meldet ein Problem (${status}). Später nochmal versuchen.`;
    }
    const detail = serverMessage(error);
    return `Anfrage fehlgeschlagen${status ? ` (${status})` : ""}: ${detail} ${CONFIG_HINT}`;
  }

  if (/\bfetch failed\b/i.test(text)) {
    return "Verbindung zum Modell-Server fehlgeschlagen – läuft Ollama? Starte es mit `ollama serve` oder prüfe `ok config`.";
  }

  return short(text) || "Unbekannter Fehler.";
}
