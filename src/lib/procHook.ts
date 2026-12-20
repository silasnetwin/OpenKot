import childProcess from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * Globaler child_process-Hook: startet JEDEN Kindprozess (auch aus
 * node_modules) unter Windows ohne Konsolenfenster (windowsHide, keine
 * geerbten stdio-Handles) und protokolliert ihn einzeilig in
 * ~/.openkot/spawn-debug.log (rotierend, Default 200 Zeilen).
 *
 * Wird über procHookInstall.ts als allererster Import geladen, damit das
 * Patch vor MCP-SDK & Co. aktiv ist.
 */

type AnyFunction = (...args: any[]) => any;

export interface ProcHookOptions {
  /** Ziel des Diagnose-Logs (Default ~/.openkot/spawn-debug.log). */
  logPath?: string;
  /** Max. Zeilen im Log (Default 200). */
  maxLines?: number;
  /** Plattform-Override für Tests. */
  platform?: NodeJS.Platform;
  /** Zeitstempel-Override für Tests. */
  now?: () => number;
}

/** Funktionen des Moduls, die global gepatcht werden. */
const PATCHED = ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync"] as const;

let installed = false;
let logPath = join(homedir(), ".openkot", "spawn-debug.log");
let maxLines = 200;
let now = (): number => Date.now();
let platform: NodeJS.Platform = process.platform;
const originals = new Map<string, AnyFunction>();

/** Einzeiliger Aufrufer-Frame aus dem Stack (ohne den Hook selbst). */
function callerFrame(): string {
  const stack = new Error().stack?.split("\n").slice(2) ?? [];
  const frame = stack.find((line) => !line.includes("procHook")) ?? stack[0] ?? "";
  return frame.trim().replace(/^at\s+/, "").slice(0, 160);
}

/** Einzeilige Diagnose in das rotierende Log schreiben (best effort). */
function logSpawn(command: string, args: readonly unknown[], options: Record<string, unknown>): void {
  try {
    mkdirSync(dirname(logPath), { recursive: true });
    const stamp = new Date(now()).toISOString();
    const stdio = Array.isArray(options.stdio) ? options.stdio.join(",") : String(options.stdio ?? "default");
    const line = `${stamp} ${command} ${args
      .map((arg) => String(arg))
      .join(" ")
      .slice(0, 220)} hide=${options.windowsHide ? "an" : "aus"} shell=${options.shell ? "an" : "aus"} stdio=${stdio} <- ${callerFrame()}`;
    const existing = existsSync(logPath) ? readFileSync(logPath, "utf8").split(/\r?\n/).filter(Boolean) : [];
    writeFileSync(logPath, `${[...existing, line].slice(-maxLines).join("\n")}\n`, "utf8");
  } catch {
    // Diagnose darf nie den Start blockieren.
  }
}

/** Einzelne child_process-Funktion patchen. */
function wrap(name: (typeof PATCHED)[number], original: AnyFunction): AnyFunction {
  return function patched(this: unknown, ...args: unknown[]): unknown {
    const command = typeof args[0] === "string" ? args[0] : "";
    const commandArgs = Array.isArray(args[1]) ? (args[1] as unknown[]) : [];

    // Options-Objekt finden (erstes Objekt-Argument, nie der Callback).
    let index = -1;
    for (let i = 1; i < args.length; i++) {
      const value = args[i];
      if (value && typeof value === "object" && !Array.isArray(value)) {
        index = i;
        break;
      }
    }
    const options: Record<string, unknown> = index >= 0 ? { ...(args[index] as Record<string, unknown>) } : {};
    const interactive = options.__okInteractive === true;
    delete options.__okInteractive;

    if (platform === "win32") {
      options.windowsHide = true;
      // exec/execSync nutzen intern immer eine Shell – dort nichts erzwingen.
      if (name !== "exec" && name !== "execSync") options.shell = false;
      if (!interactive) {
        const stdio = options.stdio;
        const inherits =
          stdio === "inherit" ||
          (Array.isArray(stdio) && stdio.some((entry) => entry === "inherit" || entry === 1 || entry === 2));
        // Hintergrundprozesse ohne geerbte Konsolen-Handles starten.
        if (stdio === undefined || inherits) options.stdio = ["ignore", "pipe", "pipe"];
      }
    }
    logSpawn(command, commandArgs, options);

    if (index >= 0) {
      args[index] = options;
    } else {
      const callback = args.findIndex((arg, i) => i > 0 && typeof arg === "function");
      if (callback >= 0) args.splice(callback, 0, options);
      else if (Array.isArray(args[1])) args.splice(2, 0, options);
      else args.splice(1, 0, options);
    }
    return original.apply(this, args);
  };
}

/**
 * Patcht child_process global. Idempotent; Optionen gelten nur beim ersten
 * Aufruf (im Test mit eigenem Log-Pfad).
 */
export function installProcessHook(options: ProcHookOptions = {}): void {
  if (installed) return;
  installed = true;
  logPath = options.logPath ?? logPath;
  maxLines = options.maxLines ?? maxLines;
  now = options.now ?? now;
  platform = options.platform ?? platform;
  const target = childProcess as unknown as Record<string, AnyFunction>;
  for (const name of PATCHED) {
    const original = target[name];
    if (typeof original !== "function") continue;
    originals.set(name, original);
    target[name] = wrap(name, original);
  }
}

/** Nur für Tests: Patch wieder entfernen. */
export function uninstallProcessHook(): void {
  if (!installed) return;
  const target = childProcess as unknown as Record<string, AnyFunction>;
  for (const [name, original] of originals) target[name] = original;
  originals.clear();
  installed = false;
}
