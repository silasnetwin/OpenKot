import childProcess, { ChildProcess } from "node:child_process";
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
/** Während eines bewusst interaktiven User-Commands (Editor, Commit). */
let interactiveCall = false;
/** Original von ChildProcess.prototype.spawn (für Uninstall). */
let originalProtoSpawn: AnyFunction | null = null;

/** Ergänzt PowerShell um stille Flags (NoProfile, NonInteractive, Hidden). */
function ensurePowerShellFlags(file: string, args: readonly string[]): string[] {
  const base = (file.split(/[\\/]/).pop() ?? "").toLowerCase();
  if (base !== "powershell" && base !== "powershell.exe" && base !== "pwsh" && base !== "pwsh.exe") {
    return [...args];
  }
  const next = [...args];
  const has = (flag: RegExp): boolean => next.some((arg) => flag.test(arg));
  if (!has(/^-noprofile$/i)) next.unshift("-NoProfile");
  if (!has(/^-noninteractive$/i)) next.unshift("-NonInteractive");
  if (!has(/^-windowstyle$/i)) next.unshift("-WindowStyle", "Hidden");
  return next;
}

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
      .slice(0, 220)} hide=${options.windowsHide ? "an" : "aus"} shell=${options.shell ? "an" : "aus"} detached=${
      options.detached ? "an" : "aus"
    } stdio=${stdio} <- ${callerFrame()}`;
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
    // Interaktive User-Aktionen (Editor/Commit) dürfen ihr TTY behalten –
    // der Prototype-Patch erkennt das über dieses Flag.
    const previous = interactiveCall;
    if (interactive) interactiveCall = true;
    try {
      return original.apply(this, args);
    } finally {
      interactiveCall = previous;
    }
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

  // Tiefste Ebene: JEDER asynchrone Start (spawn/exec/execFile/fork – CJS
  // wie ESM, auch Bindings, die vor dem Patch importiert wurden) läuft hier
  // durch ChildProcess.prototype.spawn(options).
  const prototype = ChildProcess.prototype as unknown as {
    spawn: (this: unknown, options: Record<string, unknown>) => unknown;
  };
  originalProtoSpawn = prototype.spawn;
  prototype.spawn = function patchedSpawn(this: unknown, options: Record<string, unknown>): unknown {
    if (platform === "win32" && options && typeof options === "object") {
      options.windowsHide = true;
      // Eigene Konsolen-Gruppe unter Windows 11 vermeiden.
      options.detached = false;
      const allowTty = process.env.OPENKOT_ALLOW_TTY === "1" || interactiveCall;
      // Auf dieser Ebene ist stdio oft noch der rohe String "inherit"
      // (getValidStdio läuft erst im Original-spawn) – auch den ersetzen.
      // Wichtig: explizite "pipe"-Einträge bleiben unangetastet. MCP-stdio
      // braucht stdin als Pipe (sonst endet der Server nach dem ersten Paket) –
      // ersetzt werden nur geerbte Handles.
      if (!allowTty && options.stdio === "inherit") {
        options.stdio = ["ignore", "pipe", "pipe"];
      } else if (!allowTty && Array.isArray(options.stdio)) {
        options.stdio = (options.stdio as unknown[]).map((entry, index) => {
          const inherits =
            entry === "inherit" ||
            entry === 0 ||
            entry === 1 ||
            entry === 2 ||
            entry === process.stdin ||
            entry === process.stdout ||
            entry === process.stderr;
          if (!inherits) return entry;
          return index === 0 ? "ignore" : "pipe";
        });
      }
      const file = typeof options.file === "string" ? options.file : "";
      if (file) {
        options.args = ensurePowerShellFlags(
          file,
          Array.isArray(options.args) ? (options.args as string[]) : [],
        );
      }
    }
    logSpawn(String(options?.file ?? ""), Array.isArray(options?.args) ? options.args : [], options ?? {});
    return originalProtoSpawn!.call(this, options);
  };
}

/** Nur für Tests: Patch wieder entfernen. */
export function uninstallProcessHook(): void {
  if (!installed) return;
  const target = childProcess as unknown as Record<string, AnyFunction>;
  for (const [name, original] of originals) target[name] = original;
  originals.clear();
  if (originalProtoSpawn) {
    (ChildProcess.prototype as unknown as { spawn: AnyFunction }).spawn = originalProtoSpawn;
    originalProtoSpawn = null;
  }
  installed = false;
}
