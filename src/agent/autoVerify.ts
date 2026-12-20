import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "../lib/proc.js";

/**
 * Auto-Verify: erkennt das Projekt-Setup und führt Typecheck/Build/Tests aus,
 * damit openKot Fehler selbst bemerkt und repariert, bevor es Erfolg meldet.
 */

export type VerifyKind = "typecheck" | "build" | "test";

export interface VerifyCommands {
  /** Erkannter Projekt-Typ (node, python, rust, go). */
  framework: string;
  typecheck?: string;
  build?: string;
  test?: string;
}

/** Reihenfolge: erst Typen, dann Build, dann Tests. */
export const VERIFY_ORDER: VerifyKind[] = ["typecheck", "build", "test"];

/**
 * Erkennt aus den Projektdateien die passenden Prüf-Kommandos.
 * null = kein bekanntes Setup.
 */
export function detectVerifyCommands(cwd: string, read: (path: string) => string = (path) => readFileSync(path, "utf8"), exists: (path: string) => boolean = existsSync): VerifyCommands | null {
  try {
    const pkgPath = join(cwd, "package.json");
    if (exists(pkgPath)) {
      const pkg = JSON.parse(read(pkgPath)) as { scripts?: Record<string, string> };
      const scripts = pkg.scripts ?? {};
      const commands: VerifyCommands = { framework: "node" };
      if (scripts.typecheck) commands.typecheck = "npm run typecheck";
      if (scripts.build) commands.build = "npm run build";
      if (scripts.test) commands.test = "npm test";
      if (commands.typecheck || commands.build || commands.test) return commands;
      // Package ohne Skripte: tsc direkt, falls vorhanden.
      return { framework: "node", typecheck: exists(join(cwd, "tsconfig.json")) ? "npx tsc --noEmit" : undefined };
    }
    if (exists(join(cwd, "pyproject.toml")) || exists(join(cwd, "pytest.ini"))) {
      return { framework: "python", test: "python -m pytest -q" };
    }
    if (exists(join(cwd, "Cargo.toml"))) return { framework: "rust", build: "cargo build", test: "cargo test" };
    if (exists(join(cwd, "go.mod"))) return { framework: "go", build: "go build ./...", test: "go test ./..." };
  } catch {
    // Kaputtes package.json – kein Setup.
  }
  return null;
}

/** Hat das Setup mindestens ein Kommando? */
export function hasVerifyCommands(commands: VerifyCommands | null): boolean {
  return !!commands && VERIFY_ORDER.some((kind) => !!commands[kind]);
}

/** Ein Shell-Kommando ausführen und die Ausgabe einsammeln. */
function runShell(cwd: string, commandLine: string): Promise<{ code: number | null; output: string }> {
  const [file, args] =
    process.platform === "win32"
      ? [process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", commandLine]]
      : ["/bin/sh", ["-c", commandLine]];
  return new Promise((resolvePromise) => {
    let output = "";
    let child;
    try {
      child = spawn(file, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      resolvePromise({ code: 1, output: error instanceof Error ? error.message : String(error) });
      return;
    }
    child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    child.on("error", (error) => resolvePromise({ code: 1, output: `${output}${error.message}` }));
    child.on("close", (code) => resolvePromise({ code, output }));
  });
}

/**
 * Führt die erkannten Prüfungen aus (optional nur eine) und bricht beim ersten
 * Fehler ab. Liefert einen kompakten Bericht für Chat/Tool-Ergebnis.
 */
export async function runVerifyCommands(
  cwd: string,
  commands: VerifyCommands,
  options: { only?: VerifyKind; timeoutMs?: number } = {},
): Promise<{ ok: boolean; report: string }> {
  const timeoutMs = options.timeoutMs ?? 180_000;
  const lines: string[] = [`▸ Auto-Verify (${commands.framework})`];
  let ok = true;
  for (const kind of VERIFY_ORDER) {
    if (options.only && kind !== options.only) continue;
    const commandLine = commands[kind];
    if (!commandLine) continue;
    if (!ok) {
      lines.push(`• ${kind}: übersprungen (vorheriger Fehler)`);
      continue;
    }
    const result = await Promise.race([
      runShell(cwd, commandLine),
      new Promise<{ code: number | null; output: string }>((resolvePromise) => {
        const timer = setTimeout(
          () => resolvePromise({ code: 124, output: `Timeout nach ${timeoutMs / 1000}s` }),
          timeoutMs,
        );
        // Hält den Prozess nicht künstlich am Leben, wenn das Kommando früher fertig ist.
        timer.unref?.();
      }),
    ]);
    const failed = result.code !== 0;
    lines.push(`${failed ? "✗" : "✓"} ${kind}: ${commandLine}`);
    if (failed) {
      ok = false;
      const tail = result.output.trim().split(/\r?\n/).slice(-40).join("\n");
      if (tail) lines.push(tail);
      lines.push("Bitte den Fehler beheben und erneut prüfen.");
    }
  }
  if (lines.length === 1) lines.push("• Keine passenden Prüfungen gefunden.");
  return { ok, report: lines.join("\n") };
}
