import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { invalidateFileCache, readTextCached } from "../lib/fileCache.js";
import { isInsideGitRepoFast, repoRootFast } from "../lib/git.js";
import { configDir, projectStoreDir } from "./config.js";

/**
 * CONTEXT.md – der persistente Handoff zwischen Chats und Tabs.
 * Layer 4 der Meta-Muse-Architektur: SOUL.md → AGENTS.md → MEMORY.md → CONTEXT.md.
 */

export const CONTEXT_FILENAME = "CONTEXT.md";
const MAX_CONTEXT_CHARS = 24_000;
/** Pro Sektion nicht endlos wachsen – die letzten Einträge zählen. */
const MAX_SECTION_ENTRIES = 60;

export type ContextSectionId = "focus" | "done" | "decisions" | "next" | "files";

export interface ContextSectionDef {
  id: ContextSectionId;
  title: string;
}

export const CONTEXT_SECTIONS: readonly ContextSectionDef[] = [
  { id: "focus", title: "Aktueller Fokus & Ziel" },
  { id: "done", title: "Erledigte Schritte & Änderungen" },
  { id: "decisions", title: "Wichtige Architektur- & Design-Entscheidungen" },
  { id: "next", title: "Offene Punkte / Nächste Schritte" },
  { id: "files", title: "Relevante Dateien" },
];

const DEFAULT_PREAMBLE = `# Projekt-Kontext & Handoff (\`CONTEXT.md\`)
> Automatisch gepflegt von openKot (\`ok\`). Wird in jedem neuen Chat geladen.`;

