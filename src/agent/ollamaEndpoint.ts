/**
 * Zentraler Ollama-Endpunkt: findet den tatsächlich laufenden Host.
 *
 * Unter Windows bindet Ollama je nach Systemkonfiguration an IPv4
 * (127.0.0.1), IPv6 ([::1]) oder an die in OLLAMA_HOST gesetzte Adresse.
 * Wer nur eine Adresse abfragt, hält ein laufendes Ollama für "aus" und
 * versucht anschließend vergeblich, `ollama serve` auf den belegten Port zu
 * starten. Dieser Helfer probiert alle plausiblen Adressen parallel und merkt
 * sich den ersten Treffer für die restliche Session.
 */

const DEFAULT_OLLAMA_PORT = 11434;
/** Lang genug für einen gerade startenden Server, kurz genug für die Sidebar. */
export const OLLAMA_PROBE_TIMEOUT_MS = 2500;

/**
 * Minimaler Fetch-Typ für die Proben: echte fetch-Implementierung oder ein
 * Test-Double, das nur auf URL und Signal reagiert.
 */
export type OllamaFetchLike = (
  input: string,
  init?: { signal?: AbortSignal },
) => Promise<{ ok: boolean; status?: number; text?: () => Promise<string> }>;

/** Klare deutsche Diagnose, wenn der Port belegt ist, aber kein Ollama antwortet. */
export const OLLAMA_PORT_BLOCKED_HINT =
  "Port 11434 ist belegt, aber Ollama antwortet nicht. Tipp: Ollama-Symbol unten rechts in der Taskleiste schließen und neu starten (oder im Task-Manager ollama.exe beenden).";

/** Typische bind-Meldungen, wenn Port 11434 schon von einem anderen Prozess gehalten wird. */
const OLLAMA_BIND_ERROR =
  /bind: Only one usage of each socket address|address already in use|EADDRINUSE|listen tcp[^\n]*bind/i;

let sessionUrl: string | null = null;

/** Der in dieser Session schon gefundene, funktionierende Ollama-Endpunkt. */
export function cachedOllamaUrl(): string | null {
  return sessionUrl;
}

/** Einen geprüften Endpunkt für die Session merken (null löscht ihn). */
export function rememberOllamaUrl(url: string | null): void {
  sessionUrl = url ? url.replace(/\/+$/, "") : null;
}

/** Nur für Tests: den Session-Treffer vergessen. */
export function resetOllamaUrlCache(): void {
  sessionUrl = null;
}

function bareHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[|\]$/g, "");
}

/** Ist die URL ein lokaler Kandidat, bei dem sich der Multi-Host-Fallback lohnt? */
export function isLocalOllamaUrl(url: string): boolean {
  try {
    const host = bareHost(new URL(url).hostname);
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0.0.0.0" || host === "::";
  } catch {
    return false;
  }
}

/**
 * Normalisiert OLLAMA_HOST & Co. zu einer echten HTTP-Basis-URL:
 * `0.0.0.0:11434` wird zu `http://127.0.0.1:11434` (0.0.0.0 ist eine
 * Bind-Adresse und als Ziel nicht sinnvoll), `[::1]:11434` bleibt IPv6,
 * nackte Hosts bekommen Schema und Ollama-Port.
 *
 * Ungeklammerte IPv6-Adressen gelten komplett als Host (mit Default-Port) –
 * wer einen anderen Port will, schreibt ihn in Klammern: `[::1]:11434`.
 */
export function normalizeOllamaHost(raw?: string | null): string | null {
  const value = raw?.trim();
  if (!value) return null;
  const hadScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value);
  let candidate = value;
  if (!hadScheme) {
    if (candidate.startsWith("[")) {
      candidate = `http://${candidate}`;
    } else if ((candidate.match(/:/g) ?? []).length > 1) {
      candidate = `http://[${candidate}]:${DEFAULT_OLLAMA_PORT}`;
    } else {
      candidate = `http://${candidate}`;
    }
  }
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const plain = bareHost(url.hostname);
  const host = plain === "0.0.0.0" ? "127.0.0.1" : plain === "::" ? "[::1]" : plain.includes(":") ? `[${plain}]` : plain;
  // Ob der Nutzer wirklich einen Port geschrieben hat, verrät die Autorität –
  // die URL-API entfernt Default-Ports (http 80, https 443) stillschweigend.
  const authority = candidate.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").split(/[/?#]/)[0];
  const explicitPort = /:\d+$/.test(authority);
  const localish =
    plain === "0.0.0.0" || plain === "::" || plain === "::1" || plain === "127.0.0.1" || plain === "localhost";
  let port = url.port;
  if (!port && !explicitPort && (!hadScheme || localish || url.protocol === "http:")) {
    port = String(DEFAULT_OLLAMA_PORT);
  }
  return `${url.protocol}//${host}${port ? `:${port}` : ""}`;
}

