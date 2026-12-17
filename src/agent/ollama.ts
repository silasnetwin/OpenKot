import { spawn } from "node:child_process";
import { ollamaBaseURL, type CkConfig } from "./config.js";
/** Kurzer Probe-Timeout, damit ein hängender Port den Start nicht ausbremst. */
const PROBE_TIMEOUT_MS = 800;
/** So lange warten wir nach dem Start von `ollama serve` auf den Port. */
const START_TIMEOUT_MS = 3000;
const POLL_INTERVAL_MS = 250;

export type OllamaStatus = "running" | "started" | "unavailable" | "remote";

function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0.0.0.0";
}

async function isReachable(baseURL: string): Promise<boolean> {
  try {
    const response = await fetch(`${baseURL}/api/tags`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Stellt sicher, dass ein lokaler Ollama-Server erreichbar ist:
 * kurze Prüfung auf /api/tags, sonst `ollama serve` detached starten
 * und bis zu 3 Sekunden auf den Port warten. Remote-URLs bleiben unangetastet.
 */
export async function ensureOllamaRunning(config: CkConfig): Promise<OllamaStatus> {
  if (config.provider !== "ollama") return "running";

  const baseURL = ollamaBaseURL(config);
  let url: URL;
  try {
    url = new URL(baseURL);
  } catch {
    return "unavailable";
  }
  if (!isLocalHost(url.hostname)) return "remote";
  if (await isReachable(baseURL)) return "running";

  let spawnFailed = false;
  try {
    const child = spawn("ollama", ["serve"], { detached: true, stdio: "ignore", windowsHide: true });
    child.once("error", () => {
      // z. B. ENOENT – ollama ist gar nicht installiert.
      spawnFailed = true;
    });
    child.unref();
  } catch {
    return "unavailable";
  }

  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (spawnFailed) return "unavailable";
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    if (await isReachable(baseURL)) return "started";
  }
  return "unavailable";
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
