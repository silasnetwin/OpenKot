import { isLongRunningCommand, killProcessTree, spawn, spawnBackground } from "../lib/proc.js";
import { diffLines } from "diff";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { gitOutput, isInsideGitRepo, listRepoFiles } from "../lib/git.js";
import { accent, bold, fail, hint, startSpinner } from "../lib/ui.js";
import { addMemory, removeMemory } from "./context.js";
import { resolveContextLocation, sectionTitle, updateContextFile } from "./contextFile.js";
import { renderDiff } from "./diff.js";
import { editFileContextHelp } from "./localToolRepair.js";
import { createEditFileGuard, EDIT_FILE_STOP_HINT, type EditFileGuard } from "./editGuard.js";
import { renderCompactDiff } from "../tui/diffRenderer.js";
import { ProjectIndex } from "../context/projectIndex.js";
import { detectVerifyCommands, hasVerifyCommands, runVerifyCommands } from "./autoVerify.js";

export type ConfirmChoice = "yes" | "no" | "always";

export interface ToolRuntime {
  cwd: string;
  /** Home-Verzeichnis für MEMORY.md (Tests setzen hier ein Temp-Verzeichnis). */
  home?: string;
  /**
   * Zugriffsstufe der Session: ask (immer fragen), auto (Projektdateien direkt,
   * Default) oder full (alles ohne Rückfrage). Fehlt sie, fragen die Tools nach.
   */
  permissionMode?: "ask" | "auto" | "full";
  /** Nach „Immer erlauben“ in einem Prompt: dauerhaft auf Vollzugriff stellen. */
  onPermissionEscalate?(): void;
  /** Memory-Modus der Session – project-only/global-only erzwingen den Scope. */
  memoryScopeMode?: "hybrid" | "project-only" | "global-only";
  /**
   * Fragt den Nutzer; allowAlways bietet zusätzlich "Alle in dieser Session"
   * an, tool benennt das wartende Werkzeug für die Sidebar (z. B. runCommand).
   */
  confirm(message: string, options?: { allowAlways?: boolean; tool?: string }): Promise<ConfirmChoice>;
  /** Ausgabe, die der Nutzer sehen soll (Diff, Status …). */
  notify(message: string): void;
  /** Wird nach jedem erfolgreichen Schreiben gerufen (für Undo). */
  onFileWrite?(path: string, before: string | null): void;
  /** Nach einem externen Kommando: Terminal-Zustand (Maus-Tracking) wiederherstellen. */
  onCommandDone?(): void;
  /** Nach einem updateContext – setzt den Auto-Sync-Anker des Tabs zurück. */
  onContextUpdate?(): void;
  /** Aktualisiert die sichtbare Task-Liste (updatePlan-Tool) für die Sidebar. */
  onPlanUpdate?(tasks: Array<{ title: string; status?: "open" | "active" | "done" }>): void;
  /** Startet einen isolierten Sub-Agenten (nur Voll-TUI) und liefert das Endergebnis. */
  runSubAgent?(input: { role: string; task: string; model?: string }): Promise<string>;
  /** Richtet einen MCP-Server ein und verbindet ihn sofort (nur Voll-TUI). */
  configureMcpServer?(input: {
    name: string;
    command: string;
    args: string[];
    env?: Record<string, string>;
    autoApprove: boolean;
  }): Promise<string>;
  /** Ruft ein verbundenes MCP-Tool zur Laufzeit auf – auch frisch verbundene. */
  callMcpTool?(name: string, input: Record<string, unknown>): Promise<string>;
  /** Stellt dem Nutzer Rückfragen in der TUI und liefert seine Antworten. */
  askUser?(input: {
    questions: Array<{ question: string; options: Array<{ label: string; description?: string }> }>;
    allowCustom?: boolean;
  }): Promise<string>;
  /** Verwaltet lokale Ollama-Modelle (Anzeigen, Entladen, Vorladen). */
  manageOllama?(input: { action: "ps" | "list" | "stop" | "warm"; model?: string }): Promise<string>;
  /**
   * Pro-Turn-Bremse gegen editFile-Endlosschleifen. Fehlt sie, wird eine eigene
   * Instanz benutzt (CLI-Einmalaufrufe) – die TUI setzt sie pro Turn zurück.
   */
  editGuard?: EditFileGuard;
  /** Erzeugt ein Bild (optional mit Referenzbild) und speichert es lokal. */
  generateImage?(input: { prompt: string; inputImagePath?: string }): Promise<string>;
  /** Erzeugt Sprache/Audio aus Text und speichert sie lokal. */
  generateAudio?(input: { text: string; voice?: string }): Promise<string>;
  /** Erzeugt einen kurzen Videoclip (optional aus einem Startbild). */
  generateVideo?(input: { prompt: string; imagePath?: string }): Promise<string>;
}

export type ToolProfile = "review" | "full";

const MAX_READ_BYTES = 400_000;
/** Große Dateien werden nur noch als Chunk geliefert (nie komplett). */
const LARGE_FILE_BYTES = 8 * 1024;
const LARGE_FILE_LINES = 200;
/** Standard-Chunk ohne expliziten Bereich. */
const READ_CHUNK_LINES = 150;
/** Obergrenze für einen explizit angeforderten Bereich. */
const MAX_EXPLICIT_CHUNK_LINES = 400;
/** So viele Struktur-Einträge (Signaturen) zeigt die Übersicht. */
const MAX_OUTLINE_ENTRIES = 28;
const MAX_GIT_OUTPUT = 80_000;
const MAX_COMMAND_OUTPUT = 12_000;
/** Standard-Timeout für normale Befehle: nie wieder unbegrenzt warten. */
const COMMAND_TIMEOUT_SECONDS = 25;
/** Max. Wartezeit, bis ein Server seine erste Ausgabe/URL gezeigt hat. */
const SERVER_READY_MS = 2500;

const IGNORED_DIRS = [".git", "node_modules", ".tools", "bin", "obj", "dist", "build"];

/** Löst Pfade auf: relativ zum cwd, absolute Pfade bleiben, `~` wird zum Home. */
function resolvePath(cwd: string, path: string): string {
  // Jeder relative Pfad wird zwingend gegen das cwd des aktiven Tabs aufgelöst –
  // nie gegen process.cwd() oder ein Eltern-Repo.
  let raw = path.trim();
  if (raw === "~") raw = homedir();
  else if (raw.startsWith("~/") || raw.startsWith("~\\")) raw = resolve(homedir(), raw.slice(2));
  return isAbsolute(raw) ? raw : resolve(cwd, raw);
}

function displayPath(cwd: string, abs: string): string {
  const rel = relative(cwd, abs);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : abs;
}

