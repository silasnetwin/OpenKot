/**
 * Selbstständige Ollama-Verwaltung über die lokale HTTP-API – ganz ohne
 * Subprozesse (also ohne aufblitzende Konsolenfenster): Modelle anzeigen,
 * aus dem VRAM entladen (keep_alive: 0) und gezielt vorladen.
 */

export type FetchLike = (
  input: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; text?: () => Promise<string> }>;

export interface OllamaRunningModel {
  name: string;
  /** Gesamtgröße im Speicher (Bytes). */
  size: number;
  /** Davon im VRAM (Bytes). */
  sizeVram: number;
}

export interface OllamaInstalledModel {
  name: string;
  size: number;
}

const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";

function apiBase(baseURL?: string): string {
  return (baseURL ?? DEFAULT_OLLAMA_URL).replace(/\/+$/, "");
}

function fetchOf(fetchImpl?: FetchLike): FetchLike {
  return fetchImpl ?? (fetch as unknown as FetchLike);
}

/** Menschenlesbare Größe: 8.2 GB / 512 MB. */
export function formatModelSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}

/** Aktuell geladene Modelle (GET /api/ps). */
export async function getRunningOllamaModels(
  baseURL?: string,
  fetchImpl?: FetchLike,
): Promise<OllamaRunningModel[]> {
  const response = await fetchOf(fetchImpl)(`${apiBase(baseURL)}/api/ps`);
  if (!response.ok) throw new Error(`Ollama /api/ps fehlgeschlagen (HTTP ${response.status})`);
  const payload = (await response.json()) as {
    models?: Array<{ name?: string; model?: string; size?: number; size_vram?: number }>;
  };
  return (payload.models ?? []).map((entry) => ({
    name: entry.name ?? entry.model ?? "?",
    size: entry.size ?? 0,
    sizeVram: entry.size_vram ?? 0,
  }));
}

/** Alle lokal installierten Modelle (GET /api/tags). */
export async function listOllamaTags(baseURL?: string, fetchImpl?: FetchLike): Promise<OllamaInstalledModel[]> {
  const response = await fetchOf(fetchImpl)(`${apiBase(baseURL)}/api/tags`);
  if (!response.ok) throw new Error(`Ollama /api/tags fehlgeschlagen (HTTP ${response.status})`);
  const payload = (await response.json()) as {
    models?: Array<{ name?: string; model?: string; size?: number }>;
  };
  return (payload.models ?? []).map((entry) => ({
    name: entry.name ?? entry.model ?? "?",
    size: entry.size ?? 0,
  }));
}

/** Ein Modell (oder alle geladenen) sofort aus dem Speicher entladen. */
export async function stopOllamaModels(
  baseURL?: string,
  model?: string,
  fetchImpl?: FetchLike,
): Promise<string[]> {
  const targets = model ? [model] : (await getRunningOllamaModels(baseURL, fetchImpl)).map((entry) => entry.name);
  for (const name of targets) {
    await fetchOf(fetchImpl)(`${apiBase(baseURL)}/api/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: name, keep_alive: 0 }),
    });
  }
  return targets;
}

/** Ein Modell gezielt vorladen (bleibt 10 Minuten im Speicher). */
export async function warmOllamaModel(
  baseURL: string | undefined,
  model: string,
  fetchImpl?: FetchLike,
): Promise<void> {
  await fetchOf(fetchImpl)(`${apiBase(baseURL)}/api/generate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, keep_alive: "10m" }),
  });
}

/** Die kleinsten installierten Modelle – konkrete Ausweich-Vorschläge bei VRAM-Mangel. */
export async function smallestOllamaModels(
  baseURL?: string,
  limit = 3,
  fetchImpl?: FetchLike,
): Promise<string[]> {
  const models = await listOllamaTags(baseURL, fetchImpl);
  return [...models]
    .sort((a, b) => a.size - b.size)
    .slice(0, limit)
    .map((entry) => entry.name);
}

/**
 * Slash-/Tool-Aktion: ps, list, stop [modell], warm <modell>.
 * Liefert die Zeilen für Chat-Log bzw. Tool-Ergebnis.
 */
export async function ollamaCommand(
  input: string,
  baseURL?: string,
  fetchImpl?: FetchLike,
): Promise<string[]> {
  const [action = "ps", ...rest] = input.trim().split(/\s+/);
  switch (action.toLowerCase()) {
    case "ps": {
      const running = await getRunningOllamaModels(baseURL, fetchImpl);
      const installed = await listOllamaTags(baseURL, fetchImpl).catch(() => []);
      if (running.length === 0) {
        return [`▸ Ollama: kein Modell geladen`, `  Installiert: ${installed.length} Modelle – /models zeigt alle`];
      }
      return [
        `▸ Ollama geladen (${running.length}):`,
        ...running.map(
          (entry) => `  • ${entry.name} · ${formatModelSize(entry.size)} (VRAM ${formatModelSize(entry.sizeVram)})`,
        ),
        `  Installiert: ${installed.length} Modelle – /models zeigt alle`,
      ];
    }
    case "list": {
      const installed = await listOllamaTags(baseURL, fetchImpl);
      if (installed.length === 0) return ["▸ Ollama: keine Modelle installiert"];
      return [
        `▸ Ollama installiert (${installed.length}):`,
        ...installed.map((entry) => `  • ${entry.name} · ${formatModelSize(entry.size)}`),
      ];
    }
    case "stop": {
      const stopped = await stopOllamaModels(baseURL, rest[0], fetchImpl);
      if (stopped.length === 0) return ["✓ Ollama-Speicher freigegeben (war nichts geladen)"];
      return [`✓ Ollama-Speicher freigegeben`, ...stopped.map((name) => `  • ${name} entladen`)];
    }
    case "warm": {
      const model = rest[0];
      if (!model) return ["Fehler: /ollama warm <modell> braucht einen Modellnamen."];
      await warmOllamaModel(baseURL, model, fetchImpl);
      return [`✓ Modell vorgeladen: ${model} (bleibt 10 Minuten im Speicher)`];
    }
    default:
      return [`Unbekannte Aktion: ${action} – nutze ps, list, stop oder warm <modell>.`];
  }
}
