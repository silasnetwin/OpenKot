import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { configDir } from "../agent/config.js";
import { isAltScreenActive } from "./term.js";

/**
 * Schützt das TUI-Grid vor fremden Ausgaben: Während die Vollbild-TUI läuft
 * (Alternate Screen aktiv), gehen console.warn/error und direkte stderr-Writes
 * – etwa „AI SDK Warning: …“ – in ~/.config/openkot/debug.log statt mitten in
 * das Layout. Außerhalb der TUI (Prompts, Crash-Handler) bleibt alles normal.
 */

export function debugLogPath(): string {
  return join(configDir(), "debug.log");
}

export interface ConsoleGuardOptions {
  logPath?: string;
  /** Für Tests: überschreibt die Alt-Screen-Erkennung. */
  isActive?: () => boolean;
}

/** Serialisiert Log-Argumente ohne je zu werfen (Error → Stack, Zyklen → Text). */
function formatArgs(args: readonly unknown[]): string {
  return args
    .map((arg) => {
      if (arg instanceof Error) return arg.stack ?? `${arg.name}: ${arg.message}`;
      if (typeof arg === "string") return arg;
      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    })
    .join(" ");
}

/**
 * Installiert den Guard und gibt die Restore-Funktion zurück. Ausgaben werden
 * gepuffert (500 ms) und in einem Rutsch geschrieben – ein SDK, das stderr
 * flutet, kann die TUI so nicht ausbremsen.
 */
export function installConsoleGuard(options: ConsoleGuardOptions = {}): () => void {
  const logPath = options.logPath ?? debugLogPath();
  const isActive = options.isActive ?? isAltScreenActive;
  const originalWarn = console.warn;
  const originalError = console.error;
  const originalStderrWrite = process.stderr.write.bind(process.stderr);

  let pending: string[] = [];
  let flushTimer: NodeJS.Timeout | null = null;
  const MAX_PENDING = 400;

  const flush = (): void => {
    if (pending.length === 0) return;
    const text = pending.join("");
    pending = [];
    try {
      mkdirSync(configDir(), { recursive: true, mode: 0o700 });
      appendFileSync(logPath, text, { encoding: "utf8", mode: 0o600 });
    } catch {
      // Logging darf die TUI niemals stören.
    }
  };

  const append = (kind: string, text: string): void => {
    if (pending.length >= MAX_PENDING) return;
    pending.push(`[${new Date().toISOString()}] ${kind} ${text.replace(/\s+$/, "")}\n`);
    if (!flushTimer) {
      flushTimer = setTimeout(() => {
        flushTimer = null;
        flush();
      }, 500);
      flushTimer.unref?.();
    }
  };

  console.warn = (...args: unknown[]): void => {
    if (!isActive()) {
      originalWarn(...args);
      return;
    }
    append("warn", formatArgs(args));
  };
  console.error = (...args: unknown[]): void => {
    if (!isActive()) {
      originalError(...args);
      return;
    }
    append("error", formatArgs(args));
  };
  process.stderr.write = ((
    chunk: string | Uint8Array,
    encoding?: BufferEncoding | ((error?: Error) => void),
    callback?: (error?: Error) => void,
  ): boolean => {
    if (!isActive()) return originalStderrWrite(chunk, encoding as never, callback as never);
    append("stderr", String(chunk));
    const done = typeof encoding === "function" ? encoding : callback;
    done?.();
    return true;
  }) as typeof process.stderr.write;

  return () => {
    console.warn = originalWarn;
    console.error = originalError;
    process.stderr.write = originalStderrWrite;
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    flush();
  };
}
