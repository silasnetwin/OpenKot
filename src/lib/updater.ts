import { spawn } from "./proc.js";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configDir } from "../agent/config.js";
import { openKotVersionNumber } from "./banner.js";
import { invalidateFileCache, readTextCached } from "./fileCache.js";

/**
 * Auto-Updater: prüft die npm-Registry auf eine neuere Version, zeigt den
 * Hinweis auf dem Startscreen und installiert per /update bzw. ok update –
 * je nach Installationsart per Git (pull, install, build, link) oder per
 * `npm install -g openkot@latest`.
 */

export const UPDATE_REGISTRY_URL = "https://registry.npmjs.org/openkot/latest";

/** Registry-Adresse, per Umgebungsvariable überschreibbar (Spiegel, Tests). */
export function updateRegistryUrl(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.OPENKOT_UPDATE_URL?.trim();
  return override ? override : UPDATE_REGISTRY_URL;
}

/**
 * Darf beim Start automatisch nach Updates geschaut werden?
 * OPENKOT_NO_UPDATE_CHECK=1 schaltet hart aus, config.updateCheck=false leise.
 */
export function updateCheckEnabled(
  config?: { updateCheck?: boolean } | null,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env.OPENKOT_NO_UPDATE_CHECK === "1") return false;
  return config?.updateCheck !== false;
}

export interface UpdateInfo {
  current: string;
  latest: string;
  available: boolean;
  checkedAt: number;
  source: "remote" | "cache" | "error";
  error?: string;
}

// ── Versionen vergleichen ─────────────────────────────────────────────

interface ParsedVersion {
  parts: number[];
  prerelease: string | null;
}

export function parseVersion(value: string): ParsedVersion {
  const clean = value.trim().replace(/^v/i, "").split("+")[0];
  const [core, ...pre] = clean.split("-");
  const parts = core
    .split(".")
    .map((part) => Number.parseInt(part, 10))
    .map((part) => (Number.isFinite(part) ? part : 0));
  while (parts.length < 3) parts.push(0);
  return { parts, prerelease: pre.length > 0 ? pre.join("-") : null };
}

/** -1 = a älter, 0 = gleich, 1 = a neuer (SemVer, v-Präfix erlaubt). */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  const length = Math.max(left.parts.length, right.parts.length);
  for (let index = 0; index < length; index++) {
    const diff = (left.parts[index] ?? 0) - (right.parts[index] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  if (left.prerelease === right.prerelease) return 0;
  if (left.prerelease === null) return 1;
  if (right.prerelease === null) return -1;
  return left.prerelease.localeCompare(right.prerelease) > 0 ? 1 : -1;
}

/** Ist latest echt neuer als current? (Gleiche Version = kein Update.) */
export function updateAvailable(current: string, latest: string): boolean {
  return compareVersions(latest, current) > 0;
}

// ── Versionscheck (mit kurzem Cache) ─────────────────────────────────

interface UpdateCache {
  at: number;
  latest: string;
}

/** Höchstens alle 6 Stunden im Hintergrund nachsehen – die Registry ändert sich selten. */
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

function defaultCachePath(): string {
  return join(configDir(), "update-check.json");
}

function readUpdateCache(path: string): UpdateCache | null {
  const raw = readTextCached(path);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<UpdateCache>;
    if (typeof parsed.at === "number" && typeof parsed.latest === "string" && parsed.latest) {
      return { at: parsed.at, latest: parsed.latest };
    }
  } catch {
    // Kaputte Cache-Datei – einfach ignorieren.
  }
  return null;
}

