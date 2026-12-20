import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "../src/lib/proc.js";

/**
 * Selbst-Audit: schnelle Code- und Laufzeit-Prüfungen vor jedem Commit.
 * Aufruf: npm run audit:self
 *
 * Geprüft wird auf: Emojis (Zero-Emoji-Policy), direkte child_process-Aufrufe
 * außerhalb des zentralen Helfers, Timer ohne Cleanup, englische Fachbegriffe
 * in UI-Strings – zum Schluss laufen die E2E-Tests der echten CLI.
 */

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const srcDir = join(root, "src");

const files: string[] = [];
const walk = (dir: string): void => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith(".ts")) files.push(full);
  }
};
walk(srcDir);

const findings: string[] = [];
const rel = (file: string): string => relative(root, file).replace(/\\/g, "/");

// 1) Zero-Emoji-Policy: echte Emojis (Emoji_Presentation) und Emoji-Varianten.
const EMOJI = /\p{Emoji_Presentation}|\uFE0F/gu;
for (const file of files) {
  readFileSync(file, "utf8")
    .split(/\r?\n/)
    .forEach((line, index) => {
      EMOJI.lastIndex = 0;
      const match = EMOJI.exec(line);
      if (match) findings.push(`${rel(file)}:${index + 1} Emoji ${JSON.stringify(match[0])}`);
    });
}

// 2) Kindprozesse nur über src/lib/proc.ts bzw. procHook.ts.
for (const file of files) {
  const normalized = rel(file);
  if (normalized.endsWith("lib/proc.ts") || normalized.endsWith("lib/procHook.ts")) continue;
  const text = readFileSync(file, "utf8");
  if (/from "(node:child_process|cross-spawn)"|require\("(?:node:)?child_process"\)/.test(text)) {
    findings.push(`${normalized} importiert child_process direkt`);
  }
}

// 3) Timer ohne Cleanup-Referenz (Leak-Check).
for (const file of files) {
  const text = readFileSync(file, "utf8");
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    if (/setInterval\s*\(/.test(line) && !/=\s*setInterval/.test(line)) {
      findings.push(`${rel(file)}:${index + 1} setInterval ohne gespeichertes Handle`);
    }
    // async-Timer-Callback: eine abgelehnte Promise darin wird nie gefangen.
    if (/set(?:Timeout|Interval)\(\s*async\b/.test(line)) {
      findings.push(`${rel(file)}:${index + 1} async-Timer-Callback ohne Fehlerbehandlung`);
    }
    const stored = /(\w+)\s*=\s*setTimeout/.exec(line);
    if (stored) {
      const name = stored[1];
      const cleared = new RegExp(`clearTimeout\\([^)]*\\b${name}\\b`).test(text);
      // unref() direkt danach zählt auch: der Timer hält den Prozess nicht offen.
      const unref = new RegExp(`\\b${name}\\.unref`).test(lines.slice(index, index + 10).join("\n"));
      if (!cleared && !unref) findings.push(`${rel(file)}:${index + 1} setTimeout ${name} wird nie gecleart`);
    }
  });
}

// 4) UI-Fachbegriffe: Deutsch statt englischer Interna.
const BANNED_TERMS = ["Memory-Scope", "MEM: HYBRID", "memory scope", "token budget", "context window", "system prompt"];
for (const file of files) {
  readFileSync(file, "utf8")
    .split(/\r?\n/)
    .forEach((line, index) => {
      const trimmed = line.trim();
      if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return;
      for (const term of BANNED_TERMS) {
        if (line.toLowerCase().includes(term.toLowerCase())) {
          findings.push(`${rel(file)}:${index + 1} Fachbegriff "${term}"`);
        }
      }
    });
}

// 4) Tote Importe: importierte Namen, die im Rest der Datei nicht vorkommen.
for (const file of files) {
  const text = readFileSync(file, "utf8");
  for (const match of text.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"[^"]+";/g)) {
    const index = match.index ?? 0;
    const rest = text.slice(0, index) + text.slice(index + match[0].length);
    for (const entry of match[1].split(",")) {
      const local = entry
        .trim()
        .replace(/^type\s+/, "")
        .split(/\s+as\s+/)
        .pop()
        ?.trim();
      if (!local) continue;
      const used = new RegExp(`\\b${local.replace(/[$]/g, "\\$")}\\b`).test(rest);
      if (!used) findings.push(`${rel(file)}: toter Import "${local}"`);
    }
  }
}

if (findings.length > 0) {
  console.log("✗ Auffälligkeiten:");
  for (const finding of findings) console.log(`  • ${finding}`);
  process.exit(1);
}
console.log("✓ Zero-Emoji-Policy, Prozess-Helper, Timer, Importe und UI-Sprache sauber");

// 5) Zum Schluss die echten E2E-Tests der gebauten CLI.
console.log("▸ Führe npm run test:e2e aus …");
const e2e = spawnSync("npm", ["run", "test:e2e"], { cwd: root, stdio: "inherit" });
if (e2e.status !== 0) {
  console.log("\n✗ E2E-Tests fehlgeschlagen");
  process.exit(1);
}
console.log("\n✓ Selbst-Audit bestanden");
