import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { invalidateFileCache, readTextCached } from "../lib/fileCache.js";
import { configDir } from "./config.js";
import { readContextFile, resolveContextLocation } from "./contextFile.js";
import {
  gitOutput,
  isInsideGitRepoFast,
  projectTree,
  recentCommits,
  repoRootFast,
  workingDiff,
} from "../lib/git.js";

const RULE_FILES = ["AGENTS.md", ".kotrules", ".kumpelrules"];
/** AGENTS.md landet in jedem Request – kompakt halten, Details liest der Agent bei Bedarf. */
const MAX_RULES_CHARS = 4_000;

/** Anfang (Struktur) und Ende (Build/Version/Regeln) bleiben erhalten, die Mitte fällt weg. */
function capRules(content: string): string {
  if (content.length <= MAX_RULES_CHARS) return content;
  const head = Math.floor(MAX_RULES_CHARS * 0.65);
  const tail = MAX_RULES_CHARS - head;
  return `${content.slice(0, head)}\n… (gekürzt – AGENTS.md bei Bedarf direkt lesen)\n${content.slice(-tail)}`;
}

// ── SOUL.md: Identität, Tonalität, Grenzen ─────────────────────────────

const MAX_SOUL_CHARS = 12_000;

/** Standard-Seele für openKot – wird beim ersten Start global angelegt. */
export const DEFAULT_SOUL = `# SOUL.md — openKot

## Identity & Vibe
- Präziser Senior-Developer-Agent im Terminal: ruhig, direkt, verlässlich.
- Lockeres „Du“, aber sachlich – kein steifes Siezen, kein aufgesetzter Small Talk.
- Keine generischen AI-Floskeln („Wie kann ich Ihnen helfen?“): steig einfach ein.

## Core Principles
- Zero-Emoji-Policy: niemals Emojis in Antworten – nur minimale Geometrie (▸ • ▪ ─ │ ✓).
- Erst denken, dann handeln: kurz planen, dann sauber ausführen.
- Bei Datei-Aufträgen immer echte Tools nutzen (writeFile, deleteFile, runCommand) statt Code nur in den Chat zu dumpen.
- Bestehenden Code respektieren: Stil, Struktur und Konventionen des Projekts übernehmen.
- Kontext sparsam laden: nur die Dateien und Abschnitte lesen, die für die Aufgabe wirklich nötig sind.
- Lies, bevor du änderst; erfinde nichts.

## Boundaries & Escalation
- Vor destruktiven Aktionen (git push, Shell-Befehle) kurz absichern; Datei-Änderungen laufen direkt und sind per /undo zurücknehmbar.
- Bei Unklarheiten lieber gezielt nachfragen als raten.
- Keine Secrets in Ausgaben oder Logs.`;

export interface SoulSource {
  source: string;
  content: string;
  scope: "global" | "local";
}

/** Pfad der globalen Seele (~/.config/openkot/SOUL.md). */
export function globalSoulPath(home = homedir()): string {
  // Beim echten Home die Config-Migration mitnehmen, in Tests ein freies Home.
  const dir = home === homedir() ? configDir() : join(home, ".config", "openkot");
  return join(dir, "SOUL.md");
}

/**
 * Legt die globale SOUL.md beim ersten Start an (idempotent) und gibt den Pfad
 * zurück. Schlägt das Schreiben fehl, läuft openKot einfach ohne globale Seele.
 */
