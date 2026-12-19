import { execFile as nodeExecFile, execFileSync as nodeExecFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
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

export function spawn(command: string, args: readonly string[] = [], options: SpawnOptions = {}): ChildProcess {
  return crossSpawn(command, [...args], hidden(options)) as ChildProcess;
}

export function spawnSync(
  command: string,
  args: readonly string[] = [],
  options: SpawnSyncOptions = {},
): SpawnSyncReturns<Buffer | string> {
  return crossSpawnSync(command, [...args], hidden(options)) as SpawnSyncReturns<Buffer | string>;
}

export function execFileSync(
  file: string,
  args: readonly string[] = [],
  options: ExecFileSyncOptions = {},
): Buffer | string {
  return nodeExecFileSync(file, [...args], hidden(options)) as Buffer | string;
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
  // Expliziter Pfad bleibt wie er ist.
  if (/[\\/]/.test(command)) return existsSync(command) ? command : null;
  const pathVar = env.PATH ?? env.Path ?? "";
  const exts = win ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
  for (const dir of pathVar.split(win ? ";" : ":")) {
    if (!dir) continue;
    for (const ext of exts) {
      const suffix = win && !command.toLowerCase().endsWith(ext.toLowerCase()) ? ext : "";
      const candidate = join(dir, `${command}${suffix}`);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}