/** Saubere Initial-Vorlage mit allen fünf Sektionen. */
export function contextTemplate(): string {
  return `${DEFAULT_PREAMBLE}

${CONTEXT_SECTIONS.map((section) => `## ${section.title}\n- ...`).join("\n\n")}
`;
}

export function sectionTitle(id: ContextSectionId): string {
  return CONTEXT_SECTIONS.find((section) => section.id === id)?.title ?? id;
}

/** Überschrift → Sektions-ID (tolerant gegen Klein-/Großschreibung und Teilmatches). */
export function sectionIdFromTitle(title: string): ContextSectionId | null {
  const normalized = title.trim().toLowerCase();
  return (
    CONTEXT_SECTIONS.find(
      (section) =>
        section.title.toLowerCase() === normalized || normalized.startsWith(section.title.toLowerCase().split(" ")[0]),
    )?.id ?? null
  );
}

// ── Pfad-Auflösung ────────────────────────────────────────────────────

export interface ContextLocation {
  path: string;
  scope: "project" | "global";
  /** Projekt-Root bzw. Home – Basis für Anzeige und Erkennung. */
  root: string;
}

/**
 * CONTEXT.md hierarchisch auflösen: Projekt-Profil (.openkot) vor klassischem
 * Repo-Root, dann der projektisolierte Store in ~/.openkot/projects/<slug>/.
 * Im Home greift der globale Fallback ~/.openkot/CONTEXT.md.
 */
export function resolveContextLocation(cwd = process.cwd(), home = homedir()): ContextLocation {
  const current = resolve(cwd);
  const homeDir = resolve(home);
  if (current.toLowerCase() === homeDir.toLowerCase()) {
    return { path: join(configDir(home), CONTEXT_FILENAME), scope: "global", root: current };
  }

  const repoRoot = isInsideGitRepoFast(current) ? (repoRootFast(current) ?? current) : null;
  const projectRoot = repoRoot ?? current;
  const dotContext = join(projectRoot, ".openkot", CONTEXT_FILENAME);
  const repoContext = join(projectRoot, CONTEXT_FILENAME);

  // 1) bewusstes Projekt-Profil, 2) klassische CONTEXT.md, 3) Projekt-Store.
  if (existsSync(dotContext)) return { path: dotContext, scope: "project", root: projectRoot };
  if (existsSync(repoContext)) return { path: repoContext, scope: "project", root: projectRoot };
  const storeContext = join(projectStoreDir(projectRoot, home), CONTEXT_FILENAME);
  if (existsSync(storeContext)) return { path: storeContext, scope: "project", root: projectRoot };

  if (!repoRoot) return { path: join(current, CONTEXT_FILENAME), scope: "project", root: current };
  // 4) Default: .openkot bevorzugen, sobald das Projekt ein Profil hat – sonst Repo-Root.
  if (existsSync(join(projectRoot, ".openkot"))) {
    return { path: dotContext, scope: "project", root: projectRoot };
  }
  return { path: repoContext, scope: "project", root: projectRoot };
}

/** Kurzer Anzeigepfad: ./CONTEXT.md im Projekt, ~/… für globale/isolierte Orte. */
export function displayContextPath(location: ContextLocation, cwd = process.cwd()): string {
  if (location.scope === "global") return "~/.openkot/CONTEXT.md";
  const rel = relative(resolve(cwd), location.path).replace(/\\/g, "/");
  if (rel && !rel.startsWith("..") && !isAbsolute(rel)) return `./${rel}`;
  const home = homedir();
  if (location.path.toLowerCase().startsWith(home.toLowerCase())) {
    return `~${location.path.slice(home.length).replace(/\\/g, "/")}`;
  }
  return location.path;
}

// ── Lesen / Schreiben ─────────────────────────────────────────────────

export interface ContextFileInfo {
  location: ContextLocation;
  content: string;
  exists: boolean;
  hasContent: boolean;
  updatedAt: number | null;
}

/** Echte Einträge zählen – die leere Vorlage (`- ...`) ist noch kein Inhalt. */
export function contextHasContent(content: string): boolean {
  for (const line of content.split(/\r?\n/)) {
    const match = /^[-*]\s+(.*)$/.exec(line.trim());
    if (!match) continue;
    const text = match[1].trim();
    if (!text || text === "..." || text === "…") continue;
    return true;
  }
  return false;
}

/** Alle echten Bullet-Einträge (ohne Platzhalter) – für Zähler und Dedupe. */
export function sectionEntries(body: string): string[] {
  return body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s+\S/.test(line))
    .map((line) => line.replace(/^[-*]\s+/, "").trim())
    .filter((text) => text && text !== "..." && text !== "…");
}

export function contextEntryCount(content: string): number {
  return splitDocument(content).sections.reduce((sum, section) => sum + sectionEntries(section.body).length, 0);
}

export function readContextFile(location: ContextLocation): ContextFileInfo {
  let content = "";
  let exists = false;
  let updatedAt: number | null = null;
  const raw = readTextCached(location.path);
  if (raw !== null) {
    exists = true;
    content = raw.slice(0, MAX_CONTEXT_CHARS);
    try {
      updatedAt = statSync(location.path).mtimeMs;
    } catch {
      updatedAt = null;
    }
  }
  return { location, content, exists, hasContent: contextHasContent(content), updatedAt };
}

export function writeContextFile(location: ContextLocation, content: string): void {
  mkdirSync(dirname(location.path), { recursive: true });
  const capped =
    content.length > MAX_CONTEXT_CHARS ? `${content.slice(0, MAX_CONTEXT_CHARS)}\n… (gekürzt)` : content;
  writeFileSync(location.path, capped.endsWith("\n") ? capped : `${capped}\n`, "utf8");
  // Eigener Schreibvorgang: Cache sofort verwerfen, nächster Read sieht die Datei.
  invalidateFileCache(location.path);
}

/** Legt die Vorlage an, falls die Datei fehlt (idempotent). */
export function ensureContextFile(location: ContextLocation): { path: string; created: boolean } {
  if (existsSync(location.path)) return { path: location.path, created: false };
  try {
    writeContextFile(location, contextTemplate());
    return { path: location.path, created: true };
  } catch {
    return { path: location.path, created: false };
  }
}

/** Setzt die Datei auf die leere Vorlage zurück. */
export function resetContextFile(location: ContextLocation): void {
  writeContextFile(location, contextTemplate());
}

// ── Sektionen parsen & mergen ─────────────────────────────────────────

interface DocumentSection {
  title: string;
  body: string;
}

interface ParsedDocument {
  preamble: string;
  sections: DocumentSection[];
}

/** Zerlegt das Markdown in Präambel + `##`-Sektionen (unbekannte bleiben erhalten). */
function splitDocument(content: string): ParsedDocument {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const preamble: string[] = [];
  const sections: Array<{ title: string; lines: string[] }> = [];
  let current: { title: string; lines: string[] } | null = null;
  for (const line of lines) {
    const match = /^##\s+(.+?)\s*$/.exec(line);
    if (match) {
      if (current) sections.push(current);
      current = { title: match[1], lines: [] };
      continue;
    }
    if (current) current.lines.push(line);
    else preamble.push(line);
  }
  if (current) sections.push(current);
  return {
    preamble: preamble.join("\n").trim(),
    sections: sections.map((section) => ({ title: section.title, body: section.lines.join("\n").trim() })),
  };
}

/** Stellt sicher, dass alle fünf Standardsektionen vorhanden sind, ohne Fremdes zu verlieren. */
function normalizeDocument(content: string): ParsedDocument {
  const parsed = splitDocument(content);
  const known = new Map<ContextSectionId, DocumentSection>();
  const unknown: DocumentSection[] = [];
  for (const section of parsed.sections) {
    const id = sectionIdFromTitle(section.title);
    if (id) {
      if (!known.has(id)) known.set(id, section);
    } else {
      unknown.push(section);
    }
  }
  return {
    preamble: parsed.preamble || DEFAULT_PREAMBLE,
    sections: [
      ...CONTEXT_SECTIONS.map((def) => ({ title: def.title, body: known.get(def.id)?.body ?? "" })),
      ...unknown,
    ],
  };
}

function renderDocument(doc: ParsedDocument): string {
  const parts = [
    doc.preamble.trimEnd(),
    ...doc.sections.map((section) => `## ${section.title}\n${section.body.trim() || "- ..."}`),
  ];
  return `${parts.join("\n\n")}\n`;
}

function normalizeEntry(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function uniqueEntries(entries: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of entries) {
    const key = normalizeEntry(entry);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(entry.trim());
  }
  return out;
}

export interface ContextSectionUpdate {
  section: ContextSectionId;
  text: string;
  /** append (Standard) ergänzt, replace ersetzt nur diese Sektion. */
  mode?: "append" | "replace";
}

/** Ergänzt/ersetzt eine Sektion – bestehende Einträge und fremde Sektionen bleiben heil. */
export function mergeContextUpdate(
  content: string,
  update: ContextSectionUpdate,
): { content: string; added: string[] } {
  const doc = normalizeDocument(content);
  const title = sectionTitle(update.section);
  const target = doc.sections.find((section) => section.title === title);
  if (!target) return { content: renderDocument(doc), added: [] };

  const incoming = uniqueEntries(
    update.text
      .split(/\r?\n/)
      .map((line) => line.trim().replace(/^[-*]\s+/, ""))
      .filter(Boolean),
  );
  const existing = sectionEntries(target.body);
  const existingKeys = new Set(existing.map(normalizeEntry));
  const added = incoming.filter((entry) => !existingKeys.has(normalizeEntry(entry)));
  const merged = update.mode === "replace" ? incoming : [...existing, ...added];
  target.body = merged.slice(-MAX_SECTION_ENTRIES).map((entry) => `- ${entry}`).join("\n") || "- ...";
  return { content: renderDocument(doc), added };
}

/**
 * Kompletter Inhalt von außen: Struktur wird normalisiert, aber leere Sektionen
 * überschreiben keine bestehenden Einträge – wichtige Entscheidungen gehen nie
 * versehentlich verloren.
 */
export function mergeFullContextContent(
  existing: string,
  next: string,
): { content: string; keptSections: string[] } {
  const before = normalizeDocument(existing);
  const after = normalizeDocument(next);
  const keptSections: string[] = [];
  for (const section of after.sections) {
    const id = sectionIdFromTitle(section.title);
    if (!id) continue;
    const old = before.sections.find((entry) => entry.title === section.title);
    if (sectionEntries(section.body).length === 0 && old && sectionEntries(old.body).length > 0) {
      section.body = old.body;
      keptSections.push(section.title);
    }
  }
  return { content: renderDocument(after), keptSections };
}

export interface ContextWriteResult {
  ok: boolean;
  path: string;
  added: string[];
  keptSections: string[];
}

/** Wendet ein Update an und schreibt die Datei (legt sie bei Bedarf an). */
export function updateContextFile(
  location: ContextLocation,
  update: ContextSectionUpdate & { content?: string },
): ContextWriteResult {
  try {
    const existing = readContextFile(location).content || contextTemplate();
    if (update.content !== undefined && update.content.trim()) {
      const merged = mergeFullContextContent(existing, update.content);
      writeContextFile(location, merged.content);
      return { ok: true, path: location.path, added: [], keptSections: merged.keptSections };
    }
    const merged = mergeContextUpdate(existing, update);
    writeContextFile(location, merged.content);
    return { ok: true, path: location.path, added: merged.added, keptSections: [] };
  } catch {
    return { ok: false, path: location.path, added: [], keptSections: [] };
  }
}

/** Lädt CONTEXT.md für den System-Prompt – nur wenn wirklich Inhalt drin ist. */
export function loadContextForPrompt(cwd = process.cwd(), home = homedir()): ContextFileInfo | null {
  const info = readContextFile(resolveContextLocation(cwd, home));
  return info.hasContent ? info : null;
}

/**
 * Token-Diät für den System-Prompt: Statt der kompletten Datei kommen nur die
 * wichtigsten ~1.200 Zeichen mit – Fokus und nächste Schritte zuerst, von den
 * erledigten Schritten die neuesten. /context zeigt weiterhin alles.
 */
export function contextPromptExcerpt(content: string, maxChars = 1_200): string {
  const trimmed = content.trim();
  if (trimmed.length <= maxChars) return trimmed;

  const doc = splitDocument(trimmed);
  const priority: ContextSectionId[] = ["focus", "next", "decisions", "files", "done"];
  const chunks: string[] = [];
  let used = 0;
  for (const id of priority) {
    const section = doc.sections.find((entry) => sectionIdFromTitle(entry.title) === id);
    if (!section) continue;
    const entries = sectionEntries(section.body);
    if (entries.length === 0) continue;
    // "done" wächst nach unten: die letzten Einträge sind die neuesten.
    const ordered = id === "done" ? [...entries].reverse() : entries;
    const lines: string[] = [];
    for (const entry of ordered) {
      const line = `- ${entry}`;
      if (used + line.length + 1 > maxChars) break;
      lines.push(line);
      used += line.length + 1;
    }
    if (lines.length === 0) continue;
    chunks.push(`## ${section.title}\n${(id === "done" ? lines.reverse() : lines).join("\n")}`);
  }

  const excerpt = chunks.join("\n\n") || trimmed.slice(-maxChars);
  return `${excerpt}\n… (gekürzt auf ~${maxChars} Zeichen – /context zeigt alles)`;
}

/** "vor 5 Min." für UI-Zeilen. */
export function relativeTime(timestamp: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (seconds < 60) return "gerade eben";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `vor ${minutes} Min.`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `vor ${hours} Std.`;
  return `vor ${Math.round(hours / 24)} Tagen`;
}
