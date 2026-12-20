import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { invalidateFileCache, readTextCached } from "../lib/fileCache.js";
import { configDir, projectStoreDir, type MemoryScopeMode } from "./config.js";
import { readContextFile, resolveContextLocation } from "./contextFile.js";
import {
  gitOutput,
  isInsideGitRepoFast,
  projectTree,
  recentCommits,
  repoRootFast,
  workingDiff,
} from "../lib/git.js";

const RULE_FILES = ["OK.md", "AGENTS.md", "CLAUDE.md", ".kotrules", ".kumpelrules"];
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

/** Globaler Basis-Ordner (~/.openkot/) – beim echten Home inkl. Migration. */
export function globalBasePath(home = homedir()): string {
  return home === homedir() ? configDir() : join(home, ".openkot");
}

/** Marker in einer lokalen SOUL.md: ersetzt die globale statt sie zu ergänzen. */
export const SOUL_OVERRIDE_MARKER = "<!-- soul-mode: override -->";

/** Pfad der globalen Seele (~/.openkot/SOUL.md). */
export function globalSoulPath(home = homedir()): string {
  return join(globalBasePath(home), "SOUL.md");
}

/**
 * Stellt den globalen Basis-Ordner sicher: ~/.openkot/ mit SOUL.md, MEMORY.md,
 * config.json und projects/. Idempotent, überschreibt nie Bestehendes.
 */