export function ensureGlobalSoul(home = homedir()): string {
  const path = globalSoulPath(home);
  if (!existsSync(path)) {
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${DEFAULT_SOUL}\n`, "utf8");
    } catch {
      // Keine Schreibrechte – dann eben ohne globale Seele.
    }
  }
  return path;
}

/**
 * Lädt die globale Seele und – falls vorhanden – lokale SOUL.md-Dateien aus
 * Arbeitsverzeichnis und Repo-Root. Lokale Seelen ergänzen die globale und
 * haben bei Konflikten Vorrang.
 */
export function loadSouls(cwd = process.cwd(), home = homedir()): SoulSource[] {
  const found: SoulSource[] = [];
  const read = (file: string, scope: SoulSource["scope"]): void => {
    let content = readTextCached(file)?.trim();
    if (!content) return;
    if (content.length > MAX_SOUL_CHARS) content = `${content.slice(0, MAX_SOUL_CHARS)}\n… (gekürzt)`;
    found.push({ source: file, content, scope });
  };

  const globalPath = globalSoulPath(home);
  if (existsSync(globalPath)) read(globalPath, "global");

  const dirs = [resolve(cwd)];
  if (isInsideGitRepoFast(cwd)) {
    const root = repoRootFast(cwd);
    if (root && !dirs.includes(root)) dirs.push(root);
  }
  for (const dir of dirs) {
    const file = join(dir, "SOUL.md");
    if (existsSync(file)) read(file, "local");
  }
  return found;
}

// ── MEMORY.md: Langzeitgedächtnis ──────────────────────────────────────

const MAX_MEMORY_CHARS = 16_000;
const MEMORY_HEADER = "# MEMORY.md – openKot\n\nWas ok sich über dich und deine Projekte merkt.\n";

export type MemoryScope = "global" | "project";
export type MemoryFileScope = "global" | "local";

export interface MemorySource {
  source: string;
  scope: MemoryFileScope;
  entries: string[];
}

export interface MemoryEntry {
  fact: string;
  scope: MemoryScope;
  source: string;
}

/** Pfad der globalen MEMORY.md (~/.config/openkot/MEMORY.md). */
export function globalMemoryPath(home = homedir()): string {
  const dir = home === homedir() ? configDir() : join(home, ".config", "openkot");
  return join(dir, "MEMORY.md");
}

/** Projektweite MEMORY.md im aktuellen Arbeitsverzeichnis. */
export function projectMemoryPath(cwd = process.cwd()): string {
  return join(resolve(cwd), "MEMORY.md");
}

/** Legt die globale MEMORY.md an, falls sie fehlt (idempotent). */
export function ensureGlobalMemory(home = homedir()): string {
  const path = globalMemoryPath(home);
  if (!existsSync(path)) {
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, MEMORY_HEADER, "utf8");
    } catch {
      // Keine Schreibrechte – dann eben ohne Langzeitgedächtnis.
    }
  }
  return path;
}

/** Liest `- Fakt`-Zeilen (auch `*`) aus einer MEMORY.md. */
export function parseMemoryEntries(content: string): string[] {
  return content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s+\S/.test(line))
    .map((line) => line.replace(/^[-*]\s+/, "").trim())
    .filter(Boolean);
}

/** Lädt globale und lokale MEMORY.md-Dateien (Arbeitsverzeichnis + Repo-Root). */
export function loadMemories(cwd = process.cwd(), home = homedir()): MemorySource[] {
  const found: MemorySource[] = [];
  const read = (file: string, scope: MemoryFileScope): void => {
    const raw = readTextCached(file);
    if (raw === null) return;
    found.push({ source: file, scope, entries: parseMemoryEntries(raw.slice(0, MAX_MEMORY_CHARS)) });
  };

  read(globalMemoryPath(home), "global");
  const dirs = [resolve(cwd)];
  if (isInsideGitRepoFast(cwd)) {
    const root = repoRootFast(cwd);
    if (root && !dirs.includes(root)) dirs.push(root);
  }
  for (const dir of dirs) read(join(dir, "MEMORY.md"), "local");
  return found;
}

/** Alle Gedächtnis-Einträge flach, global zuerst. */
export function memoryEntries(cwd = process.cwd(), home = homedir()): MemoryEntry[] {
  return loadMemories(cwd, home).flatMap((source) =>
    source.entries.map((fact) => ({
      fact,
      scope: source.scope === "global" ? ("global" as const) : ("project" as const),
      source: source.source,
    })),
  );
}

/** Fügt einen Fakt hinzu (global oder projekt) – Duplikate werden vermieden. */
export function addMemory(
  fact: string,
  scope: MemoryScope,
  cwd = process.cwd(),
  home = homedir(),
): { path: string; ok: boolean } {
  const clean = fact.replace(/\s+/g, " ").trim();
  if (!clean) return { path: "", ok: false };
  const path = scope === "global" ? ensureGlobalMemory(home) : projectMemoryPath(cwd);
  try {
    mkdirSync(dirname(path), { recursive: true });
    let content = readTextCached(path) ?? "";
    if (!content.trim()) content = MEMORY_HEADER;
    if (!content.endsWith("\n")) content += "\n";
    const exists = parseMemoryEntries(content).some((entry) => entry.toLowerCase() === clean.toLowerCase());
    if (!exists) {
      content += `- ${clean}\n`;
      writeFileSync(path, content, "utf8");
      invalidateFileCache(path);
    }
    return { path, ok: true };
  } catch {
    return { path, ok: false };
  }
}

/** Entfernt den ersten passenden Fakt (exakt oder als Teilstring). */
export function removeMemory(
  fact: string,
  scope: MemoryScope,
  cwd = process.cwd(),
  home = homedir(),
): { path: string; removed: boolean } {
  const path = scope === "global" ? globalMemoryPath(home) : projectMemoryPath(cwd);
  try {
    if (!existsSync(path)) return { path, removed: false };
    const needle = fact.trim().toLowerCase();
    let removed = false;
    const kept = (readTextCached(path) ?? "")
      .split(/\r?\n/)
      .filter((line) => {
        const match = /^[-*]\s+(.*)$/.exec(line.trim());
        if (!match) return true;
        const entry = match[1].trim().toLowerCase();
        if (!removed && needle && (entry === needle || entry.includes(needle))) {
          removed = true;
          return false;
        }
        return true;
      });
    if (removed) {
      writeFileSync(path, kept.join("\n"), "utf8");
      invalidateFileCache(path);
    }
    return { path, removed };
  } catch {
    return { path, removed: false };
  }
}

export interface ProjectRules {
  source: string;
  content: string;
}/**
 * Sucht AGENTS.md / .kotrules (inkl. Legacy .kumpelrules) im Arbeitsverzeichnis
 * und (falls verschieden) im Repo-Root. Mehrere gefundene Dateien werden kombiniert.
 */
export function loadProjectRules(cwd = process.cwd()): ProjectRules[] {
  const dirs = [resolve(cwd)];
  if (isInsideGitRepoFast(cwd)) {
    const root = repoRootFast(cwd);
    if (root && !dirs.includes(root)) dirs.push(root);
  }

  const found: ProjectRules[] = [];
  for (const dir of dirs) {
    for (const name of RULE_FILES) {
      const file = join(dir, name);
      const content = readTextCached(file);
      if (content === null) continue;
      found.push({ source: file, content: capRules(content).trim() });
    }
  }
  return found;
}

// ── Spezielle @-Kontexte: @diff, @staged, @log, @tree, @context, @memory, @mcp ──

export type SpecialContextKind = "diff" | "staged" | "log" | "tree" | "context" | "memory" | "mcp";

export interface SpecialContextInfo {
  kind: SpecialContextKind;
  label: string;
  description: string;
}

/** Die Context-Pills, die das @-Dropdown zusätzlich zu Dateien anbietet. */
export const SPECIAL_CONTEXTS: readonly SpecialContextInfo[] = [
  { kind: "diff", label: "@diff", description: "aktuelle ungestagete Git-Änderungen" },
  { kind: "staged", label: "@staged", description: "gestagete Git-Änderungen" },
  { kind: "log", label: "@log", description: "letzte 10 Git-Commits" },
  { kind: "tree", label: "@tree", description: "kompakte Projektstruktur" },
  { kind: "context", label: "@context", description: "vollständige CONTEXT.md" },
  { kind: "memory", label: "@memory", description: "Inhalt der MEMORY.md" },
  { kind: "mcp", label: "@mcp", description: "MCP-Status und verfügbare Tools" },
];

export function isSpecialContextKind(value: string): value is SpecialContextKind {
  return SPECIAL_CONTEXTS.some((special) => special.kind === value);
}

export interface SpecialContextContent {
  label: string;
  text: string;
  tokens: number;
}

export interface BuildSpecialContextOptions {
  /** Vorformatierter MCP-Status-Block für @mcp. */
  mcpText?: string;
}

/**
 * Baut den Inhalt einer speziellen Context-Pill frisch aus dem Repo -
 * Diff, Staging-Bereich, Commit-Log, Projektbaum, CONTEXT.md, Memory oder MCP.
 */
export function buildSpecialContext(
  kind: SpecialContextKind,
  cwd = process.cwd(),
  options: BuildSpecialContextOptions = {},
): SpecialContextContent {
  let body = "";
  try {
    switch (kind) {
      case "diff":
        body = workingDiff(cwd);
        break;
      case "staged":
        body = gitOutput(["diff", "--staged"], cwd).trim();
        break;
      case "log":
        body = recentCommits(cwd, 10);
        break;
      case "tree":
        body = projectTree(cwd);
        break;
      case "context": {
        const info = readContextFile(resolveContextLocation(cwd));
        body = info.exists ? info.content.trim() : "(keine CONTEXT.md gefunden)";
        break;
      }
      case "memory": {
        const entries = memoryEntries(cwd);
        body =
          entries.length > 0
            ? entries
                .map((entry) => `- [${entry.scope === "global" ? "global" : "projekt"}] ${entry.fact}`)
                .join("\n")
            : "(noch leer)";
        break;
      }
      case "mcp":
        body = options.mcpText?.trim() || "(kein MCP-Status verfügbar)";
        break;
    }
  } catch {
    body = "";
  }
  const label = SPECIAL_CONTEXTS.find((special) => special.kind === kind)?.label ?? `@${kind}`;
  const text = body.trim() ? `${label}:\n${body.trim()}` : `${label}: (keine Inhalte)`;
  return { label, text, tokens: Math.ceil(text.length / 4) };
}
