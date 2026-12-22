import { execFile as nodeExecFile, execFileSync as nodeExecFileSync } from "node:child_process";
import { join } from "node:path";
import { safeExists } from "./safeFs.js";
import { spawn as crossSpawn, spawnSync as crossSpawnSync } from "cross-spawn";
import type {
  ChildProcess,
  ExecFileOptions,
  ExecFileSyncOptions,
  SpawnOptions,
  SpawnSyncOptions,
  SpawnSyncReturns,
} from "node:child_process";

/**
 * Einziger Ort für Kindprozess-Aufrufe in openKot (node:child_process oder
 * cross-spawn). Jeder Prozess startet unter Windows ohne aufblitzendes
 * Konsolenfenster (windowsHide: true) – sonst sieht man bei Git, Ripgrep,
 * Clipboard, runCommand & Co. ständig leere PowerShell-Fenster aufblitzen.
 */

const hidden = <T extends object>(options: T | undefined): T & { windowsHide: true } =>
  ({ windowsHide: true, ...(options ?? {}) }) as T & { windowsHide: true };

/** Shell-Binaries, die im Hintergrund nie gestartet werden dürfen. */
const SHELL_BINARY = /^(?:powershell|pwsh|cmd)(?:\.exe)?$/i;

/**
 * Befehle, die als Server oder Watcher absichtlich dauerhaft laufen würden.
 * Ohne Erkennung würde runCommand endlos auf das Prozessende warten und die
 * TUI einfrieren lassen (Bug-Report: `npx serve .` nach 26 Minuten „stuck").
 */
const LONG_RUNNING_PATTERNS: readonly RegExp[] = [
  // Direkt aufgerufene Server-Binaries: npx serve ., http-server -p 3000 …
  // (npx/pnpm dlx davor stört nicht – das Binary selbst zählt.)
  /(?:^|[\s;&|])(?:serve|http-server|live-server|json-server|webpack-dev-server|nodemon)(?=\s|$)/i,
  // npm-/pnpm-/yarn-Skripte, die typischerweise dauerhaft laufen
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve|watch)\b/i,
  // Dev-Server der großen Frameworks
  /\bnext\s+dev\b/i,
  /\bnuxt\s+dev\b/i,
  /\b(?:astro|remix|ng|svelte-kit)\s+(?:dev|serve)\b/i,
  // vite ist ein Server – außer bei einmaligen Läufen wie build/optimize
  /\bvite\b(?!\s+(?:build|optimize)\b)/i,
  // Python/PHP-Server
  /\b(?:python[23]?|py)\s+-m\s+http\.server\b/i,
  /\b(?:uvicorn|gunicorn)\b/i,
  /\bphp\s+-S\b/i,
  // Watcher, die nie von selbst enden
  /\btsc\b[^;&|]*(?:--watch|-w)\b/i,
  /\b(?:webpack|esbuild|rollup|tailwindcss)\b[^;&|]*--watch\b/i,
  /\bdotnet\s+watch\b/i,
];

/** Startet der Befehl einen Server/Watcher, der nie von selbst endet? */
export function isLongRunningCommand(command: string): boolean {
  return LONG_RUNNING_PATTERNS.some((pattern) => pattern.test(command));
}

/** Startet das Kommando eine Shell? (nur für bewusste User-Commands erlaubt) */
export function isShellCommand(command: string): boolean {
  const base = command.split(/[\\/]/).pop() ?? command;
  return SHELL_BINARY.test(base);
}

/**
 * Fehlertext, wenn ein Hintergrund-Scan eine Shell starten will – sonst null.
 * Hintergrundarbeit (GPU-Scan, Dienste-Checks, MCP) darf unter Windows nie
 * powershell/pwsh/cmd öffnen; nur explizite User-Commands dürfen das.
 */
export function backgroundShellError(
  command: string,
  options: { background?: boolean } = {},
): string | null {
  if (!options.background || !isShellCommand(command)) return null;
  return `Hintergrundprozess darf keine Shell starten: ${command}`;
}