/** Liegt der Pfad im Projektordner? (Auto-Accept gilt nur dort.) */
function isInsideProject(cwd: string, path: string): boolean {
  const normalize = (value: string): string => {
    const resolved = resolve(value);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  const root = normalize(cwd);
  const target = normalize(path);
  return target === root || target.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

/** Zeilen-Delta für die kompakte Chat-Log-Zeile (+14/-3). */
function lineDelta(before: string | null, after: string): { added: number; removed: number } {
  if (before === null) return { added: after.split(/\r?\n/).length, removed: 0 };
  let added = 0;
  let removed = 0;
  for (const part of diffLines(before, after)) {
    const count = part.count ?? 0;
    if (part.added) added += count;
    else if (part.removed) removed += count;
  }
  return { added, removed };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isBinary(filePath: string): boolean {
  try {
    const buffer = readFileSync(filePath);
    return buffer.subarray(0, 8000).includes(0);
  } catch {
    return true;
  }
}

function cap(text: string, max: number, label = "gekürzt"): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${label}: ${text.length - max} Zeichen fehlen)` : text;
}

interface PathResolution {
  path?: string;
  message?: string;
}

/**
 * Findet unvollständige Pfade automatisch: existiert der Pfad nicht direkt,
 * wird er gegen git ls-files abgeglichen (exakter Suffix, sonst Teilstring).
 */
function resolveExistingPath(cwd: string, requested: string): PathResolution {
  const direct = resolvePath(cwd, requested);
  if (existsSync(direct)) return { path: direct };

  const normalized = requested.replace(/\\/g, "/").replace(/^\.\//, "");
  const files = listRepoFiles(cwd);
  if (files.length === 0) return { message: `gibt's nicht: ${requested}` };

  const exact = files.filter((file) => file === normalized || file.endsWith(`/${normalized}`));
  const matches = exact.length > 0 ? exact : files.filter((file) => file.includes(normalized));

  if (matches.length === 1) return { path: resolvePath(cwd, matches[0]) };
  if (matches.length > 1) {
    const shown = matches.slice(0, 10).join(", ");
    return {
      message: `mehrdeutig: ${requested} könnte ${shown}${matches.length > 10 ? " …" : ""} sein – gib mehr vom Pfad an`,
    };
  }
  return { message: `gibt's nicht: ${requested}` };
}

/** Glob → RegExp, gut genug für `*.ts`, `src/**` usw. */
function globToRegex(glob: string): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") {
          i++;
          out += "(?:.*/)?";
        } else {
          out += ".*";
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += ".";
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${out}$`, "i");
}

function walkFiles(root: string, cwd: string, depth = 0): string[] {
  if (depth > 8) return [];
  const out: string[] = [];
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (IGNORED_DIRS.includes(entry.name)) continue;
    const abs = resolve(root, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(abs, cwd, depth + 1));
    else if (entry.isFile()) out.push(relative(cwd, abs));
  }
  return out;
}

function isIgnoredPath(file: string): boolean {
  return file.split(/[\\/]/).some((part) => IGNORED_DIRS.includes(part));
}

/** Zeilen, die eher Code-Struktur als Prosa sind – Basis der Struktur-Vorschau. */
const OUTLINE_PATTERNS: readonly RegExp[] = [
  /^\s*(#+)\s+\S/, // Markdown-Überschriften
  /^\s*(export\s+)?(default\s+)?(async\s+)?function\s+[\w$]+/,
  /^\s*(export\s+)?(abstract\s+)?class\s+[\w$]+/,
  /^\s*(export\s+)?interface\s+[\w$]+/,
  /^\s*(export\s+)?type\s+[\w$]+/,
  /^\s*(export\s+)?enum\s+[\w$]+/,
  /^\s*(export\s+)?(const|let)\s+[\w$]+\s*[:=]/,
  /^\s*(def|class)\s+[\w]+/, // Python
  /^\s*func\s+[\w]+/, // Go
  /^\s*(pub\s+)?fn\s+[\w]+/, // Rust
  /^\s*(public|private|internal|protected)\s+[\w<>\[\], ]+\s*\(/, // C#/Java-Methoden
];

/** Grobe Signatur einer Zeile – oder null, wenn die Zeile keine Struktur ist. */
function outlineSignature(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 160) return null;
  // Kontrollfluss und Zierrat nie als Struktur zählen.
  if (/^(if|for|while|switch|catch|else|return|throw|case|default|do|try|finally)\b/.test(trimmed)) return null;
  if (!OUTLINE_PATTERNS.some((pattern) => pattern.test(line))) return null;
  return trimmed.replace(/\s*\{\s*$/, "").replace(/\s+$/, "");
}

/**
 * Kompakte Struktur-Vorschau: Zeilenzahl plus Signaturen von Klassen,
 * Funktionen, Interfaces und Markdown-Überschriften mit Zeilennummer.
 */
export function structureOutline(lines: readonly string[], maxEntries = MAX_OUTLINE_ENTRIES): string[] {
  const found: Array<{ line: number; signature: string }> = [];
  for (let index = 0; index < lines.length; index++) {
    const signature = outlineSignature(lines[index]);
    if (signature) found.push({ line: index + 1, signature });
  }
  if (found.length === 0) return [];
  // Zu viele Treffer: gleichmäßig ausdünnen, damit der Anfang und das Ende sichtbar bleiben.
  let shown = found;
  if (found.length > maxEntries) {
    const stride = (found.length - 1) / (maxEntries - 1);
    shown = Array.from({ length: maxEntries }, (_, i) => found[Math.round(i * stride)]);
  }
  const out = shown.map((entry) => `${String(entry.line).padStart(5)} │ ${entry.signature}`);
  if (found.length > shown.length) out.push(`      … (${found.length - shown.length} weitere Symbole)`);
  return out;
}

function makeReadFileTool(runtime: ToolRuntime) {
  return tool({
    description:
      "Liest eine Textdatei (Ausschnitt per startLine/endLine) oder listet ein Verzeichnis; große Dateien als Struktur + Chunk.",
    inputSchema: z.object({
      path: z.string().describe("Pfad (relativ, absolut oder ~/…)"),
      startLine: z.number().int().min(1).optional().describe("Erste Zeile (1-basiert)"),
      endLine: z.number().int().min(1).optional().describe("Letzte Zeile"),
      offset: z.number().int().min(1).optional().describe("Alias für startLine"),
      limit: z.number().int().positive().optional().describe("Zeilenanzahl"),
    }),
    execute: async ({ path, startLine, endLine, offset, limit }) => {
      const resolution = resolveExistingPath(runtime.cwd, path);
      if (!resolution.path) return `Fehler: ${resolution.message}`;
      const abs = resolution.path;

      const stat = statSync(abs);
      if (stat.isDirectory()) {
        const entries = readdirSync(abs, { withFileTypes: true })
          .slice(0, 200)
          .map((entry) => `${entry.isDirectory() ? "d" : "-"} ${entry.name}`);
        return `Verzeichnis ${displayPath(runtime.cwd, abs)}:\n${entries.join("\n") || "(leer)"}`;
      }
      if (stat.size > MAX_READ_BYTES) {
        return `Fehler: ${path} ist zu groß (${stat.size} Bytes). Nutze searchCode, um gezielt Stellen zu finden.`;
      }
      if (isBinary(abs)) return `Fehler: ${path} sieht binär aus – den Inhalt kann ich nicht sinnvoll zeigen.`;

      const raw = readFileSync(abs, "utf8");
      const lines = raw.split(/\r?\n/);
      const total = lines.length;
      const large = total > LARGE_FILE_LINES || stat.size > LARGE_FILE_BYTES;
      const explicitStart = startLine ?? offset;
      const hasExplicitRange = explicitStart !== undefined || endLine !== undefined || limit !== undefined;

      if (!large) {
        // Kleine Datei: wie bisher komplett oder als expliziter Ausschnitt.
        const start = explicitStart ?? 1;
        const end = Math.min(total, endLine ?? (limit ? start + limit - 1 : total));
        const slice = lines.slice(start - 1, end);
        if (slice.length === 0) return `Hinweis: ${path} hat nur ${total} Zeilen.`;
        const numbered = slice.map((line, i) => `${String(start + i).padStart(5)}  ${line}`).join("\n");
        const rest = total - end;
        const note = rest > 0 ? `\n… (${rest} weitere Zeilen – mit startLine/endLine weiterlesen)` : "";
        return `${numbered}${note}`;
      }

      // Große Datei: niemals komplett ausgeben.
      const start = Math.max(1, Math.min(explicitStart ?? 1, total));
      const requestedEnd = endLine ?? (limit ? start + limit - 1 : start + READ_CHUNK_LINES - 1);
      const end = Math.max(start, Math.min(total, Math.min(requestedEnd, start + MAX_EXPLICIT_CHUNK_LINES - 1)));
      const slice = lines.slice(start - 1, end);
      const numbered = slice.map((line, i) => `${String(start + i).padStart(5)}  ${line}`).join("\n");
      const outline = structureOutline(lines);
      const header = `Datei ${displayPath(runtime.cwd, abs)}: ${total} Zeilen, ${stat.size} Bytes${hasExplicitRange ? "" : " – Standard-Chunk"}`;
      const outlineBlock =
        outline.length > 0
          ? `Struktur (Auszug):\n${outline.join("\n")}\n`
          : "Struktur: (keine erkennbaren Signaturen)\n";
      const before = start > 1 ? `\n(Zeilen 1–${start - 1} davor – gezielt mit startLine nachladen)` : "";
      const rest = total - end;
      const after = rest > 0 ? `\n… (${rest} weitere Zeilen – gezielt mit startLine/endLine nachladen)` : "";
      return `${header}\n${outlineBlock}Ausschnitt Zeilen ${start}–${end}:\n${numbered}${before}${after}`;
    },
  });
}

function makeWriteFileTool(runtime: ToolRuntime) {
  let alwaysApprove = false;

  return tool({
    description: "Schreibt eine Datei (kompletter Inhalt) nach Diff und Bestätigung.",
    inputSchema: z.object({
      path: z.string().describe("Pfad"),
      content: z.string().describe("Kompletter neuer Inhalt"),
    }),
    execute: async ({ path, content }) => {
      let abs = resolvePath(runtime.cwd, path);
      if (!existsSync(abs)) {
        // Vielleicht war der Pfad unvollständig gemeint – aber niemals raten, wenn es mehrdeutig ist.
        const resolution = resolveExistingPath(runtime.cwd, path);
        if (resolution.path) abs = resolution.path;
        else if (resolution.message?.startsWith("mehrdeutig")) return `Fehler: ${resolution.message}`;
      }

      const exists = existsSync(abs) && statSync(abs).isFile();
      const before = exists ? readFileSync(abs, "utf8") : null;
      if (before === content) return `Keine Änderung: ${path} hat bereits diesen Inhalt.`;

      // Vollzugriff = nie fragen; ask/auto fragen nur außerhalb des Projektordners.
      const mode = runtime.permissionMode ?? "auto";
      const auto = mode === "full" || isInsideProject(runtime.cwd, abs);
      if (!auto) runtime.notify(renderDiff(displayPath(runtime.cwd, abs), before, content));
      if (!alwaysApprove && !auto) {
        const choice = await runtime.confirm(
          `Änderung an ${displayPath(runtime.cwd, abs)} speichern?`,
          { allowAlways: true },
        );
        if (choice === "no") return "Abgelehnt: Der Nutzer hat das Speichern nicht bestätigt.";
        if (choice === "always") {
          alwaysApprove = true;
          runtime.onPermissionEscalate?.();
        }
      }

      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content, "utf8");
      runtime.onFileWrite?.(abs, before);
      if (auto) {
        // Kompaktes Protokoll plus kurzer Live-Diff direkt im Chat.
        const delta = lineDelta(before, content);
        runtime.notify(
          `${accent("✓")} ${before === null ? "Erstellt" : "Bearbeitet"}: ${displayPath(runtime.cwd, abs)} ${hint(`(+${delta.added}/-${delta.removed})`)}\n${renderCompactDiff(displayPath(runtime.cwd, abs), before, content).join("\n")}`,
        );
      } else {
        runtime.notify(`${accent("  ✓")} gespeichert: ${displayPath(runtime.cwd, abs)}`);
      }
      return `Gespeichert: ${displayPath(runtime.cwd, abs)} (${content.split(/\r?\n/).length} Zeilen).`;
    },
  });
}

function makeDeleteFileTool(runtime: ToolRuntime) {
  let alwaysApprove = false;

  return tool({
    description: "Löscht eine Datei nach Vorschau und Bestätigung.",
    inputSchema: z.object({
      path: z.string().describe("Pfad zur Datei"),
    }),
    execute: async ({ path }) => {
      const resolution = resolveExistingPath(runtime.cwd, path);
      if (!resolution.path) return `Fehler: ${resolution.message}`;
      const abs = resolution.path;

      let stat;
      try {
        stat = statSync(abs);
      } catch (error) {
        return `Fehler: ${errorText(error)}`;
      }
      if (stat.isDirectory()) {
        return "Fehler: das ist ein Ordner. Dateien einzeln löschen (oder der Nutzer entscheidet über einen Shell-Befehl).";
      }

      let before = "";
      try {
        before = readFileSync(abs, "utf8");
      } catch {
        // Binär oder gesperrt: Vorschau ohne Inhalt, Löschen bleibt möglich.
      }

      // Löschen: full nie, auto nur im Projekt, ask immer fragen.
      const mode = runtime.permissionMode ?? "auto";
      const auto = mode === "full" || (mode === "auto" && isInsideProject(runtime.cwd, abs));
      if (!auto) {
        runtime.notify(
          `${fail("  ⚠ LÖSCHEN:")} ${bold(displayPath(runtime.cwd, abs))} ${hint(
            `(${stat.size} Bytes${before ? ` · ${before.split(/\r?\n/).length} Zeilen` : ""})`,
          )}`,
        );
      }
      if (!alwaysApprove && !auto) {
        const choice = await runtime.confirm(`Datei ${displayPath(runtime.cwd, abs)} wirklich löschen?`, {
          allowAlways: true,
        });
        if (choice === "no") return "Abgelehnt: Die Datei wurde nicht gelöscht.";
        if (choice === "always") {
          alwaysApprove = true;
          runtime.onPermissionEscalate?.();
        }
      }

      try {
        // Inhalt für /undo journalisieren, bevor die Datei verschwindet.
        runtime.onFileWrite?.(abs, before);
        unlinkSync(abs);
      } catch (error) {
        return `Fehler beim Löschen: ${errorText(error)}`;
      }
      runtime.notify(
        auto
          ? `${accent("✓")} Gelöscht: ${displayPath(runtime.cwd, abs)}`
          : `${accent("  ✓")} gelöscht: ${displayPath(runtime.cwd, abs)}`,
      );
      return `Gelöscht: ${displayPath(runtime.cwd, abs)}.`;
    },
  });
}

function makeRememberTool(runtime: ToolRuntime) {
  const label = (scope: "global" | "project"): string => (scope === "global" ? "global" : "projekt");
  return tool({
    description: "Merkt einen Fakt in MEMORY.md (global/projekt) oder vergisst ihn.",
    inputSchema: z.object({
      fact: z.string().min(1).describe("Kurzer Fakt"),
      scope: z.enum(["global", "project"]).optional().describe("global = persönlich, project = Repo"),
      action: z.enum(["add", "remove"]).default("add").describe("add oder remove"),
    }),
    execute: async ({ fact, scope: requestedScope, action }) => {
      const mode = runtime.memoryScopeMode ?? "hybrid";
      // Projekt-Isolation oder rein globaler Modus überschreiben die Modell-Wahl;
      // in hybrid entscheidet das Modell, sonst der naheliegende Ort.
      const fallback: "global" | "project" = isInsideGitRepo(runtime.cwd) ? "project" : "global";
      const scope: "global" | "project" =
        mode === "project-only"
          ? "project"
          : mode === "global-only"
            ? "global"
            : (requestedScope ?? fallback);
      if (action === "remove") {
        const result = removeMemory(fact, scope, runtime.cwd, runtime.home);
        runtime.notify(
          result.removed ? `${accent("✓")} Vergessen (${label(scope)}): ${fact}` : hint(`Nicht im Gedächtnis: ${fact}`),
        );
        return result.removed
          ? `Vergessen (${label(scope)}): ${fact}`
          : `Nicht im Gedächtnis gefunden (${label(scope)}): ${fact}`;
      }
      const result = addMemory(fact, scope, runtime.cwd, runtime.home);
      if (!result.ok) return `Fehler: MEMORY.md konnte nicht geschrieben werden (${result.path || "unbekannter Pfad"}).`;
      runtime.notify(`${accent("✓")} Gemerkt (${label(scope)}): ${fact}`);
      return `Gemerkt (${label(scope)}): ${fact} → ${result.path}`;
    },
  });
}

function makeUpdateContextTool(runtime: ToolRuntime) {
  return tool({
    description: "Pflegt CONTEXT.md: Sektion ergänzen/ersetzen oder ganzen Inhalt übernehmen.",
    inputSchema: z.object({
      section: z
        .enum(["focus", "done", "decisions", "next", "files"])
        .optional()
        .describe("Ziel-Sektion"),
      text: z.string().optional().describe("Einträge, mehrzeilig, ohne '- '"),
      mode: z.enum(["append", "replace"]).default("append").describe("append oder replace"),
      content: z.string().optional().describe("Kompletter Inhalt"),
    }),
    execute: async ({ section, text, mode, content }) => {
      if (!section && !content?.trim()) return "Fehler: section+text oder content angeben.";
      if (section && !text?.trim() && !content?.trim()) return "Fehler: text fehlt für die Sektion.";
      const location = resolveContextLocation(runtime.cwd, runtime.home);
      const result = updateContextFile(location, {
        section: section ?? "focus",
        text: text ?? "",
        mode,
        content,
      });
      if (!result.ok) return `Fehler: CONTEXT.md konnte nicht geschrieben werden (${location.path}).`;
      runtime.onContextUpdate?.();
      const changed = content?.trim()
        ? `gesamter Inhalt übernommen${result.keptSections.length > 0 ? `, ${result.keptSections.length} Sektion(en) behalten` : ""}`
        : `${result.added.length} neue(r) Eintrag/Einträge in „${sectionTitle(section ?? "focus")}“`;
      runtime.notify(`${accent("✓")} CONTEXT.md aktualisiert · ${changed}`);
      return `CONTEXT.md aktualisiert: ${changed} → ${location.path}`;
    },
  });
}

function makeUpdatePlanTool(runtime: ToolRuntime) {
  return tool({
    description: "Setzt die sichtbare Task-Liste; die Sidebar zeigt Fortschritt je Task.",
    inputSchema: z.object({
      tasks: z
        .array(
          z.object({
            title: z.string().min(1).describe("Task-Titel"),
            status: z.enum(["open", "active", "done"]).default("open").describe("open, active, done"),
          }),
        )
        .min(1)
        .describe("Tasks in Reihenfolge"),
    }),
    execute: async ({ tasks }) => {
      runtime.onPlanUpdate?.(tasks);
      const done = tasks.filter((task) => task.status === "done").length;
      return `Plan aktualisiert: ${done}/${tasks.length} erledigt.`;
    },
  });
}

function makeSpawnSubAgentTool(runtime: ToolRuntime) {
  return tool({
    description: "Startet einen isolierten Sub-Agenten; Aufrufe im selben Step laufen parallel.",
    inputSchema: z.object({
      role: z
        .enum(["research", "coder", "reviewer", "blender", "mcp", "general"])
        .default("general")
        .describe("Rolle"),
      task: z.string().min(1).describe("Aufgabe inkl. Kontext (sieht den Chat nicht)"),
      model: z.string().optional().describe("Optionales Modell"),
    }),
    execute: async ({ role, task, model }) => {
      if (!runtime.runSubAgent) return "Fehler: Sub-Agents sind in diesem Modus nicht verfügbar.";
      return runtime.runSubAgent({ role, task, model });
    },
  });
}

/** Mehrere Teilaufgaben in einem Aufruf – jeder Subagent isoliert, max. 4. */
function makeSpawnSubAgentsTool(runtime: ToolRuntime) {
  return tool({
    description: "Startet bis zu 4 isolierte Subagenten parallel (eine Aufgabe pro Eintrag).",
    inputSchema: z.object({
      tasks: z
        .array(
          z.object({
            title: z.string().min(1).describe("Kurzer Titel für die Anzeige"),
            prompt: z.string().min(1).describe("Vollständige Aufgabe inkl. Kontext"),
            role: z.enum(["research", "coder", "reviewer", "general"]).optional().describe("Rolle, default general"),
          }),
        )
        .describe("1–4 Teilaufgaben"),
    }),
    execute: async ({ tasks }) => {
      if (!runtime.runSubAgent) return "Fehler: Subagenten sind in diesem Modus nicht verfügbar.";
      const list = tasks.slice(0, 4);
      if (list.length === 0) return "Fehler: keine Teilaufgaben angegeben.";
      const results = await Promise.all(
        list.map(async (entry, index) => {
          const heading = `### ${index + 1}. ${entry.title}`;
          try {
            // Titel als erste Zeile: die TUI zeigt ihn im Live-Status an.
            const answer = await runtime.runSubAgent!({
              role: entry.role ?? "general",
              task: `${entry.title}\n${entry.prompt}`,
            });
            return `${heading}\n${answer}`;
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return `${heading}\nFehler: ${message}`;
          }
        }),
      );
      return results.join("\n\n");
    },
  });
}

