import { spawnSync } from "./proc.js";

/**
 * Kopiert Text in die System-Zwischenablage: clip.exe (Windows), pbcopy
 * (macOS), wl-copy/xclip/xsel (Linux) – als Fallback OSC 52, das auch über
 * SSH in vielen Terminals funktioniert. true = irgendwohin geschrieben.
 */
export function copyToClipboard(text: string): boolean {
  const candidates: Array<[string, string[]]> =
    process.platform === "win32"
      ? [
          ["clip", []],
          // Fallback, falls clip.exe fehlt (z. B. eingeschränktes PATH).
          // UTF-8 explizit setzen, damit Umlaute nicht in der OEM-Codepage landen.
          [
            "powershell",
            [
              "-NoProfile",
              "-NonInteractive",
              "-WindowStyle",
              "Hidden",
              "-Command",
              "[Console]::InputEncoding = [System.Text.Encoding]::UTF8; $input | Set-Clipboard",
            ],
          ],
        ]
      : process.platform === "darwin"
        ? [["pbcopy", []]]
        : [
            ["wl-copy", []],
            ["xclip", ["-selection", "clipboard"]],
            ["xsel", ["--clipboard", "--input"]],
          ];

  for (const [command, args] of candidates) {
    try {
      const result = spawnSync(command, args, { input: text, windowsHide: true, timeout: 3000 });
      if (!result.error && result.status === 0) return true;
    } catch {
      // Nächsten Kandidaten probieren.
    }
  }

  // Letzter Ausweg: OSC 52 – Terminal (oder Multiplexer) übernimmt das Kopieren.
  if (process.stdout.isTTY) {
    try {
      process.stdout.write(`\x1b]52;c;${Buffer.from(text, "utf8").toString("base64")}\x07`);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}
