import { spawn, spawnSync, resolveOnPath } from "./proc.js";
import { closeSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pullOllamaModel } from "../agent/ollama.js";
import {
  OLLAMA_PORT_BLOCKED_HINT,
  isOllamaBindError,
  resolveWorkingOllamaUrl,
  waitForOllamaAfterBind,
} from "../agent/ollamaEndpoint.js";
import { safeExists, safeIsDirectory } from "./safeFs.js";

// Der Warte-Pfad bei belegtem Port wird hier mitgetestet:
export { OLLAMA_PORT_BLOCKED_HINT, isOllamaBindError, waitForOllamaAfterBind };

/**
 * Vollautomatische Ollama-Einrichtung: installieren (falls nötig), Dienst
 * starten und das empfohlene Modell laden – mit Live-Events für die TUI.
 */

export interface InstallPlan {
  command: string;
  args: string[];
  /** Kurze Beschreibung für die Statuszeile. */
  note: string;
}

/** Plattform-spezifischer Installationsbefehl für Ollama. */
export function ollamaInstallPlan(platform: NodeJS.Platform = process.platform): InstallPlan {
  if (platform === "win32") {
    return {
      command: "winget",
      args: [
        "install",
        "-e",
        "--id",
        "Ollama.Ollama",
        "--accept-package-agreements",
        "--accept-source-agreements",
      ],
      note: "winget installiert Ollama",
    };
  }
  if (platform === "darwin") {
    return { command: "brew", args: ["install", "ollama"], note: "Homebrew installiert Ollama" };
  }
  return {
    command: "sh",
    args: ["-c", "curl -fsSL https://ollama.com/install.sh | sh"],
    note: "Offizielles Install-Skript lädt Ollama",
  };
}

/** Übliche Ollama-Ordner unter Windows – nach frischer Installation noch nicht im PATH. */
export function ollamaPathDirs(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (platform !== "win32") return [];
  const dirs: string[] = [];
  if (env.LOCALAPPDATA) dirs.push(join(env.LOCALAPPDATA, "Programs", "Ollama"));
  dirs.push("C:\\Program Files\\Ollama");
  return dirs;
}

/**
 * Ergänzt den PATH des laufenden Prozesses um die Ollama-Ordner. Sonst findet
 * openKot Ollama nach einer frischen Installation erst nach einem Neustart –
 * bisher brauchte der Nutzer dafür zwei Restarts.
 */
export function ensureOllamaOnPath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const separator = platform === "win32" ? ";" : ":";
  const key = Object.keys(env).find((name) => name.toLowerCase() === "path") ?? "PATH";
  const parts = (env[key] ?? "")
    .split(separator)
    .map((part) => part.replace(/[\\/]+$/, "").toLowerCase())
    .filter(Boolean);
  const added: string[] = [];
  for (const dir of ollamaPathDirs(platform, env)) {
    // Gesperrte Ordner liefern hier einfach false statt EACCES zu werfen.
    if (!safeIsDirectory(dir)) continue;
    const normalized = dir.replace(/[\\/]+$/, "").toLowerCase();
    if (parts.includes(normalized)) continue;
    env[key] = env[key] ? `${env[key]}${separator}${dir}` : dir;
    parts.push(normalized);
    added.push(dir);
  }
  return added;
}

/**
 * Findet die Ollama-Binary – nach einer frischen winget-Installation steckt sie
 * oft noch nicht im PATH des laufenden Prozesses.
 */
export function resolveOllamaBinary(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = safeExists,
): string {
  ensureOllamaOnPath(platform, env);
  const candidates: string[] = [];
  if (platform === "win32") {
    for (const dir of ollamaPathDirs(platform, env)) candidates.push(join(dir, "ollama.exe"));
    candidates.push("ollama");
  } else if (platform === "darwin") {
    candidates.push("/opt/homebrew/bin/ollama", "/usr/local/bin/ollama", "/Applications/Ollama.app/Contents/Resources/ollama", "ollama");
  } else {
    candidates.push("/usr/local/bin/ollama", "/usr/bin/ollama", "ollama");
  }
  for (const candidate of candidates) {
    if (!candidate.includes("/") && !candidate.includes("\\")) return candidate;
    try {
      if (exists(candidate)) return candidate;
    } catch {
      // Gesperrter Ordner (EACCES/EPERM): einfach den nächsten Kandidaten prüfen.
    }
  }
  return "ollama";
}