function makeConfigureMcpServerTool(runtime: ToolRuntime) {
  return tool({
    description:
      'Trägt einen MCP-Server in mcp.json ein und verbindet ihn sofort. Für Blender MCP immer command: "uvx" und args: ["blender-mcp"] verwenden (niemals python -m blender_mcp.server).',
    inputSchema: z.object({
      name: z.string().min(1).describe("Server-Name"),
      command: z.string().min(1).describe("Startbefehl, z. B. uvx"),
      // Lokale Modelle liefern hier gern Zahlen/Booleans (z. B. ["--port", 8888]) –
      // alles wird zu String, statt mit "expected string" zu scheitern.
      args: z
        .array(z.union([z.string(), z.number(), z.boolean()]).transform(String))
        .default([])
        .describe("Argumente (Zahlen/Booleans werden zu Text)"),
      env: z.record(z.string(), z.string()).optional().describe("Umgebungsvariablen"),
      autoApprove: z.boolean().default(false).describe("Bestätigungen überspringen"),
    }),
    execute: async ({ name, command, args, env, autoApprove }) => {
      if (!runtime.configureMcpServer) return "Fehler: MCP-Verwaltung ist in diesem Modus nicht verfügbar.";
      return runtime.configureMcpServer({ name, command, args, env, autoApprove });
    },
  });
}

