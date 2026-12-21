import { join } from "node:path";
import { spawnSync } from "./proc.js";
import { safeExists } from "./safeFs.js";

/**
 * Kopiert Text in die System-Zwischenablage: PowerShell mit UTF-8 (Windows),
 * pbcopy (macOS), wl-copy/xclip/xsel (Linux) – als Fallback OSC 52, das auch
 * über SSH in vielen Terminals funktioniert. true = wirklich geschrieben.
 */

/**
 * Windows-Skript: stdin als UTF-8 lesen und komplett in die Zwischenablage
 * legen – Umlaute, Zeilenumbrüche und Codeblöcke bleiben verlustfrei.
 */
export const POWERSHELL_SET_CLIPBOARD =
  "[Console]::InputEncoding = [System.Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())";

/** Skript als Base64-EncodedCommand (UTF-16LE) – kein Quoting, keine Injektion. */
export function encodedPowerShellCommand(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

/** OSC-52-Sequenz für das Terminal (Base64 des UTF-8-Texts). */
export function osc52Sequence(text: string): string {
  return `\x1b]52;c;${Buffer.from(text, "utf8").toString("base64")}\x07`;
}

/**
 * PowerShell finden: bevorzugt den festen Windows-Pfad, damit auch ein
 * eingeschränkter PATH (TUI, Hintergrundprozess) die Zwischenablage erreicht.
 */
export function powershellCommand(): string {
  const absolute = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  return safeExists(absolute) ? absolute : "powershell";
}

/** Kandidaten-Befehle je Plattform, in Reihenfolge des Versuchs. */
export function clipboardCandidates(platform: NodeJS.Platform = process.platform): Array<[string, string[]]> {
  if (platform === "win32") {
    return [
      [
        powershellCommand(),
        [
          "-NoProfile",
          "-NonInteractive",
          "-WindowStyle",
          "Hidden",
          "-EncodedCommand",
          encodedPowerShellCommand(POWERSHELL_SET_CLIPBOARD),
        ],
      ],
      // Schneller Notnagel, falls PowerShell fehlt oder blockiert ist.
      ["clip", []],
    ];
  }
  if (platform === "darwin") return [["pbcopy", []]];
  return [
    ["wl-copy", []],
    ["xclip", ["-selection", "clipboard"]],
    ["xsel", ["--clipboard", "--input"]],
  ];
}

export interface ClipboardOptions {
  /** Für Tests: Plattform überschreiben. */
  platform?: NodeJS.Platform;
  /** Für Tests: eigener Prozess-Starter statt proc.spawnSync. */
  spawnImpl?: typeof spawnSync;
  /** Für Tests: Terminal-Schreiber für OSC 52. */
  writeOsc52?: (sequence: string) => boolean;
  /** Für Tests: Terminal vorhanden? */
  isTty?: boolean;
}

export function copyToClipboard(text: string, options: ClipboardOptions = {}): boolean {
  const platform = options.platform ?? process.platform;
  const run = options.spawnImpl ?? spawnSync;
  for (const [command, args] of clipboardCandidates(platform)) {
    try {
      const result = run(command, args, {
        input: text,
        encoding: "utf8",
        windowsHide: true,
        timeout: 3000,
        // Ausdrücklich Pipes: der procHook ersetzt sonst stdin durch "ignore"
        // und clip/PowerShell bekämen nichts von dem Text zu sehen.
        stdio: ["pipe", "pipe", "pipe"],
      });
      if (!result.error && result.status === 0) return true;
    } catch {
      // Nächsten Kandidaten probieren.
    }
  }

  // Letzter Ausweg: OSC 52 – Terminal (oder Multiplexer) übernimmt das Kopieren.
  const isTty = options.isTty ?? Boolean(process.stdout.isTTY);
  if (!isTty) return false;
  try {
    const write = options.writeOsc52 ?? ((sequence: string) => process.stdout.write(sequence));
    return write(osc52Sequence(text)) !== false;
  } catch {
    return false;
  }
}
