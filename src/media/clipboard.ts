import { spawnSync } from "../lib/proc.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Clipboard-Zugriff für Medien: Windows nutzt PowerShell (WinForms/SoundPlayer),
 * macOS pngpaste, Linux wl-paste/xclip – alles best-effort mit Timeout.
 */

export interface ClipboardDeps {
  platform?: NodeJS.Platform;
  run?: (command: string, args: string[], options?: { encoding?: "buffer" | "utf8" }) => {
    status: number | null;
    stdout: Buffer | string;
  };
  mkdir?: (path: string) => void;
  write?: (path: string, data: Buffer) => void;
  timestamp?: () => number;
}

function defaultRun(
  command: string,
  args: string[],
  options: { encoding?: "buffer" | "utf8" } = {},
): { status: number | null; stdout: Buffer | string } {
  try {
    const result = spawnSync(command, args, {
      timeout: 5000,
      windowsHide: true,
      encoding: options.encoding === "buffer" ? "buffer" : "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return { status: result.status, stdout: result.stdout ?? (options.encoding === "buffer" ? Buffer.alloc(0) : "") };
  } catch {
    return { status: null, stdout: options.encoding === "buffer" ? Buffer.alloc(0) : "" };
  }
}

/** Kurzlebiger Zwischenablage-Cache (ms): wiederholtes Paste spawnt nicht erneut PowerShell. */
export const CLIPBOARD_CACHE_MS = 500;
let clipboardCache: { at: number; image: string | null; text: string | null } | null = null;

/** Cache leeren (Tests oder nach bewusstem Kopieren). */
export function clearClipboardCache(): void {
  clipboardCache = null;
}

/**
 * Liest Bild oder Text aus der Zwischenablage mit kurzem Cache: Innerhalb der
 * TTL wird kein neuer PowerShell-Prozess gestartet – auch nicht bei schnellen
 * Ctrl+V-Wiederholungen.
 */
export function readClipboardCached(
  targetDir: string,
  options: { ttlMs?: number; now?: () => number; deps?: ClipboardDeps } = {},
): { image: string | null; text: string | null } {
  const ttl = options.ttlMs ?? CLIPBOARD_CACHE_MS;
  const now = options.now ?? Date.now;
  const at = now();
  if (clipboardCache && at - clipboardCache.at < ttl) return clipboardCache;
  const image = readClipboardImage(targetDir, options.deps);
  const text = image ? null : readClipboardText(options.deps);
  clipboardCache = { at, image, text };
  return clipboardCache;
}

function clipboardFileName(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `clipboard-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}.png`;
}

/**
 * Liegt ein Bild in der Zwischenablage, wird es als PNG in targetDir gespeichert
 * und der Pfad zurückgegeben – sonst null.
 */
export function readClipboardImage(targetDir: string, deps: ClipboardDeps = {}): string | null {
  const platform = deps.platform ?? process.platform;
  const run = deps.run ?? defaultRun;
  const mkdir = deps.mkdir ?? ((path: string) => mkdirSync(path, { recursive: true }));
  const write = deps.write ?? writeFileSync;
  const path = join(targetDir, clipboardFileName((deps.timestamp ?? Date.now)()));
  try {
    mkdir(targetDir);
  } catch {
    return null;
  }

  if (platform === "win32") {
    const escaped = path.replace(/'/g, "''");
    const script = [
      "Add-Type -AssemblyName System.Windows.Forms",
      "Add-Type -AssemblyName System.Drawing",
      "$img = [System.Windows.Forms.Clipboard]::GetImage()",
      "if ($img -eq $null) { exit 1 }",
      `$img.Save('${escaped}', [System.Drawing.Imaging.ImageFormat]::Png)`,
    ].join("; ");
    const result = run("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-STA", "-Command", script]);
    return result.status === 0 ? path : null;
  }

  const command = platform === "darwin" ? "pngpaste" : "wl-paste";
  const args = platform === "darwin" ? ["-"] : ["--no-newline", "--type", "image/png"];
  const result = run(command, args, { encoding: "buffer" });
  const data = Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout);
  if (result.status !== 0 || data.length === 0) return null;
  write(path, data);
  return path;
}

/** Text aus der Zwischenablage (Fallback, wenn kein Bild drin liegt). */
export function readClipboardText(deps: ClipboardDeps = {}): string | null {
  const platform = deps.platform ?? process.platform;
  const run = deps.run ?? defaultRun;
  const [command, args] =
    platform === "win32"
      ? [
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            // Ohne UTF-8-Ausgabe liefert Windows PowerShell Umlaute in der
            // OEM-Codepage (z. B. CP850) - Node würde sie als kaputte Zeichen lesen.
            "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-Clipboard -Raw",
          ],
        ]
      : platform === "darwin"
        ? ["pbpaste", []]
        : ["wl-paste", ["--no-newline"]];
  const result = run(command, args);
  const text = typeof result.stdout === "string" ? result.stdout : result.stdout.toString("utf8");
  return result.status === 0 && text.length > 0 ? text : null;
}

/** Spielt eine Audiodatei im Hintergrund ab (Windows SoundPlayer, sonst System-Player). */
export function playAudioFile(path: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === "win32") {
    const escaped = path.replace(/'/g, "''");
    const script = `$player = New-Object System.Media.SoundPlayer '${escaped}'; $player.PlaySync()`;
    const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script], {
      timeout: 120_000,
      windowsHide: true,
      stdio: "ignore",
    });
    return result.status === 0;
  }
  const command = platform === "darwin" ? "afplay" : "ffplay";
  const args = platform === "darwin" ? [path] : ["-nodisp", "-autoexit", "-loglevel", "quiet", path];
  const result = spawnSync(command, args, { timeout: 120_000, stdio: "ignore" });
  return result.status === 0;
}