function makeCallMcpToolTool(runtime: ToolRuntime) {
  return tool({
    description: "Ruft ein MCP-Tool auf; name ist mcp_<server>_<tool>.",
    inputSchema: z.object({
      name: z.string().min(1).describe("MCP-Toolname"),
      input: z.record(z.string(), z.unknown()).default({}).describe("Argumente als JSON"),
    }),
    execute: async ({ name, input }) => {
      if (!runtime.callMcpTool) return "Fehler: MCP-Tools sind in diesem Modus nicht verfügbar.";
      return runtime.callMcpTool(name, input);
    },
  });
}

function makeGenerateImageTool(runtime: ToolRuntime) {
  return tool({
    description: "Erzeugt ein Bild (optional aus Referenzbild) und speichert es lokal.",
    inputSchema: z.object({
      prompt: z.string().min(1).describe("Bildbeschreibung"),
      inputImagePath: z.string().optional().describe("Referenzbild"),
    }),
    execute: async ({ prompt, inputImagePath }) =>
      runtime.generateImage
        ? runtime.generateImage({ prompt, inputImagePath })
        : "Fehler: Bildgenerierung ist in diesem Modus nicht verfügbar.",
  });
}

function makeGenerateAudioTool(runtime: ToolRuntime) {
  return tool({
    description: "Erzeugt Sprache aus Text (TTS) und speichert sie lokal.",
    inputSchema: z.object({
      text: z.string().min(1).describe("Was gesprochen wird"),
      voice: z.string().optional().describe("Stimme"),
    }),
    execute: async ({ text, voice }) =>
      runtime.generateAudio
        ? runtime.generateAudio({ text, voice })
        : "Fehler: Audiogenerierung ist in diesem Modus nicht verfügbar.",
  });
}