/** Ist Ollama installiert? (Binary vorhanden und startbar) */
export function isOllamaInstalled(binary = resolveOllamaBinary()): boolean {
  try {
    const result = spawnSync(binary, ["--version"], { stdio: "ignore", windowsHide: true, timeout: 2500 });
    return result.status === 0;
  } catch {
    return false;
  }
}

function abortError(): Error {
  const error = new Error("aborted");
  error.name = "AbortError";
  return error;
}

/** Startet einen Prozess und streamt stdout/stderr zeilenweise weiter. */
function runStreaming(
  command: string,
  args: string[],
  onLine: (line: string) => void,
  signal?: AbortSignal,
): Promise<number> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const child = spawn(command, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let buffer = "";
    const feed = (chunk: Buffer): void => {
      buffer += chunk.toString("utf8");
      let index: number;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, "").trim();
        buffer = buffer.slice(index + 1);
        if (line) onLine(line);
      }
    };
    child.stdout?.on("data", feed);
    child.stderr?.on("data", feed);
    const onAbort = (): void => {
      child.kill();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const cleanup = (): void => {
      signal?.removeEventListener("abort", onAbort);
    };
    child.once("error", (error) => {
      cleanup();
      reject(error);
    });
    child.once("close", (code) => {
      cleanup();
      if (buffer.trim()) onLine(buffer.trim());
      if (signal?.aborted) reject(abortError());
      else resolve(code ?? 1);
    });
  });
}

/** Pfad, unter dem der offizielle Windows-Installer zwischengespeichert wird. */
export function ollamaInstallerPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.TEMP ?? env.TMP ?? tmpdir(), "OllamaSetup.exe");
}