/** Optionen der Helfer: background markiert Nicht-User-Aktionen (wird nicht durchgereicht). */
export interface ProcOptions {
  background?: boolean;
  /** Interaktive User-Aktion (Editor, Commit): stdio bleibt geerbt. */
  interactive?: boolean;
}

export function spawn(
  command: string,
  args: readonly string[] = [],
  options: SpawnOptions & ProcOptions = {},
): ChildProcess {
  const { background, interactive, ...rest } = options;
  const blocked = backgroundShellError(command, { background });
  if (blocked) throw new Error(blocked);
  const finalOptions = interactive ? { ...rest, __okInteractive: true } : rest;
  return crossSpawn(command, [...args], hidden(finalOptions as SpawnOptions)) as ChildProcess;
}

/**
 * Startet einen bewusst dauerhaft laufenden Server/Watcher: unter POSIX in
 * einer eigenen Prozessgruppe, immer unref'd – der Aufrufer bleibt nie an ihm
 * hängen. Unter Windows hält der Prozess-Hook detached aus (keine eigene
 * Konsole, kein Fenster); dort reicht unref für die Entkopplung.
 */
export function spawnBackground(
  command: string,
  args: readonly string[] = [],
  options: SpawnOptions & ProcOptions = {},
): ChildProcess {
  const child = spawn(command, args, {
    ...options,
    detached: process.platform !== "win32",
  });
  child.unref();
  return child;
}

/**
 * Beendet einen Prozess samt Kindern: unter Windows per taskkill /T,
 * unter POSIX über die Prozessgruppe (Fallback: direktes Kill).
 */
export function killProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid) {
    child.kill();
    return;
  }
  if (process.platform === "win32") {
    crossSpawnSync("taskkill", ["/pid", String(pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" });
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
}

export function spawnSync(
  command: string,
  args: readonly string[] = [],
  options: SpawnSyncOptions & ProcOptions = {},
): SpawnSyncReturns<Buffer | string> {
  const { background, interactive, ...rest } = options;
  const blocked = backgroundShellError(command, { background });
  if (blocked) throw new Error(blocked);
  const finalOptions = interactive ? { ...rest, __okInteractive: true } : rest;
  return crossSpawnSync(command, [...args], hidden(finalOptions as SpawnSyncOptions)) as SpawnSyncReturns<
    Buffer | string
  >;
}

export function execFileSync(
  file: string,
  args: readonly string[] = [],
  options: ExecFileSyncOptions & ProcOptions = {},
): Buffer | string {
  const { interactive, ...rest } = options;
  const finalOptions = interactive ? { ...rest, __okInteractive: true } : rest;
  return nodeExecFileSync(file, [...args], hidden(finalOptions as ExecFileSyncOptions)) as Buffer | string;
}

/** Promise-Variante für die TUI – der Event-Loop bleibt frei. */
export function execFile(
  file: string,
  args: readonly string[],
  options: ExecFileOptions & { encoding?: BufferEncoding } = {},
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    nodeExecFile(file, [...args], hidden(options), (error, stdout, stderr) => {
      if (error) reject(error);
      else resolvePromise({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/**
 * Sucht ein Kommando direkt über PATH/PATHEXT (Windows) – ohne `where` oder
 * `which` als Subprozess. Liefert den vollen Pfad oder null.
 */
export function resolveOnPath(command: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!command) return null;
  const win = process.platform === "win32";
  // Expliziter Pfad bleibt wie er ist – gesperrte Ordner nie crashen lassen.
  if (/[\\/]/.test(command)) return safeExists(command) ? command : null;
  const pathVar = env.PATH ?? env.Path ?? "";
  const exts = win ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
  for (const dir of pathVar.split(win ? ";" : ":")) {
    if (!dir) continue;
    for (const ext of exts) {
      const suffix = win && !command.toLowerCase().endsWith(ext.toLowerCase()) ? ext : "";
      const candidate = join(dir, `${command}${suffix}`);
      // EACCES/EPERM (z. B. AppData\Local\WindowsApps) heißt nur: weiter suchen.
      if (safeExists(candidate)) return candidate;
    }
  }
  return null;
}