function writeUpdateCache(path: string, latest: string): void {
  try {
    mkdirSync(configDir(), { recursive: true, mode: 0o700 });
    writeFileSync(path, `${JSON.stringify({ at: Date.now(), latest }, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    invalidateFileCache(path);
  } catch {
    // Kein Schreibrecht – der Check läuft dann eben jedes Mal.
  }
}

export interface CheckForUpdateOptions {
  /** Aktuell installierte Version (Default: package.json). */
  current?: string;
  /** Für Tests: eigener fetch. */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Cache benutzen (Default true). */
  useCache?: boolean;
  /** null deaktiviert den Cache (Tests), sonst Pfad. */
  cachePath?: string | null;
}

/**
 * Fragt das Repo-Manifest ab und vergleicht mit der lokalen Version.
 * Wirft nie: Offline/Fehler heißt schlicht "kein Update bekannt".
 */
export async function checkForUpdate(options: CheckForUpdateOptions = {}): Promise<UpdateInfo> {
  const current = options.current ?? openKotVersionNumber();
  const cachePath = options.cachePath === undefined ? defaultCachePath() : options.cachePath;
  const now = Date.now();

  if (options.useCache !== false && cachePath) {
    const cache = readUpdateCache(cachePath);
    if (cache && now - cache.at < CACHE_TTL_MS) {
      return {
        current,
        latest: cache.latest,
        available: updateAvailable(current, cache.latest),
        checkedAt: cache.at,
        source: "cache",
      };
    }
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(updateRegistryUrl(), {
      headers: { "User-Agent": `openkot/${current}`, Accept: "application/json" },
      signal: AbortSignal.timeout(options.timeoutMs ?? 3_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = (await response.json()) as { version?: unknown };
    const latest = typeof payload.version === "string" ? payload.version.trim() : "";
    if (!latest) throw new Error("keine Version in der Registry");
    if (cachePath) writeUpdateCache(cachePath, latest);
    return { current, latest, available: updateAvailable(current, latest), checkedAt: now, source: "remote" };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (cachePath) {
      const cache = readUpdateCache(cachePath);
      if (cache) {
        return {
          current,
          latest: cache.latest,
          available: updateAvailable(current, cache.latest),
          checkedAt: cache.at,
          source: "cache",
          error: message,
        };
      }
    }
    return { current, latest: current, available: false, checkedAt: now, source: "error", error: message };
  }
}

// ── Installation aktualisieren ───────────────────────────────────────

/** Standard-Installationsordner der Installer-Skripte. */
export function installDir(home = homedir()): string {
  return join(home, ".openkot", "app");
}

/** Ist die Installation ein Git-Checkout (dann ist ein Update möglich)? */
export function isGitInstall(dir = installDir()): boolean {
  return existsSync(join(dir, ".git"));
}

/** Repo, aus dem dieser Prozess läuft (dist/lib → ../..). */
export function runningInstallDir(): string {
  try {
    return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  } catch {
    return installDir();
  }
}

/**
 * Wo soll aktualisiert werden? Bevorzugt die echte Installation
 * (~/.openkot/app), sonst der laufende Git-Checkout (Entwicklung).
 */
export function resolveUpdateDir(): string | null {
  const install = detectInstallKind();
  return install.kind === "git" ? install.dir : null;
}

export type InstallKind = "git" | "npm" | "unknown";

export interface InstallInfo {
  kind: InstallKind;
  /** Ordner des Git-Checkouts – nur bei kind "git". */
  dir: string | null;
  /** Verständlicher Text für die Bestätigung (keine Fachbegriffe). */
  detail: string;
}

/**
 * Erkennt, wie openKot installiert ist: bevorzugt ein Git-Checkout
 * (~/.openkot/app oder das laufende Repo), sonst eine globale npm-Installation.
 * Ordner sind für Tests überschreibbar.
 */
export function detectInstallKind(options: { installedDir?: string; runningDir?: string } = {}): InstallInfo {
  const installed = options.installedDir ?? installDir();
  if (isGitInstall(installed)) {
    return { kind: "git", dir: installed, detail: `Git-Installation in ${installed}` };
  }
  const running = options.runningDir ?? runningInstallDir();
  if (isGitInstall(running)) {
    return { kind: "git", dir: running, detail: `Git-Checkout in ${running}` };
  }
  return { kind: "npm", dir: null, detail: "npm-Installation (global)" };
}

export interface UpdateStep {
  label: string;
  command: string;
  args: string[];
}

export interface UpdateStepResult {
  label: string;
  ok: boolean;
  code: number | null;
  output: string;
}

/** Dieselbe Reihenfolge wie install.ps1/install.sh. */
export function updateSteps(dir = installDir()): UpdateStep[] {
  return [
    { label: "git pull --ff-only", command: "git", args: ["-C", dir, "pull", "--ff-only"] },
    { label: "npm install", command: "npm", args: ["install"] },
    { label: "npm run build", command: "npm", args: ["run", "build"] },
    { label: "npm link", command: "npm", args: ["link"] },
  ];
}

/** Globale npm-Installation aktualisieren – läuft geschützt über proc.ts. */
export function npmUpdateStep(): UpdateStep {
  return { label: "npm install -g openkot@latest", command: "npm", args: ["install", "-g", "openkot@latest"] };
}

/** Passende Update-Schritte für die erkannte Installationsart. */
export function updateStepsFor(install: InstallInfo): UpdateStep[] {
  return install.kind === "git" && install.dir ? updateSteps(install.dir) : [npmUpdateStep()];
}

function runStep(step: UpdateStep, cwd: string): Promise<UpdateStepResult> {
  return new Promise((resolvePromise) => {
    let output = "";
    let settled = false;
    const finish = (code: number | null, error?: Error): void => {
      if (settled) return;
      settled = true;
      if (error) output = `${output}\n${error.message}`.trim();
      resolvePromise({ label: step.label, ok: code === 0, code, output: output.slice(-6000) });
    };
    let child: ReturnType<typeof spawn>;
    try {
      // cross-spawn löst npm/npx unter Windows zuverlässig zu .cmd auf.
      child = spawn(step.command, step.args, { cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (error) {
      finish(null, error as Error);
      return;
    }
    child.stdout?.on("data", (chunk: Buffer | string) => {
      output = `${output}${String(chunk)}`.slice(-8000);
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      output = `${output}${String(chunk)}`.slice(-8000);
    });
    child.on("error", (error: Error) => finish(null, error));
    child.on("close", (code: number | null) => finish(code));
  });
}

export interface RunUpdateOptions {
  /** Erkannte Installationsart; ohne Angabe wird sie automatisch bestimmt. */
  install?: InstallInfo;
  onStep?: (step: UpdateStep, phase: "start" | "done" | "failed") => void;
}

export interface RunUpdateResult {
  ok: boolean;
  install: InstallInfo;
  steps: UpdateStepResult[];
}

/**
 * Führt die zur Installationsart passenden Update-Schritte aus (Git-Checkout
 * oder globale npm-Installation); bricht beim ersten Fehler ab.
 */
export async function runUpdate(options: RunUpdateOptions = {}): Promise<RunUpdateResult> {
  const install = options.install ?? detectInstallKind();
  const steps = updateStepsFor(install);
  // Git-Schritte laufen im Checkout, die globale npm-Installation egal wo.
  const cwd = install.kind === "git" && install.dir ? install.dir : process.cwd();
  const results: UpdateStepResult[] = [];
  for (const step of steps) {
    options.onStep?.(step, "start");
    const result = await runStep(step, cwd);
    results.push(result);
    options.onStep?.(step, result.ok ? "done" : "failed");
    if (!result.ok) return { ok: false, install, steps: results };
  }
  return { ok: true, install, steps: results };
}