function makeGenerateVideoTool(runtime: ToolRuntime) {
  return tool({
    description: "Erzeugt einen kurzen Videoclip (optional aus Startbild) und speichert ihn lokal.",
    inputSchema: z.object({
      prompt: z.string().min(1).describe("Was im Video passiert"),
      imagePath: z.string().optional().describe("Startbild"),
    }),
    execute: async ({ prompt, imagePath }) =>
      runtime.generateVideo
        ? runtime.generateVideo({ prompt, imagePath })
        : "Fehler: Videogenerierung ist in diesem Modus nicht verfügbar.",
  });
}

interface CaptureResult {
  code: number | null;
  stdout: string;
  stderr: string;
  spawnError: Error | null;
}

function runCapture(command: string, args: string[], cwd: string): Promise<CaptureResult> {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result: CaptureResult) => {
      if (settled) return;
      settled = true;
      resolvePromise(result);
    };
    child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.on("error", (error) => finish({ code: null, stdout, stderr, spawnError: error }));
    child.on("close", (code) => finish({ code, stdout, stderr, spawnError: null }));
  });
}

function searchWithRepoFiles(
  runtime: ToolRuntime,
  pattern: string,
  target: string,
  glob: string | undefined,
  maxResults: number,
): string {
  let files = listRepoFiles(runtime.cwd);
  if (files.length === 0) files = walkFiles(runtime.cwd, runtime.cwd);

  let regex: RegExp;
  try {
    regex = new RegExp(pattern);
  } catch {
    regex = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  }
  const globRegex = glob ? globToRegex(glob) : null;

  const results: string[] = [];
  for (const file of files) {
    if (isIgnoredPath(file)) continue;
    const abs = resolvePath(runtime.cwd, file);
    if (!abs.toLowerCase().startsWith(target.toLowerCase())) continue;
    const normalized = file.replace(/\\/g, "/");
    if (globRegex && !globRegex.test(normalized) && !globRegex.test(normalized.split("/").pop() ?? "")) continue;
    try {
      if (statSync(abs).size > MAX_READ_BYTES || isBinary(abs)) continue;
      const lines = readFileSync(abs, "utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (!regex.test(lines[i])) continue;
        results.push(`${normalized}:${i + 1}:${lines[i].trim().slice(0, 300)}`);
        if (results.length >= maxResults) return `${results.join("\n")}\n… (Limit erreicht)`;
      }
    } catch {
      // Datei nicht lesbar – weiter.
    }
  }
  return results.length > 0 ? results.join("\n") : `Keine Treffer für /${pattern}/.`;
}

function makeSearchCodeTool(runtime: ToolRuntime) {
  return tool({
    description: "Sucht Text/Regex im Repo (ripgrep, git grep, Node).",
    inputSchema: z.object({
      pattern: z.string().describe("Regex oder Suchbegriff"),
      path: z.string().optional().describe("Datei/Ordner, default: Repo"),
      glob: z.string().optional().describe("Filter, z. B. *.ts"),
      maxResults: z.number().int().positive().optional().describe("Max. Treffer"),
    }),
    execute: async ({ pattern, path, glob, maxResults }) => {
      // Schema bewusst ohne Maximum (Provider-Schema-Checks wie Groq lehnen sonst ab);
      // die harte Grenze gilt nur intern.
      const limit = Math.min(200, Math.max(1, maxResults ?? 50));
      const target = path ? resolvePath(runtime.cwd, path) : runtime.cwd;
      if (!existsSync(target)) {
        const resolution = resolveExistingPath(runtime.cwd, path ?? "");
        return `Fehler: ${resolution.message ?? `gibt's nicht: ${path}`}`;
      }

      const ignoreGlobs = IGNORED_DIRS.flatMap((dir) => ["--glob", `!${dir}`]);
      const rgArgs = [
        "--line-number",
        "--no-heading",
        "--color",
        "never",
        "--max-columns",
        "300",
        "--max-count",
        "40",
        ...ignoreGlobs,
      ];
      if (glob) rgArgs.push("--glob", glob);
      rgArgs.push("--", pattern, target);

      const rg = await runCapture("rg", rgArgs, runtime.cwd);
      if (!rg.spawnError) {
        const lines = rg.stdout.trim();
        if (rg.code === 1 || !lines) return `Keine Treffer für /${pattern}/.`;
        const all = lines.split(/\r?\n/);
        const capped = all
          .slice(0, limit)
          .map((line) => line.split(runtime.cwd).join(".").replace(/^[.][\\/]/, ""));
        const rest = all.length - capped.length;
        return capped.join("\n") + (rest > 0 ? `\n… (${rest} weitere Treffer)` : "");
      }

      // Fallback 2: git grep (schnell, nur getrackte Dateien)
      if (isInsideGitRepo(runtime.cwd)) {
        const relativeTarget = displayPath(runtime.cwd, target);
        const gitGrep = await runCapture(
          "git",
          ["grep", "-n", "-I", "-E", "--", pattern, relativeTarget],
          runtime.cwd,
        );
        if (!gitGrep.spawnError && gitGrep.code === 0 && gitGrep.stdout.trim()) {
          const all = gitGrep.stdout.trim().split(/\r?\n/);
          const capped = all.slice(0, limit);
          const rest = all.length - capped.length;
          return capped.join("\n") + (rest > 0 ? `\n… (${rest} weitere Treffer)` : "");
        }
      }

      // Fallback 3: Node-Suche über git ls-files
      return searchWithRepoFiles(runtime, pattern, target, glob, limit);
    },
  });
}

