import { spawn, spawnSync } from "../lib/proc.js";

/**
 * Multi-Harness: erkennt vorhandene CLI-Agenten (opencode, claude, codex, muse)
 * und kann sie headless als Sub-Agent oder Engine aufrufen – „bring dein
 * eigenes Abo mit“, ohne Keys in openKot zu kopieren.
 */

export type HarnessId = "opencode" | "claude" | "codex" | "muse";

export interface HarnessInfo {
  id: HarnessId;
  name: string;
  command: string;
  description: string;
}

/** Die unterstützten Harness-CLIs in Anzeige-Reihenfolge. */
export const HARNESSES: readonly HarnessInfo[] = [
  { id: "opencode", name: "OpenCode", command: "opencode", description: "OpenCode CLI (Zen/Abo)" },
  { id: "claude", name: "Claude Code", command: "claude", description: "Anthropic Claude Code" },
  { id: "codex", name: "Codex", command: "codex", description: "OpenAI Codex CLI" },
  { id: "muse", name: "Muse", command: "muse", description: "Muse Agent CLI" },
];

export interface DetectedHarness extends HarnessInfo {
  installed: boolean;
}

/** Ist ein Kommando im PATH? where/which zuerst, --version als Fallback. */
export function commandAvailable(command: string): boolean {
  const finder = process.platform === "win32" ? "where" : "which";
  try {
    const result = spawnSync(finder, [command], { stdio: "ignore", windowsHide: true, timeout: 2000 });
    if (result.status === 0) return true;
  } catch {
    // Finder fehlt – Fallback probieren.
  }
  try {
    const result = spawnSync(command, ["--version"], { stdio: "ignore", windowsHide: true, timeout: 3000 });
    return result.status === 0;
  } catch {
    return false;
  }
}

/** Prüft alle Harness-CLIs – synchron, aber schnell (where/which). */
export function detectHarnesses(): DetectedHarness[] {
  return HARNESSES.map((harness) => ({ ...harness, installed: commandAvailable(harness.command) }));
}

/** Headless-Argumente: der Prompt wird als ein Argument übergeben. */
export function harnessArgs(id: HarnessId, prompt: string): string[] {
  switch (id) {
    case "opencode":
      return ["run", prompt];
    case "claude":
      return ["-p", prompt];
    case "codex":
      return ["exec", prompt];
    case "muse":
      return ["-p", prompt];
  }
}

export interface HarnessRunOptions {
  harness: HarnessInfo;
  prompt: string;
  cwd: string;
  signal?: AbortSignal;
  /** Live-Ausgabe (stdout/stderr) fürs Streaming in die TUI. */
  onOutput?: (chunk: string) => void;
  timeoutMs?: number;
}

export interface HarnessRunResult {
  code: number | null;
  output: string;
}

/**
 * Führt eine Harness-CLI headless aus und fängt die Ausgabe ein.
 * Abbrechen (Ctrl+C) killt den Prozess, ein Timeout beendet ihn ebenfalls.
 */
export function runHarness(options: HarnessRunOptions): Promise<HarnessRunResult> {
  const { harness, prompt, cwd, signal, onOutput, timeoutMs = 300_000 } = options;
  return new Promise((resolvePromise) => {
    let output = "";
    let settled = false;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(harness.command, harnessArgs(harness.id, prompt), {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      resolvePromise({ code: null, output: `Konnte ${harness.command} nicht starten: ${String(error)}` });
      return;
    }

    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolvePromise({ code, output });
    };
    const onAbort = (): void => {
      child.kill();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => child.kill(), timeoutMs);

    const handle = (chunk: Buffer | string): void => {
      const text = String(chunk);
      output += text;
      onOutput?.(text);
    };
    child.stdout?.on("data", handle);
    child.stderr?.on("data", handle);
    child.on("error", (error: Error) => {
      output += `\n${error.message}`;
      finish(null);
    });
    child.on("close", (code: number | null) => finish(code));
  });
}