/** Lädt den offiziellen Ollama-Installer nach %TEMP%; true bei Erfolg. */
export async function downloadOllamaInstaller(
  target: string,
  onLine: (line: string) => void,
  signal?: AbortSignal,
): Promise<boolean> {
  const url = "https://ollama.com/download/OllamaSetup.exe";
  try {
    onLine(`Lade den offiziellen Ollama-Installer: ${url}`);
    const response = await fetch(url, { redirect: "follow", signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    writeFileSync(target, Buffer.from(await response.arrayBuffer()));
    onLine(`Installer liegt bereit: ${target}`);
    return true;
  } catch (error) {
    if (signal?.aborted) throw error;
    onLine(`Installer-Download fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

const MANUAL_OLLAMA_HINT =
  "Installiere Ollama manuell von https://ollama.com/download oder wähle [C] Cloud-Modell verbinden.";

/** Windows-Fallback ohne winget: offiziellen Installer herunterladen und still ausführen. */
async function installOllamaViaInstaller(
  onLine: (line: string) => void,
  signal?: AbortSignal,
): Promise<void> {
  const target = ollamaInstallerPath();
  if (!(await downloadOllamaInstaller(target, onLine, signal))) {
    throw new Error(`Ollama konnte nicht automatisch installiert werden. ${MANUAL_OLLAMA_HINT}`);
  }
  onLine("Starte den Ollama-Installer …");
  try {
    const code = await runStreaming(target, ["/VERYSILENT", "/NORESTART"], onLine, signal);
    if (code !== 0) {
      throw new Error(`Der Ollama-Installer ist mit Code ${code} rausgegangen. ${MANUAL_OLLAMA_HINT}`);
    }
  } finally {
    try {
      unlinkSync(target);
    } catch {
      // Installer schon weg oder gesperrt – nicht schlimm.
    }
  }
}

/**
 * Installiert Ollama über die Plattform-Paketverwaltung und streamt den
 * Fortschritt. Fehlt winget (oder meldet es Rechte-Probleme), übernimmt unter
 * Windows der offizielle Installer; danach wird der PATH sofort ergänzt.
 */
export async function installOllama(
  onLine: (line: string) => void,
  signal?: AbortSignal,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  ensureOllamaOnPath(platform);
  if (isOllamaInstalled()) return;

  const plan = ollamaInstallPlan(platform);
  let code: number | null = null;
  if (platform === "win32" && !resolveOnPath("winget")) {
    onLine("winget ist nicht verfügbar – nutze den offiziellen Ollama-Installer.");
  } else {
    onLine(plan.note);
    try {
      code = await runStreaming(plan.command, plan.args, onLine, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      onLine(
        `Installation über ${plan.command} nicht möglich: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (platform === "win32" && code !== 0) {
    // winget fehlt, wurde blockiert oder meldete fehlende Rechte: direkt der Installer.
    await installOllamaViaInstaller(onLine, signal);
  } else if (code !== 0) {
    throw new Error(`${plan.command} ist mit Code ${code} rausgegangen. ${MANUAL_OLLAMA_HINT}`);
  }

  ensureOllamaOnPath(platform);
}

/** Wartet, bis ein Ollama-Endpunkt antwortet (nach Installation/Start großzügig). */
export async function waitForOllama(
  baseURL: string,
  timeoutMs = 30_000,
  signal?: AbortSignal,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw abortError();
    if (await resolveWorkingOllamaUrl(baseURL, { timeoutMs: 1000 })) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

/**
 * Startet `ollama serve` detached (falls nicht schon erreichbar) und wartet auf
 * den Port. Ist der Port schon von der Ollama-Tray-App belegt, wird nach dem
 * bind-Fehler bis zu 8 Sekunden weiter gepollt, statt sofort abzubrechen.
 */
export async function startOllamaServer(
  baseURL: string,
  signal?: AbortSignal,
  timeoutMs = 30_000,
): Promise<boolean> {
  if (await resolveWorkingOllamaUrl(baseURL)) return false;
  const binary = resolveOllamaBinary();
  const logPath = join(tmpdir(), `openkot-ollama-serve-${process.pid}-${Date.now().toString(36)}.log`);
  let logFd: number | null = null;
  try {
    logFd = openSync(logPath, "w");
    const child = spawn(binary, ["serve"], {
      detached: true,
      stdio: ["ignore", logFd, logFd],
      windowsHide: true,
    });
    child.once("error", () => {
      // Fehlt die Binary, scheitert das Warten unten mit einer klaren Meldung.
    });
    child.unref();
  } catch {
    // Warten entscheidet, ob es trotzdem klappt.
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
    const deadline = Date.now() + timeoutMs;
    let bindSince: number | null = null;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw abortError();
      if (await resolveWorkingOllamaUrl(baseURL, { timeoutMs: 1000 })) return true;
      if (bindSince === null && isOllamaBindError(readLog())) bindSince = Date.now();
      if (bindSince !== null) {
        // Port gehört oft schon der Tray-App: ihrem Backend 8 s Zeit geben.
        const url = await waitForOllamaAfterBind({
          baseURL,
          signal,
          timeoutMs: Math.max(0, 8000 - (Date.now() - bindSince)),
          resolveUrl: (url) => resolveWorkingOllamaUrl(url, { timeoutMs: 1000 }),
        });
        if (url) return true;
        throw new Error(OLLAMA_PORT_BLOCKED_HINT);
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  } finally {
    try {
      unlinkSync(logPath);
    } catch {
      // Windows hält die Datei, solange der Server schreibt – Temp räumt auf.
    }
  }
  throw new Error(
    "Ollama antwortet nicht auf Port 11434. Starte es manuell mit `ollama serve` und versuche es erneut.",
  );
}

export interface PullSnapshot {
  status: string;
  percent: number;
  completed: number;
  total: number;
  /** Gemessene Downloadrate in Bytes/Sekunde (geglättet). */
  speed: number;
  /** Geschätzte Restzeit in Sekunden (null, solange unklar). */
  etaSeconds: number | null;
}

export type AutoSetupStepKind = "install" | "start" | "pull" | "done";

export interface AutoSetupStep {
  kind: AutoSetupStepKind;
  /** 1-basiert für „Schritt 2/4“. */
  index: number;
  total: number;
  message: string;
}

export interface AutoSetupOptions {
  model: string;
  baseURL: string;
  signal?: AbortSignal;
  onStep?: (step: AutoSetupStep) => void;
  onPull?: (snapshot: PullSnapshot) => void;
  onLine?: (line: string) => void;
}

export interface AutoSetupResult {
  model: string;
  baseURL: string;
  installedOllama: boolean;
  startedServer: boolean;
}

/** Grober Platz-Check vor dem Download (10 % Puffer für Ollama-Layer). */
export function hasEnoughDiskSpace(freeBytes: number, modelSizeGB: number): boolean {
  if (!Number.isFinite(freeBytes) || freeBytes <= 0) return true; // unbekannt: nicht blockieren
  return freeBytes >= modelSizeGB * 1024 ** 3 * 1.1;
}

/**
 * Der komplette 1-Klick-Weg: installieren → starten → Modell pullen.
 * Meldet jeden Schritt und den aggregierten Pull-Fortschritt über Callbacks.
 */
export async function runAutoSetup(options: AutoSetupOptions): Promise<AutoSetupResult> {
  const { model, baseURL, signal, onStep, onPull, onLine } = options;
  const wasInstalled = isOllamaInstalled();
  const total = wasInstalled ? 3 : 4;
  let index = 1;

  if (!wasInstalled) {
    onStep?.({ kind: "install", index: index++, total, message: "Installiere Ollama …" });
    await installOllama((line) => onLine?.(line), signal);
  }

  onStep?.({ kind: "start", index: index++, total, message: "Starte den Ollama-Dienst …" });
  const startedServer = await startOllamaServer(baseURL, signal);
  // Der gefundene Endpunkt (IPv4 oder IPv6) gilt für alle weiteren Aufrufe.
  const activeBaseURL = (await resolveWorkingOllamaUrl(baseURL)) ?? baseURL;

  onStep?.({ kind: "pull", index: index++, total, message: `Lade ${model} …` });
  const layers = new Map<string, { completed: number; total: number }>();
  let smoothedSpeed = 0;
  let lastCompleted = 0;
  let lastAt = 0;

  await pullOllamaModel(
    activeBaseURL,
    model,
    (progress) => {
      let completed = 0;
      let totalBytes = 0;
      if (progress.total !== undefined && progress.completed !== undefined) {
        layers.set(progress.digest ?? progress.status, {
          completed: progress.completed,
          total: progress.total,
        });
      }
      for (const layer of layers.values()) {
        completed += layer.completed;
        totalBytes += layer.total;
      }
      const now = Date.now();
      if (lastAt > 0 && completed > lastCompleted) {
        const seconds = (now - lastAt) / 1000;
        const instant = (completed - lastCompleted) / Math.max(0.001, seconds);
        // Exponentiell geglättet – der Balken soll ruhig laufen, nicht springen.
        smoothedSpeed = smoothedSpeed === 0 ? instant : smoothedSpeed * 0.65 + instant * 0.35;
        lastCompleted = completed;
        lastAt = now;
      } else if (lastAt === 0) {
        lastCompleted = completed;
        lastAt = now;
      }
      const percent =
        progress.status === "success"
          ? 100
          : totalBytes > 0
            ? Math.min(100, Math.round((completed / totalBytes) * 100))
            : 0;
      const etaSeconds =
        smoothedSpeed > 0 && totalBytes > completed ? Math.round((totalBytes - completed) / smoothedSpeed) : null;
      onPull?.({
        status: progress.status,
        percent,
        completed,
        total: totalBytes,
        speed: smoothedSpeed,
        etaSeconds,
      });
    },
    signal,
  );

  onStep?.({ kind: "done", index: total, total, message: `${model} ist bereit.` });
  return { model, baseURL: activeBaseURL, installedOllama: !wasInstalled, startedServer };
}