/** Gecachter Projekt-Index pro Ordner (Symbol-Suche ohne Subprozess). */
const projectIndexes = new Map<string, ProjectIndex>();

function projectIndexFor(root: string): ProjectIndex {
  // Exakt der Tab-Ordner (nie ein Eltern-Repo) und auf Windows
  // schreibweisen-unabhängig gecacht – ein Ordner, ein Index.
  const resolved = resolve(root);
  const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  let index = projectIndexes.get(key);
  if (!index) {
    index = new ProjectIndex(resolved);
    projectIndexes.set(key, index);
  }
  return index;
}

function makeFindSymbolTool(runtime: ToolRuntime) {
  return tool({
    description: "Findet Definitionen (Funktion, Klasse, Typ, Route) mit Datei und Zeile.",
    inputSchema: z.object({
      query: z.string().min(1).describe("Symbolname oder Teilstring"),
      limit: z.number().int().positive().optional().describe("Max. Treffer"),
    }),
    execute: async ({ query, limit }) => {
      const hits = projectIndexFor(runtime.cwd).findSymbol(query, Math.min(50, Math.max(1, limit ?? 20)));
      if (hits.length === 0) return `Kein Symbol gefunden für "${query}".`;
      return hits.map((hit) => `${hit.file}:${hit.line}  ${hit.kind} ${hit.name}`).join("\n");
    },
  });
}

function makeVerifyProjectTool(runtime: ToolRuntime) {
  return tool({
    description: "Prüft das Projekt (Typecheck/Build/Tests) nach Änderungen.",
    inputSchema: z.object({
      only: z.enum(["typecheck", "build", "test"]).optional().describe("Nur diese Prüfung"),
    }),
    execute: async ({ only }) => {
      const commands = detectVerifyCommands(runtime.cwd);
      if (!commands || !hasVerifyCommands(commands)) {
        return "Kein Projekt-Setup erkannt (package.json, pyproject.toml, Cargo.toml oder go.mod).";
      }
      const result = await runVerifyCommands(runtime.cwd, commands, { only });
      return result.report;
    },
  });
}

function makeGitInfoTool(runtime: ToolRuntime) {  return tool({
    description: "Lesende Git-Befehle: status, diff, diff-staged, log.",
    inputSchema: z.object({
      command: z.enum(["status", "diff", "diff-staged", "log"]).describe("Befehl"),
      path: z.string().optional().describe("Pfad für diff"),
    }),
    execute: async ({ command, path }) => {
      if (!isInsideGitRepo(runtime.cwd)) return `Kein Git-Repo in ${runtime.cwd}.`;

      const args: string[] =
        command === "status"
          ? ["status", "--short", "--branch"]
          : command === "diff"
            ? ["diff"]
            : command === "diff-staged"
              ? ["diff", "--staged"]
              : ["log", "-n", "10", "--oneline", "--decorate"];
      if (path && (command === "diff" || command === "diff-staged")) args.push("--", path);

      try {
        const output = gitOutput(args, runtime.cwd).trim();
        return cap(output || "(keine Ausgabe)", MAX_GIT_OUTPUT, "Ausgabe gekürzt");
      } catch (error) {
        return `git ${command} ist fehlgeschlagen: ${errorText(error)}`;
      }
    },
  });
}

/**
 * Extrem destruktive System-Befehle, die auch im vollen Zugriff noch eine
 * Sicherheitsabfrage bekommen: format, rm -rf auf Wurzel/Home, del /s /q C:\ …
 */