/**
 * Alle sinnvollen Endpunkte in Probe-Reihenfolge: OLLAMA_HOST, OLLAMA_BASE_URL,
 * die konfigurierte URL und – nur bei Ollama-typischem Port – IPv4 plus IPv6.
 * Ein ausdrücklich konfigurierter Fremd-Port (z. B. 127.0.0.1:9 in Tests) wird
 * respektiert und nicht heimlich auf 11434 erweitert.
 */
export function ollamaHostCandidates(
  configuredUrl?: string,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const candidates: string[] = [];
  const push = (raw?: string | null): void => {
    const normalized = normalizeOllamaHost(raw);
    if (normalized && !candidates.includes(normalized)) candidates.push(normalized);
  };
  push(env.OLLAMA_HOST);
  push(env.OLLAMA_BASE_URL);
  push(configuredUrl);
  const usesDefaultPort = candidates.some((url) => {
    try {
      const port = new URL(url).port;
      return port === "" || port === String(DEFAULT_OLLAMA_PORT);
    } catch {
      return false;
    }
  });
  if (usesDefaultPort) {
    push(`http://127.0.0.1:${DEFAULT_OLLAMA_PORT}`);
    push(`http://[::1]:${DEFAULT_OLLAMA_PORT}`);
  }
  return candidates;
}

/** Antwortet der Endpunkt als Ollama? /api/tags oder die Wurzel mit "Ollama is running". */
async function responds(
  baseURL: string,
  timeoutMs: number,
  fetchImpl: OllamaFetchLike,
): Promise<boolean> {
  const base = baseURL.replace(/\/+$/, "");
  try {
    const tags = await fetchImpl(`${base}/api/tags`, { signal: AbortSignal.timeout(timeoutMs) });
    if (tags.ok) return true;
  } catch {
    // Zweite Chance über die Wurzel – manche Proxys blocken /api/tags.
  }
  try {
    const root = await fetchImpl(`${base}/`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!root.ok) return false;
    const text = root.text ? await root.text().catch(() => "") : "";
    return /ollama is running/i.test(text);
  } catch {
    return false;
  }
}

export interface ResolveOllamaUrlOptions {
  /** Probe-Timeout pro Adresse (Default 2500 ms). */
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: OllamaFetchLike;
  /** Nur für Tests: den Session-Cache ignorieren (Treffer werden trotzdem gemerkt). */
  fresh?: boolean;
}

/**
 * Liefert die erste erreichbare Ollama-URL oder null.
 *
 * Reihenfolge: Session-Treffer, OLLAMA_HOST/OLLAMA_BASE_URL, configuredUrl,
 * IPv4, IPv6. Alle Kandidaten werden parallel angestoßen, aber in dieser
 * Prioritätsreihenfolge einsammelt – der schlimmste Fall kostet so nur ein
 * Timeout statt vier hintereinander.
 */
export async function resolveWorkingOllamaUrl(
  configuredUrl?: string,
  options: ResolveOllamaUrlOptions = {},
): Promise<string | null> {
  const timeoutMs = options.timeoutMs ?? OLLAMA_PROBE_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const env = options.env ?? process.env;

  // Erst der Session-Treffer: eine kurze Probe bestätigt ihn, sonst neu suchen.
  if (sessionUrl && !options.fresh) {
    const cached = sessionUrl;
    if (await responds(cached, timeoutMs, fetchImpl)) return cached;
    sessionUrl = null;
  }

  const candidates = ollamaHostCandidates(configuredUrl, env);
  if (candidates.length === 0) return null;
  const probes = candidates.map((url) => responds(url, timeoutMs, fetchImpl));
  for (let index = 0; index < candidates.length; index++) {
    if (await probes[index]) {
      sessionUrl = candidates[index];
      return sessionUrl;
    }
  }
  return null;
}

/** Wartet nach einem bind-Konflikt bis zu 8 s, ob das Backend doch noch antwortet. */
export interface OllamaBindWaitOptions {
  baseURL: string;
  resolveUrl?: (baseURL: string) => Promise<string | null>;
  timeoutMs?: number;
  pollIntervalMs?: number;
  signal?: AbortSignal;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Die Windows-Ollama-Tray-App hält den Port oft schon, während ihr Backend
 * noch 2–4 Sekunden lädt. Nach einem bind-Fehler deshalb weiter pollend
 * warten statt sofort aufzugeben.
 */
export async function waitForOllamaAfterBind(options: OllamaBindWaitOptions): Promise<string | null> {
  const resolveUrl =
    options.resolveUrl ?? ((baseURL: string) => resolveWorkingOllamaUrl(baseURL, { timeoutMs: 1000 }));
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + (options.timeoutMs ?? 8000);
  while (now() < deadline) {
    if (options.signal?.aborted) {
      const error = new Error("aborted");
      error.name = "AbortError";
      throw error;
    }
    const url = await resolveUrl(options.baseURL);
    if (url) return url;
    await sleep(options.pollIntervalMs ?? 500);
  }
  return null;
}

/** Steckt im `ollama serve`-Log ein belegter Port? */
export function isOllamaBindError(logText: string): boolean {
  return OLLAMA_BIND_ERROR.test(logText);
}
