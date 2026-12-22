import { closeSync, openSync, readFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "../lib/proc.js";
import { ollamaBaseURL, type CkConfig } from "./config.js";
import {
  OLLAMA_PORT_BLOCKED_HINT,
  isLocalOllamaUrl,
  isOllamaBindError,
  resolveWorkingOllamaUrl,
} from "./ollamaEndpoint.js";

// Zentraler Endpunkt-Helfer für alle Ollama-Aufrufe (Provider, Manager, Setup, Sidebar).
export {
  cachedOllamaUrl,
  normalizeOllamaHost,
  resetOllamaUrlCache,
  resolveWorkingOllamaUrl,
} from "./ollamaEndpoint.js";

/** So lange warten wir nach dem Start von `ollama serve` auf einen antwortenden Port. */
const START_TIMEOUT_MS = 10_000;
/** Nach einem bind-Konflikt: so lange kann das Tray-Backend noch hochfahren. */
const BIND_WAIT_MS = 8000;
const POLL_INTERVAL_MS = 500;

export type OllamaStatus = "running" | "started" | "unavailable" | "remote";

let lastServeIssue: string | null = null;

/** Letzte konkrete Ollama-Startdiagnose (z. B. belegter Port) – null, wenn keine. */
export function ollamaServeIssue(): string | null {
  return lastServeIssue;
}

/**
 * Stellt sicher, dass ein lokaler Ollama-Server erreichbar ist:
 * Multi-Host-Probe (IPv4, IPv6, OLLAMA_HOST), sonst `ollama serve` detached
 * starten und bis zu 10 Sekunden auf den Port warten. Ist der Port zwar belegt,
 * aber das Backend braucht noch, wird nach dem bind-Fehler bis zu 8 Sekunden
 * weiter gepollt. Remote-URLs bleiben unangetastet.
 */
export async function ensureOllamaRunning(config: CkConfig): Promise<OllamaStatus> {
  if (config.provider !== "ollama") return "running";

  const baseURL = ollamaBaseURL(config);
  try {
    new URL(baseURL);
  } catch {
    return "unavailable";
  }
  if (!isLocalOllamaUrl(baseURL)) return "remote";
  if (await resolveWorkingOllamaUrl(baseURL)) return "running";

  lastServeIssue = null;
  const logPath = join(tmpdir(), `openkot-ollama-serve-${process.pid}-${Date.now().toString(36)}.log`);
  let logFd: number | null = null;
  try {
    logFd = openSync(logPath, "w");
    const child = spawn("ollama", ["serve"], {
      detached: true,
      stdio: ["ignore", logFd, logFd],
      windowsHide: true,
    });
    child.once("error", () => {
      // z. B. ENOENT – ollama ist gar nicht installiert; das Warten meldet es.
    });
    child.unref();
  } catch {
    return "unavailable";
  } finally {
    if (logFd !== null) {
      try {
        closeSync(logFd);
      } catch {
        // Schon geschlossen – egal.
      }
    }
  }

  const readLog = (): string => {
    try {
      return readFileSync(logPath, "utf8");
    } catch {
      return "";
    }
  };
  try {
    const deadline = Date.now() + START_TIMEOUT_MS;
    let bindSince: number | null = null;
    while (Date.now() < deadline) {
      if (await resolveWorkingOllamaUrl(baseURL, { timeoutMs: 1000 })) {
        return bindSince === null ? "started" : "running";
      }
      if (bindSince === null && isOllamaBindError(readLog())) bindSince = Date.now();
      if (bindSince !== null && Date.now() - bindSince >= BIND_WAIT_MS) {
        lastServeIssue = OLLAMA_PORT_BLOCKED_HINT;
        return "unavailable";
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
    if (isOllamaBindError(readLog())) lastServeIssue = OLLAMA_PORT_BLOCKED_HINT;
    return "unavailable";
  } finally {
    try {
      unlinkSync(logPath);
    } catch {
      // Windows hält die Datei, solange der Server schreibt – Temp räumt auf.
    }
  }
}

// ── Ollama-API für den Model-Hub ────────────────────────────────────────

/** Ein lokal installiertes Modell aus GET /api/tags. */
export interface OllamaModel {
  name: string;
  size: number;
  modifiedAt?: string;
}

/** Eine NDJSON-Zeile aus dem Pull-Stream (POST /api/pull). */
export interface PullProgress {
  status: string;
  total?: number;
  completed?: number;
  /** Digest des Layers – Grundlage für den aggregierten Fortschritt. */
  digest?: string;
  error?: string;
}

/** Geglättete Download-Kennzahlen eines Pulls. */
export interface PullRate {
  /** Effektive Rate in Bytes/Sekunde (0 während der Aufwärmphase). */
  speed: number;
  /** Restzeit in Sekunden – null, solange Rate oder Gesamtgröße fehlen. */
  etaSeconds: number | null;
}

export interface PullRateMeterOptions {
  now?: () => number;
  /** Zeitfenster der gleitenden Rate (Default 3 s). */
  windowMs?: number;
  /** Vor dieser Messzeit wird keine Rate gemeldet (Default 1,5 s). */
  warmupMs?: number;
  /** Gewicht der neuesten Fensterrate in der EMA (Default 0,25). */
  emaAlpha?: number;
}

/** Fenster für die effektive Rate – gegen Burst-Chunks von Ollama. */
const RATE_WINDOW_MS = 3000;
/** Vor dieser Messzeit gibt es keine Rate – der erste Chunk wäre sonst ein Ausreißer. */
const RATE_WARMUP_MS = 1500;
/** Leichte EMA über der Fensterrate: ruhig, aber noch reagierend. */
const RATE_EMA_ALPHA = 0.25;

/**
 * Misst die echte Downloadrate eines Ollama-Pulls.
 *
 * Ollama meldet `completed` pro Layer und in Bursts: mal 200 MB in 50 ms, dann
 * wieder normale Chunks oder ein Layer-Wechsel. Ein rohes Delta zwischen zwei
 * Meldungen ergäbe absurde Werte (200 MB / 50 ms = 4000 MB/s). Deshalb:
 *  - aggregierte Bytes über alle Layer, monoton geklemmt – ein Layer-Wechsel
 *    zählt nie rückwärts,
 *  - gleitendes 3-Sekunden-Fenster statt Momentan-Delta,
 *  - die kleinere von Fenster- und Gesamtrate (nie einen Burst hochrechnen),
 *  - leichte EMA darüber und 1,5 s Aufwärmphase.
 */
export class PullRateMeter {
  private readonly now: () => number;
  private readonly windowMs: number;
  private readonly warmupMs: number;
  private readonly emaAlpha: number;
  private samples: Array<{ at: number; bytes: number }> = [];
  private startedAt: number | null = null;
  private startBytes = 0;
  private lastBytes = 0;
  private ema = 0;

  constructor(options: PullRateMeterOptions = {}) {
    this.now = options.now ?? Date.now;
    this.windowMs = options.windowMs ?? RATE_WINDOW_MS;
    this.warmupMs = options.warmupMs ?? RATE_WARMUP_MS;
    this.emaAlpha = options.emaAlpha ?? RATE_EMA_ALPHA;
  }

  /** Zurück auf null – z. B. bevor ein neuer Pull beginnt. */
  reset(): void {
    this.samples = [];
    this.startedAt = null;
    this.startBytes = 0;
    this.lastBytes = 0;
    this.ema = 0;
  }

  /** Letzte geglättete Rate in Bytes/Sekunde. */
  get speed(): number {
    return this.ema;
  }

  /** Neuen (über alle Layer aggregierten) Stand melden; liefert Rate und Restzeit. */
  sample(completedBytes: number, totalBytes = 0): PullRate {
    const at = this.now();
    const reported = Number.isFinite(completedBytes)
      ? Math.max(0, completedBytes)
      : this.lastBytes;
    // Gepufferte Chunks oder Layer-Wechsel: nie rückwärts, nie negativ.
    const bytes = Math.max(this.lastBytes, reported);
    this.lastBytes = bytes;
    if (this.startedAt === null) {
      this.startedAt = at;
      this.startBytes = bytes;
    }
    const last = this.samples[this.samples.length - 1];
    if (!last || at > last.at || bytes > last.bytes) this.samples.push({ at, bytes });
    // Fenster beschneiden, aber einen Anker behalten – sonst wären es null Sekunden.
    while (this.samples.length > 2 && this.samples[1].at <= at - this.windowMs) this.samples.shift();

    const elapsedMs = at - this.startedAt;
    if (elapsedMs < this.warmupMs) return { speed: 0, etaSeconds: null };
    const overallRate = (bytes - this.startBytes) / (elapsedMs / 1000);
    const first = this.samples[0];
    const windowSeconds = (at - first.at) / 1000;
    const windowRate = windowSeconds > 0 ? (bytes - first.bytes) / windowSeconds : overallRate;
    // Die kleinere der beiden Raten zeigt nie einen Burst-Ausreißer; bei einer
    // Pause (Fenster ohne Fortschritt) bleibt die Gesamtrate als ruhiger Wert.
    const rawRate = windowRate > 0 ? Math.min(windowRate, overallRate) : overallRate;
    this.ema = this.ema === 0 ? rawRate : this.ema * (1 - this.emaAlpha) + rawRate * this.emaAlpha;
    const etaSeconds =
      this.ema > 0 && totalBytes > bytes ? Math.max(0, Math.round((totalBytes - bytes) / this.ema)) : null;
    return { speed: this.ema, etaSeconds };
  }
}

/** Listet die lokal installierten Modelle – wirft, wenn Ollama nicht antwortet. */
export async function listOllamaModels(baseURL: string): Promise<OllamaModel[]> {
  const response = await fetch(`${baseURL}/api/tags`, { signal: AbortSignal.timeout(2500) });
  if (!response.ok) throw new Error(`Ollama antwortet mit HTTP ${response.status}`);
  const json = (await response.json()) as {
    models?: Array<{ name?: unknown; model?: unknown; size?: unknown; modified_at?: unknown }>;
  };
  return (json.models ?? [])
    .map((entry) => ({
      name: typeof entry.name === "string" ? entry.name : typeof entry.model === "string" ? entry.model : "",
      size: typeof entry.size === "number" ? entry.size : 0,
      modifiedAt: typeof entry.modified_at === "string" ? entry.modified_at : undefined,
    }))
    .filter((entry) => entry.name.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Parst eine Stream-Zeile – null bei Leerlauf oder kaputtem JSON. */
export function parsePullLine(line: string): PullProgress | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as {
      status?: unknown;
      total?: unknown;
      completed?: unknown;
      digest?: unknown;
      error?: unknown;
    };
    return {
      status: typeof parsed.status === "string" ? parsed.status : "pulling",
      total: typeof parsed.total === "number" ? parsed.total : undefined,
      completed: typeof parsed.completed === "number" ? parsed.completed : undefined,
      digest: typeof parsed.digest === "string" ? parsed.digest : undefined,
      error: typeof parsed.error === "string" ? parsed.error : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Lädt ein Modell über den Ollama-Pull-Stream und meldet Fortschritt live.
 * Bricht sauber ab, wenn das Signal feuert.
 */
export async function pullOllamaModel(
  baseURL: string,
  model: string,
  onProgress: (progress: PullProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(`${baseURL}/api/pull`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, stream: true }),
    signal,
  });
  if (!response.ok || !response.body) throw new Error(`Ollama antwortet mit HTTP ${response.status}`);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const handle = (line: string): void => {
    const progress = parsePullLine(line);
    if (!progress) return;
    if (progress.error) throw new Error(progress.error);
    onProgress(progress);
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
        handle(line);
      }
    }
    if (buffer.trim()) handle(buffer);
  } finally {
    reader.releaseLock();
  }
}