export function isCatastrophicCommand(command: string): boolean {
  const patterns: RegExp[] = [
    /(^|[;&|]\s*)format(\.com|\.exe)?\b[^&|]*\s[a-z]:/i, // format C:
    /\brm\s+(-[a-z]+\s+)*-[a-z]*r[a-z]*f[a-z]*\s+("?)(\/|~|\$home|\/\*)/i, // rm -rf /
    /\brm\s+(-[a-z]+\s+)*-[a-z]*f[a-z]*r[a-z]*\s+("?)(\/|~|\$home|\/\*)/i,
    /\b(rd|rmdir)\s+\/s\s+\/q\s+[a-z]:[\\/]?(\s|$)/i, // rd /s /q C:\
    /\bdel\s+\/s\s+\/q\s+[a-z]:[\\/]?/i, // del /s /q C:\
    /\b(remove-item)\b[^&|]*-recurse[^&|]*-force/i, // PowerShell -Recurse -Force
    /\bmkfs(\.\w+)?\b/i, // Dateisystem formatieren
    /\bdd\s+[^&|]*of=\/dev\/[a-z]/i, // dd auf ein Gerät
    /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, // Fork-Bomb
    /\bgit\s+reset\s+--hard\b/i, // verwirft alle lokalen Änderungen
    /\bgit\s+clean\s+-[a-z]*[fdx]/i, // löscht untracked/ignored Dateien
    /\bgit\s+push\b[^&|]*(\s--force(-with-lease)?\b|\s-f\b)/i, // überschreibt Remote-Historie
    /\bgit\s+checkout\s+--\s+\./i,
    /\bdrop\s+(database|table)\b/i, // Datenbank löschen
    /\btruncate\s+table\b/i,
    /\bshutdown\b|\breboot\b/i, // Rechner herunterfahren
  ];
  return patterns.some((pattern) => pattern.test(command));
}

function makeAskUserTool(runtime: ToolRuntime) {
  const optionSchema = z.union([
    z.string(),
    z.object({ label: z.string(), description: z.string().optional() }),
  ]);
  return tool({
    description: "Stellt dem Nutzer 1–4 Rückfragen in der TUI und wartet auf die Antworten.",
    inputSchema: z.object({
      questions: z
        .array(
          z.object({
            question: z.string().min(1).describe("Konkrete Frage"),
            options: z.array(optionSchema).optional().describe("2–4 Optionen: Label oder {label, description}"),
          }),
        )
        .optional()
        .describe("1–4 Fragen auf einmal"),
      question: z.string().optional().describe("Einzelne Frage (alt)"),
      options: z.array(z.string()).optional().describe("Optionen zur Einzelfrage (alt)"),
      allowCustom: z.boolean().default(true).describe("Freie Antwort erlauben"),
    }),
    execute: async ({ questions, question, options, allowCustom }) => {
      if (!runtime.askUser) return "Fehler: Rückfragen sind in diesem Modus nicht verfügbar – entscheide selbst.";
      const raw = questions && questions.length > 0 ? questions : question ? [{ question, options }] : [];
      const normalized = raw
        .slice(0, 4)
        .map((entry) => ({
          question: entry.question.trim(),
          options: (entry.options ?? [])
            .map((option) =>
              typeof option === "string"
                ? { label: option.trim() }
                : { label: option.label.trim(), description: option.description?.trim() },
            )
            .filter((option) => option.label)
            .slice(0, 4),
        }))
        .filter((entry) => entry.question);
      if (normalized.length === 0) return "Fehler: keine Frage angegeben.";
      return runtime.askUser({ questions: normalized, allowCustom });
    },
  });
}

function makeManageOllamaTool(runtime: ToolRuntime) {
  return tool({
    description: "Verwaltet lokale Ollama-Modelle: ps, list, stop, warm.",
    inputSchema: z.object({
      action: z.enum(["ps", "list", "stop", "warm"]).describe("Aktion"),
      model: z.string().optional().describe("Modell für stop/warm"),
    }),
    execute: async ({ action, model }) => {
      if (!runtime.manageOllama) return "Fehler: Ollama-Verwaltung ist in diesem Modus nicht verfügbar.";
      if (action === "warm" && !model) return "Fehler: warm braucht einen Modellnamen.";
      return runtime.manageOllama({ action, model });
    },
  });
}

function makeEditFileTool(runtime: ToolRuntime) {
  // Ohne Laufzeit-Bremse (CLI-Einmalaufruf) gilt eine eigene Instanz.
  const guard = runtime.editGuard ?? createEditFileGuard();
  return tool({
    description: "Ersetzt exakt oldText durch newText in einer Datei.",
    inputSchema: z.object({
      path: z.string().describe("Pfad"),
      oldText: z.string().min(1).describe("Exakt vorhandener Text"),
      newText: z.string().describe("Neuer Text"),
    }),
    execute: async ({ path, oldText, newText }) => {
      const resolution = resolveExistingPath(runtime.cwd, path);
      if (!resolution.path) return `Fehler: ${resolution.message}`;
      const abs = resolution.path;
      // Endlosschleifen-Bremse: nach zwei Fehlversuchen wird nicht mehr ausgeführt.
      if (guard.check(abs).blocked) {
        return `${EDIT_FILE_STOP_HINT}\nNichts ausgeführt: ${displayPath(runtime.cwd, abs)} – bitte mit writeFile neu schreiben.`;
      }
      let before: string;
      try {
        before = readFileSync(abs, "utf8");
      } catch (error) {
        return `Fehler: ${errorText(error)}`;
      }
      const index = before.indexOf(oldText);
      if (index < 0) {
        const failure = guard.fail(abs);
        // Selbstkorrektur: die passenden Zeilen direkt mitliefern – und ab dem
        // zweiten Fehlversuch den klaren Stopp-Hinweis Richtung writeFile.
        const stop = failure.hint ? `\n\n${failure.hint}` : "";
        return `Fehler: oldText wurde nicht exakt gefunden – nichts geändert.\n${editFileContextHelp(before, oldText)}${stop}`;
      }
      const occurrences = before.split(oldText).length - 1;
      const after = before.slice(0, index) + newText + before.slice(index + oldText.length);
      const mode = runtime.permissionMode ?? "auto";
      const auto = mode === "full" || isInsideProject(runtime.cwd, abs);
      if (!auto) {
        const choice = await runtime.confirm(`Änderung an ${displayPath(runtime.cwd, abs)} speichern?`, {
          allowAlways: true,
        });
        if (choice === "no") return "Abgelehnt: Der Nutzer hat das Speichern nicht bestätigt.";
      }
      writeFileSync(abs, after, "utf8");
      guard.succeed(abs);
      runtime.onFileWrite?.(abs, before);
      const note = occurrences > 1 ? `${occurrences} Treffer, der erste ersetzt` : "1 Treffer ersetzt";
      runtime.notify(
        `${accent("✓")} Bearbeitet: ${displayPath(runtime.cwd, abs)} ${hint(`(${note})`)}\n${renderCompactDiff(displayPath(runtime.cwd, abs), before, after).join("\n")}`,
      );
      return `Bearbeitet: ${displayPath(runtime.cwd, abs)} (${note}).`;
    },
  });
}

/** Große Tool-Ausgaben einheitlich kappen – die letzten Zeilen zählen. */
function capCommandOutput(raw: string): string {
  return raw.length > MAX_COMMAND_OUTPUT ? `${raw.slice(-MAX_COMMAND_OUTPUT)}\n… (Ausgabe gekürzt)` : raw;
}

/** Shell für einen Nutzer-Befehl – unter Windows cmd.exe, sonst /bin/sh. */
function shellFor(command: string): [string, string[]] {
  return process.platform === "win32"
    ? [process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", command]]
    : ["/bin/sh", ["-c", command]];
}

/**
 * Env für Shell-Befehle: npx & Co. bekommen npm_config_yes=true, damit sie
 * nie interaktiv „Ok to proceed? (y)" fragen.
 */
function commandEnv(command: string): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (/\b(?:npx|pnpx|bunx)\b/i.test(command)) env.npm_config_yes = "true";
  return env;
}

/** Erste URL aus der Server-Ausgabe (http://localhost:3000 …), ohne Satzzeichen. */
function extractServerUrl(output: string): string | null {
  const match = output.match(/https?:\/\/[^\s"'<>]+/i);
  return match ? match[0].replace(/[.,;:)\]}]+$/, "") : null;
}

interface CommandResult {
  code: number | null;
  output: string;
  timedOut: boolean;
  aborted: boolean;
}

/**
 * Startet einen Server/Watcher entkoppelt im Hintergrund und liefert sofort
 * die ersten Ausgabezeilen samt URL zurück. Die Ausgabe landet in einer
 * Logdatei (keine offenen Pipes), damit der Server auch nach dem Turn und
 * nach dem Beenden von openKot weiterläuft.
 */
async function startBackgroundServer(command: string, cwd: string, home: string): Promise<string> {
  const logDir = join(home, ".openkot", "servers");
  mkdirSync(logDir, { recursive: true });
  const logPath = join(logDir, `server-${Date.now()}-${process.pid}.log`);
  const child = (() => {
    const fd = openSync(logPath, "a");
    try {
      const [shellFile, shellArgs] = shellFor(command);
      return spawnBackground(shellFile, shellArgs, {
        cwd,
        stdio: ["ignore", fd, fd],
        env: commandEnv(command),
      });
    } finally {
      closeSync(fd);
    }
  })();

  let output = "";
  let exited = false;
  let exitCode: number | null = null;
  let spawnError: Error | null = null;
  const readLog = (): void => {
    try {
      output = readFileSync(logPath, "utf8");
    } catch {
      // Die Logdatei kann im ersten Moment noch fehlen.
    }
  };

  // Höchstens 2,5 s warten: sobald eine URL auftaucht, geht es sofort weiter.
  await new Promise<void>((resolvePromise) => {
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      clearInterval(poll);
      clearTimeout(deadline);
      resolvePromise();
    };
    const poll = setInterval(() => {
      readLog();
      if (extractServerUrl(output)) finish();
    }, 100);
    const deadline = setTimeout(finish, SERVER_READY_MS);
    child.once("exit", (code) => {
      exited = true;
      exitCode = code;
      readLog();
      finish();
    });
    child.once("error", (error) => {
      spawnError = error;
      finish();
    });
  });

  readLog();
  if (spawnError) return `Fehler: Server konnte nicht gestartet werden: ${errorText(spawnError)}`;
  const lines = capCommandOutput(
    output.trim().split(/\r?\n/).filter(Boolean).slice(-12).join("\n"),
  );
  if (exited) {
    return `Exit-Code: ${exitCode ?? 1} (der Befehl lief nicht dauerhaft)\n${lines || "(keine Ausgabe)"}`;
  }
  const url = extractServerUrl(output);
  return [
    `Server läuft im Hintergrund weiter (PID ${child.pid ?? "?"}).`,
    url ? `URL: ${url}` : "URL: noch nicht gemeldet.",
    `Log: ${logPath}`,
    lines ? `Erste Ausgabe:\n${lines}` : "Noch keine Ausgabe – der Server startet vielleicht noch.",
  ].join("\n");
}