export function ensureGlobalBase(home = homedir()): string {
  const base = globalBasePath(home);
  try {
    mkdirSync(join(base, "projects"), { recursive: true });
  } catch {
    // Keine Rechte: der Rest läuft trotzdem mit Defaults.
  }
  ensureGlobalSoul(home);
  ensureGlobalMemory(home);
  try {
    const configFile = join(base, "config.json");
    if (!existsSync(configFile)) writeFileSync(configFile, "{}\n", "utf8");
  } catch {
    // Config wird bei der ersten Änderung ohnehin geschrieben.
  }
  return base;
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

/** Projekt-Ordner, in denen Profile liegen können: cwd zuerst, dann Repo-Root. */
function projectDirs(cwd = process.cwd()): string[] {
  const dirs = [resolve(cwd)];
  if (isInsideGitRepoFast(cwd)) {
    const root = repoRootFast(cwd);
    if (root && !dirs.includes(root)) dirs.push(root);
  }
  return dirs;
}

/**
 * Lädt die Seele hierarchisch (unten nach oben):
 * 1. ~/.openkot/SOUL.md (global)
 * 2. <projekt>/.openkot/SOUL.md bzw. <projekt>/SOUL.md (Projekt-Persona)
 * Eine lokale Seele mit dem Override-Marker ersetzt die globale.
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

  for (const dir of projectDirs(cwd)) {
    const projectSoul = join(dir, ".openkot", "SOUL.md");
    if (existsSync(projectSoul)) read(projectSoul, "local");
    const legacySoul = join(dir, "SOUL.md");
    if (existsSync(legacySoul)) read(legacySoul, "local");
  }

  // Override: das Projekt-Profil ersetzt die globale Seele bewusst.
  const overrides = found.some(
    (soul) => soul.scope === "local" && soul.content.includes(SOUL_OVERRIDE_MARKER),
  );
  return overrides ? found.filter((soul) => soul.scope !== "global") : found;
}

// ── Projekt-Profil (/init): .openkot/ im Repo ────────────────────────

/** Vorlage für <projekt>/.openkot/SOUL.md – ergänzt oder ersetzt die globale Seele. */
export function projectSoulTemplate(cwd = process.cwd(), override = false): string {
  const root = resolve(cwd);
  const header = override
    ? `# SOUL.md – Projekt-Override\n${SOUL_OVERRIDE_MARKER}\n> Ersetzt die globale Seele (~/.openkot/SOUL.md) in diesem Projekt vollständig.\n`
    : "# SOUL.md – Projekt\n> Ergänzt die globale Seele (~/.openkot/SOUL.md) in diesem Projekt.\n";
  return `${header}
## Projekt-Kontext
- Projekt: ${basename(root)}
- Pfad: ${root}

## Regeln & Persona
- ...
`;
}

/**
 * Legt ein .openkot/-Profil im Projekt an: SOUL.md (ergänzend oder als
 * Override zur globalen Seele) und MEMORY.md. Bestehende Dateien bleiben heil.
 */
export function createProjectProfile(
  cwd = process.cwd(),
  options: { override?: boolean } = {},
): { ok: boolean; files: string[] } {
  const root = resolve(cwd);
  const dir = join(root, ".openkot");
  const files: string[] = [];
  try {
    mkdirSync(dir, { recursive: true });
    const soul = join(dir, "SOUL.md");
    if (!existsSync(soul)) {
      writeFileSync(soul, projectSoulTemplate(root, options.override), "utf8");
      files.push(soul);
    }
    const memory = join(dir, "MEMORY.md");
    if (!existsSync(memory)) {
      writeFileSync(
        memory,
        `# MEMORY.md – ${basename(root)}\n\nProjektbezogene Fakten, Entscheidungen und Vorlieben.\n`,
        "utf8",
      );
      files.push(memory);
    }
    return { ok: true, files };
  } catch {
    return { ok: false, files };
  }
}

/** Legt eine knappe AGENTS.md an, falls das Projekt noch keine hat. */
export function createProjectAgentsFile(cwd = process.cwd()): { ok: boolean; path: string; created: boolean } {
  const path = join(resolve(cwd), "AGENTS.md");
  if (existsSync(path)) return { ok: true, path, created: false };
  try {
    writeFileSync(
      path,
      `# AGENTS.md

> Projektregeln für openKot – knapp halten, Details liest der Agent bei Bedarf.

## Build & Test
- ...

## Konventionen
- ...

## Wichtige Pfade
- ...
`,
      "utf8",
    );
    return { ok: true, path, created: true };
  } catch {
    return { ok: false, path, created: false };
  }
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

/** Pfad der globalen MEMORY.md (~/.openkot/MEMORY.md). */
export function globalMemoryPath(home = homedir()): string {
  return join(globalBasePath(home), "MEMORY.md");
}

/**
 * Alle möglichen Projekt-Memory-Dateien, in Lese-Reihenfolge:
 * .openkot/MEMORY.md, klassische Repo-MEMORY.md (cwd + Repo-Root) und der
 * projektisolierte Store ~/.openkot/projects/<slug>/MEMORY.md.
 */
export function projectMemoryCandidates(cwd = process.cwd(), home = homedir()): string[] {
  const dirs = projectDirs(cwd);
  const paths: string[] = [];
  for (const dir of dirs) paths.push(join(dir, ".openkot", "MEMORY.md"));
  for (const dir of dirs) paths.push(join(dir, "MEMORY.md"));
  paths.push(join(projectStoreDir(cwd, home), "MEMORY.md"));
  return [...new Set(paths)];
}

/**
 * Schreib-Ziel für Projekt-Memories: erst eine existierende Datei (Profil,
 * Repo-Legacy), sonst der projektisolierte Store – das Repo bleibt sauber.
 */
export function projectMemoryPath(cwd = process.cwd(), home = homedir()): string {
  const candidates = projectMemoryCandidates(cwd, home);
  return candidates.find((path) => existsSync(path)) ?? candidates[candidates.length - 1];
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

/**
 * Lädt MEMORY.md-Dateien nach Modus:
 * - hybrid: globale MEMORY.md + alle Projekt-Memories
 * - project-only: nur Projekt-Memories (globale wird ignoriert)
 * - global-only: nur die globale MEMORY.md
 */
export function loadMemories(
  cwd = process.cwd(),
  home = homedir(),
  mode: MemoryScopeMode = "hybrid",
): MemorySource[] {
  const found: MemorySource[] = [];
  const seen = new Set<string>();
  const read = (file: string, scope: MemoryFileScope): void => {
    if (seen.has(file)) return;
    const raw = readTextCached(file);
    if (raw === null) return;
    seen.add(file);
    found.push({ source: file, scope, entries: parseMemoryEntries(raw.slice(0, MAX_MEMORY_CHARS)) });
  };

  if (mode !== "project-only") read(globalMemoryPath(home), "global");
  if (mode !== "global-only") {
    for (const path of projectMemoryCandidates(cwd, home)) read(path, "local");
  }
  return found;
}

/** Alle Gedächtnis-Einträge flach, global zuerst. */
export function memoryEntries(
  cwd = process.cwd(),
  home = homedir(),
  mode: MemoryScopeMode = "hybrid",
): MemoryEntry[] {
  return loadMemories(cwd, home, mode).flatMap((source) =>
    source.entries.map((fact) => ({
      fact,
      scope: source.scope === "global" ? ("global" as const) : ("project" as const),
      source: source.source,
    })),
  );
}

/**
 * Effektiver Speicherort für einen neuen Fakt: project-only erzwingt Projekt,
 * global-only erzwingt global, hybrid nimmt die gewünschte Ebene.
 */
export function effectiveMemoryScope(
  scope: MemoryScope,
  mode: MemoryScopeMode = "hybrid",
): MemoryScope {
  if (mode === "project-only") return "project";
  if (mode === "global-only") return "global";
  return scope;
}

/** Fügt einen Fakt hinzu (global oder projekt) – Duplikate werden vermieden. */
export function addMemory(
  fact: string,
  scope: MemoryScope,
  cwd = process.cwd(),
  home = homedir(),
  mode: MemoryScopeMode = "hybrid",
): { path: string; ok: boolean } {
  const clean = fact.replace(/\s+/g, " ").trim();
  if (!clean) return { path: "", ok: false };
  const target = effectiveMemoryScope(scope, mode);
  const path = target === "global" ? ensureGlobalMemory(home) : projectMemoryPath(cwd, home);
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

/**
 * Entfernt den ersten passenden Fakt (exakt oder als Teilstring) – bei
 * Projekt-Memories aus allen möglichen Projektdateien, damit es egal ist,
 * wo der Eintrag ursprünglich gelandet ist.
 */
export function removeMemory(
  fact: string,
  scope: MemoryScope,
  cwd = process.cwd(),
  home = homedir(),
  mode: MemoryScopeMode = "hybrid",
): { path: string; removed: boolean } {
  const target = effectiveMemoryScope(scope, mode);
  const paths =
    target === "global" ? [globalMemoryPath(home)] : projectMemoryCandidates(cwd, home);
  const needle = fact.trim().toLowerCase();
  let primary = paths[0] ?? "";
  for (const path of paths) {
    try {
      if (!existsSync(path)) continue;
      primary = path;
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
        return { path, removed: true };
      }
    } catch {
      // Nächste Kandidaten-Datei versuchen.
    }
  }
  return { path: primary, removed: false };
}

export interface ProjectRules {
  source: string;
  content: string;
}/**
 * Sucht OK.md / AGENTS.md / CLAUDE.md / .kotrules (inkl. Legacy .kumpelrules) im
 * Arbeitsverzeichnis und (falls verschieden) im Repo-Root. Gefundene Dateien
 * werden kombiniert und für lokale Modelle kompakt gekappt.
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
  /** Home-Verzeichnis für @memory (Tests nutzen ein Temp-Home). */
  home?: string;
  /** Gedächtnis-Modus für @memory (hybrid/project-only/global-only). */
  memoryMode?: MemoryScopeMode;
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
        const entries = memoryEntries(cwd, options.home, options.memoryMode);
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