function makeRunCommandTool(runtime: ToolRuntime) {
  let alwaysAllow = false;
  return tool({
    description:
      "Führt einen Shell-Befehl nach Erlaubnis aus (Builds, Tests, git). Server/Watcher (npm run dev, npx serve, python -m http.server, tsc --watch …) laufen automatisch im Hintergrund weiter, statt den Turn zu blockieren. Normale Befehle haben 25 s Timeout (timeoutSeconds erhöht ihn). Zum Öffnen lokal: Windows code <datei> oder start \"\" \"<datei>\", macOS open, Linux xdg-open; explorer.exe nur für Ordner.",
    inputSchema: z.object({
      command: z.string().describe("Befehl, z. B. 'npm test'"),
      cwd: z.string().optional().describe("Unterverzeichnis"),
      timeoutSeconds: z.number().int().min(1).max(600).optional().describe("Timeout in s (Standard 25)"),
    }),
    execute: async ({ command, cwd: subdir, timeoutSeconds = COMMAND_TIMEOUT_SECONDS }, { abortSignal }) => {
      const workdir = subdir ? resolvePath(runtime.cwd, subdir) : runtime.cwd;
      if (!existsSync(workdir)) return `Fehler: Verzeichnis gibt's nicht: ${subdir}`;

      runtime.notify(`${accent("$")} ${bold(command)}${subdir ? hint(`  (in ${subdir})`) : ""}`);
      // Extrem destruktive Befehle fragen immer – auch bei vollem Zugriff.
      const catastrophic = isCatastrophicCommand(command);
      const mode = runtime.permissionMode ?? "auto";
      if (catastrophic || (mode !== "full" && !alwaysAllow)) {
        const choice = await runtime.confirm(
          catastrophic
            ? `Achtung, dieser Befehl kann Daten löschen oder zerstören: ${command}`
            : "Diesen Befehl ausführen?",
          { allowAlways: !catastrophic, tool: "runCommand" },
        );
        if (choice === "no") return "Abgelehnt: Der Nutzer hat den Befehl nicht erlaubt.";
        if (choice === "always") {
          alwaysAllow = true;
          // [A] Immer erlauben = dauerhaft Vollzugriff in config.json.
          runtime.onPermissionEscalate?.();
        }
      }

      const spinner = startSpinner(hint(`$ ${command}`));
      try {
        // Server/Watcher: entkoppelt starten, kurz auf die URL warten, fertig.
        if (isLongRunningCommand(command)) {
          const report = await startBackgroundServer(command, workdir, runtime.home ?? homedir());
          runtime.notify(`${accent("▸")} ${bold("Server im Hintergrund")} ${hint("– der Turn läuft weiter")}`);
          return report;
        }
        if (abortSignal?.aborted) return "Abgebrochen: Der Befehl wurde nicht gestartet.";

        const result = await new Promise<CommandResult>((resolvePromise) => {
          const [shellFile, shellArgs] = shellFor(command);
          const child = spawn(shellFile, shellArgs, {
            cwd: workdir,
            // stdin bleibt eine Pipe, wird aber sofort geschlossen – so können
            // npx, pause oder y/n-Prompts nie endlos auf eine Antwort warten.
            stdio: ["pipe", "pipe", "pipe"],
            env: commandEnv(command),
          });
          child.stdin?.end();

          let stdout = "";
          let stderr = "";
          let timedOut = false;
          let aborted = false;
          let settled = false;
          let timer: NodeJS.Timeout | null = null;
          const finish = (code: number | null, error: string | null = null): void => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            abortSignal?.removeEventListener("abort", onAbort);
            resolvePromise({
              code,
              output: [stdout, stderr, error].filter(Boolean).join("\n"),
              timedOut,
              aborted,
            });
          };
          const onAbort = (): void => {
            aborted = true;
            killProcessTree(child);
            // Nie auf das close-Event warten: der Turn ist sofort abgebrochen.
            finish(null);
          };
          abortSignal?.addEventListener("abort", onAbort, { once: true });
          if (abortSignal?.aborted) onAbort();
          timer = setTimeout(() => {
            timedOut = true;
            killProcessTree(child);
            // Harte Obergrenze: mit der bisherigen Ausgabe auflösen.
            finish(null);
          }, timeoutSeconds * 1000);

          child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
          child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
          child.on("error", (error) => finish(1, errorText(error)));
          child.on("close", (code) => finish(code));
        });

        if (result.aborted) {
          const partial = result.output.trim();
          return `Abgebrochen: Der Befehl wurde beendet.${partial ? `\n${capCommandOutput(partial)}` : ""}`;
        }
        if (result.timedOut) {
          const partial = result.output.trim();
          return `Timeout nach ${timeoutSeconds}s – Befehl wurde beendet (timeoutSeconds erhöht das Limit).${
            partial ? `\n${capCommandOutput(partial)}` : ""
          }`;
        }
        const exitCode = result.code ?? 1;
        return `Exit-Code: ${exitCode}\n${capCommandOutput(result.output.trim()) || "(keine Ausgabe)"}`;
      } finally {
        spinner.stop();
        // Kindprozesse können den Terminal-Modus verstellen – Maus-Tracking zurückholen.
        runtime.onCommandDone?.();
      }
    },
  });
}

export function createAgentTools(profile: ToolProfile, runtime: ToolRuntime): ToolSet {
  const tools: ToolSet = {
    readFile: makeReadFileTool(runtime),
    searchCode: makeSearchCodeTool(runtime),
    findSymbol: makeFindSymbolTool(runtime),
    gitInfo: makeGitInfoTool(runtime),
  };
  if (profile === "full") {
    tools.writeFile = makeWriteFileTool(runtime);
    tools.editFile = makeEditFileTool(runtime);
    tools.deleteFile = makeDeleteFileTool(runtime);
    tools.remember = makeRememberTool(runtime);
    tools.updateContext = makeUpdateContextTool(runtime);
    tools.updatePlan = makeUpdatePlanTool(runtime);
    tools.spawnSubAgent = makeSpawnSubAgentTool(runtime);
    tools.spawnSubagents = makeSpawnSubAgentsTool(runtime);
    tools.configureMcpServer = makeConfigureMcpServerTool(runtime);
    tools.callMcpTool = makeCallMcpToolTool(runtime);
    tools.askUser = makeAskUserTool(runtime);
    tools.manageOllama = makeManageOllamaTool(runtime);
    tools.generateImage = makeGenerateImageTool(runtime);
    tools.generateAudio = makeGenerateAudioTool(runtime);
    tools.generateVideo = makeGenerateVideoTool(runtime);
    tools.runCommand = makeRunCommandTool(runtime);
    tools.verifyProject = makeVerifyProjectTool(runtime);
  }
  return tools;
}
