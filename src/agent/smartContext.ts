import { readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { gitOutput, isInsideGitRepo, listRepoFiles, listRepoFilesAsync } from "../lib/git.js";
import { buildSpecialContext, loadProjectRules, type BuildSpecialContextOptions, type SpecialContextKind } from "./context.js";

/** Grobe Schätzung für Token-Vorschauen (4 Zeichen ~ 1 Token). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

// ── Datei-Index (async gecacht) ─────────────────────────────────────────

interface FileCache {
  files: string[];
  at: number;
  cwd: string;
  refreshing: boolean;
}

const FILE_CACHE_TTL_MS = 10_000;
const IGNORED_PATH_PARTS = ["/node_modules/", "/.git/", "/dist/", "/.next/", "/build/"];
const IGNORED_DIR_NAMES = new Set(["node_modules", ".git", "dist", "build", ".next", "out", "coverage"]);
let fileCache: FileCache | null = null;

function isIgnoredRepoPath(path: string): boolean {
  const normalized = `/${path.replace(/\\/g, "/").replace(/^\/+/, "")}/`;
  return IGNORED_PATH_PARTS.some((part) => normalized.includes(part));
}

function filterRepoFiles(files: readonly string[]): string[] {
  return files.filter((file) => file.length > 0 && !isIgnoredRepoPath(file));
}

/** Nativer Verzeichnis-Scan ohne Subprozess (Fallback außerhalb von Git). */
function walkRepoFiles(dir: string, base = dir, depth = 0): string[] {
  if (depth > 8) return [];
  const out: string[] = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (IGNORED_DIR_NAMES.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkRepoFiles(full, base, depth + 1));
    else if (entry.isFile()) out.push(relative(base, full).replace(/\\/g, "/"));
  }
  return out;
}

function loadRepoFiles(cwd: string): string[] {
  // Außerhalb eines Repos: reiner fs-Scan, kein git-Subprozess.
  return filterRepoFiles(isInsideGitRepo(cwd) ? listRepoFiles(cwd) : walkRepoFiles(cwd));
}

function scheduleRepoFilesRefresh(cwd: string): void {
  if (fileCache?.refreshing && fileCache.cwd === cwd) return;
  const current = fileCache && fileCache.cwd === cwd ? fileCache : { files: [], at: 0, cwd, refreshing: false };
  fileCache = { ...current, refreshing: true, cwd };
  const load = isInsideGitRepo(cwd) ? listRepoFilesAsync(cwd) : Promise.resolve(walkRepoFiles(cwd));
  void load
    .then((files) => {
      fileCache = { files: filterRepoFiles(files), at: Date.now(), cwd, refreshing: false };
    })
    .catch(() => {
      if (fileCache?.cwd === cwd) fileCache = { ...current, refreshing: false };
    });
}

/** git ls-files, kurz gecacht - beim Tippen von @ darf nichts hängen. */
export function repoFiles(cwd: string): string[] {
  const now = Date.now();
  if (fileCache && fileCache.cwd === cwd) {
    if (now - fileCache.at >= FILE_CACHE_TTL_MS) scheduleRepoFilesRefresh(cwd);
    return fileCache.files;
  }
  const files = loadRepoFiles(cwd);
  fileCache = { files, at: now, cwd, refreshing: false };
  // Direkt async nachziehen, damit der Index frisch bleibt ohne den Input zu blockieren.
  scheduleRepoFilesRefresh(cwd);
  return files;
}

/** Fuzzy-Score: positives Match liefert Score (kleiner = besser), sonst null. */
export function fuzzyMatchScore(query: string, candidate: string): number | null {
  const needle = query.toLowerCase();
  const hay = candidate.toLowerCase();
  if (!needle) return 0;
  return scoreFuzzy(needle, hay);
}

/** Kern der Fuzzy-Bewertung – Eingaben sind bereits kleingeschrieben. */
function scoreFuzzy(needle: string, hay: string): number | null {
  let score = 0;
  let hayIndex = 0;
  let lastMatch = -2;
  let firstMatch = -1;

  for (const char of needle) {
    const found = hay.indexOf(char, hayIndex);
    if (found === -1) return null;
    if (firstMatch === -1) firstMatch = found;
    // Lücken bestrafen, direkte Folgen leicht belohnen.
    score += found === lastMatch + 1 ? 0 : (found - hayIndex) * 2;
    // Wortanfänge / Pfadtrenner belohnen.
    const prev = found === 0 ? "/" : hay[found - 1];
    if (prev === "/" || prev === "-" || prev === "_" || prev === "." || prev === " ") score -= 2;
    lastMatch = found;
    hayIndex = found + 1;
  }

  // Kürzere und früher matchende Pfade bevorzugen.
  score += firstMatch * 0.2;
  score += hay.length * 0.01;
  // Bonus, wenn der Query als zusammenhängender Teilstring vorkommt.
  const compact = hay.indexOf(needle);
  if (compact !== -1) score -= 8 + Math.max(0, 6 - compact * 0.1);
  // Bonus für Basename-Treffer.
  const base = hay.split("/").pop() ?? hay;
  if (base.startsWith(needle)) score -= 10;
  else if (base.includes(needle)) score -= 4;
  return score;
}

/** Fuzzy-Dateisuche über den gecachten Index (schnell, ohne IO). */
export function fuzzyMatchFiles(files: readonly string[], query: string, limit = 8): string[] {
  const normalized = query.replace(/\\/g, "/").replace(/^\.\//, "").trim();
  if (!normalized) return files.slice(0, limit);
  if (normalized.endsWith("/")) {
    const prefix = normalized.toLowerCase();
    return files.filter((file) => file.replace(/\\/g, "/").toLowerCase().startsWith(prefix)).slice(0, limit);
  }
  // Erst exakte/prefix Kandidaten für gute UX, dann fuzzy.
  const exact = matchMention(files, normalized, limit);
  if (exact.length >= limit) return exact.slice(0, limit);

  // Nadel einmal kleinschreiben statt pro Datei – hält große Indizes schnell.
  const needle = normalized.toLowerCase();
  const scored: Array<{ file: string; score: number }> = [];
  for (const file of files) {
    const score = scoreFuzzy(needle, file.replace(/\\/g, "/").toLowerCase());
    if (score !== null) scored.push({ file, score });
  }
  scored.sort((a, b) => a.score - b.score || a.file.length - b.file.length || a.file.localeCompare(b.file));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of exact) {
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= limit) return out;
  }
  for (const item of scored) {
    if (seen.has(item.file)) continue;
    seen.add(item.file);
    out.push(item.file);
    if (out.length >= limit) break;
  }
  return out;
}

/** Findet Kandidaten für ein @-Token: exakter Suffix zuerst, sonst Teilstring. */
export function matchMention(files: readonly string[], token: string, limit = 6): string[] {
  const normalized = token.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!normalized) return [];
  const needle = normalized.toLowerCase();
  if (normalized.endsWith("/")) {
    return files.filter((file) => file.replace(/\\/g, "/").toLowerCase().startsWith(needle)).slice(0, limit);
  }
  const exact = files.filter((file) => {
    const f = file.replace(/\\/g, "/").toLowerCase();
    return f === needle || f.endsWith(`/${needle}`);
  });
  if (exact.length > 0) return exact.slice(0, limit);
  return files.filter((file) => file.toLowerCase().includes(needle)).slice(0, limit);
}

/** Das @-Wort direkt vor dem Cursor (oder null, wenn gerade keins getippt wird). */
export function currentMention(value: string, cursor: number): { token: string; start: number; end: number } | null {
  const before = value.slice(0, cursor);
  const match = /(^|[\s(])@([^\s@]*)$/.exec(before);
  if (!match) return null;
  const token = match[2] ?? "";
  const start = cursor - token.length - 1;
  return { token, start, end: cursor };
}

export interface SmartAttachment {
  path: string;
  tokens: number;
}

export interface ExpandedPrompt {
  prompt: string;
  attachments: SmartAttachment[];
}

// Kontext-Diät: lieber weniger auf einmal laden und bei Bedarf gezielt nachlesen
// (der Agent hat readFile mit offset/limit) als das halbe Projekt in das
// Kontextfenster zu kippen.
const MAX_FILE_CHARS = 12_000;
const MAX_TOTAL_CHARS = 32_000;

function readTextFile(path: string): string | null {
  try {
    if (statSync(path).size > 2_000_000) return null;
    const content = readFileSync(path, "utf8");
    if (content.slice(0, 4096).includes("\0")) return null; // binär
    return content;
  } catch {
    return null;
  }
}

function formatWithLineNumbers(content: string, maxChars: number): { text: string; truncated: boolean } {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let used = 0;
  let truncated = false;
  for (let index = 0; index < lines.length; index++) {
    const line = `${String(index + 1).padStart(4, " ")} | ${lines[index]}`;
    const extra = line.length + (out.length > 0 ? 1 : 0);
    if (used + extra > maxChars) {
      truncated = true;
      break;
    }
    out.push(line);
    used += extra;
  }
  if (!truncated && content.length > maxChars) truncated = true;
  const text = out.join("\n");
  if (truncated) {
    const hint = "[gekürzt, restliche Zeilen per readFile lesbar]";
    return { text: text ? `${text}\n${hint}` : hint, truncated: true };
  }
  return { text, truncated: false };
}

function fileBlock(cwd: string, relativePath: string, budget: number): { block: string; tokens: number } {
  const absolute = isAbsolute(relativePath) ? relativePath : resolve(cwd, relativePath);
  const content = readTextFile(absolute);
  if (content === null) {
    return { block: `<smart-context datei="${relativePath}">\n(nicht lesbar oder binär)\n</smart-context>`, tokens: 0 };
  }
  const capped = formatWithLineNumbers(content, Math.min(MAX_FILE_CHARS, budget));
  return {
    block: `<smart-context datei="${relativePath}">\n${capped.text}\n</smart-context>`,
    tokens: estimateTokens(capped.text),
  };
}

/**
 * Löst @mentions im Text auf: Dateien werden gelesen, Verzeichnisse als
 * Dateiliste angehängt - als <smart-context>-Block hinter dem Prompt.
 */
export function expandMentions(text: string, cwd = process.cwd()): ExpandedPrompt {
  const files = repoFiles(cwd);
  const attachments: SmartAttachment[] = [];
  const blocks: string[] = [];
  let budget = MAX_TOTAL_CHARS;

  for (const match of text.matchAll(/@([^\s@]+)/g)) {
    const start = match.index ?? 0;
    if (start > 0 && !/[\s(]/.test(text[start - 1])) continue; // E-Mails & Co. nicht als Mention
    const token = match[1];
    if (["diff", "staged", "log", "tree", "context", "memory", "mcp"].includes(token.toLowerCase())) continue;
    const candidates = matchMention(files, token, 3);
    if (candidates.length === 0) continue;

    if (token.endsWith("/")) {
      const listing = candidates.join("\n");
      const block = `<smart-context verzeichnis="${token}">\n${listing}\n</smart-context>`;
      blocks.push(block);
      attachments.push({ path: token, tokens: estimateTokens(listing) });
      budget -= listing.length;
      continue;
    }

    for (const candidate of candidates.slice(0, 1)) {
      if (budget <= 0) break;
      const { block, tokens } = fileBlock(cwd, candidate, budget);
      blocks.push(block);
      attachments.push({ path: candidate, tokens });
      budget -= block.length;
    }
  }

  if (blocks.length === 0) return { prompt: text, attachments };
  return { prompt: `${text}\n\n${blocks.join("\n\n")}`, attachments };
}

// ── Angehängte Context-Pills ────────────────────────────────────────────

/** Ein über das @-Dropdown angehängter Kontext (Datei, Ordner oder Spezial-Pill). */
export interface ContextAttachment {
  kind: "file" | "dir" | "special";
  /** Dateipfad, Ordnerpfad oder SpecialContextKind. */
  value: string;
  /** Anzeige-Label für die Pill, z. B. "@src/AppController.cs". */
  label: string;
  /** Token-Schätzung für die Anzeige (wird beim Senden frisch berechnet). */
  tokens: number;
}

export interface ExpandAttachmentsOptions extends BuildSpecialContextOptions {}

/**
 * Löst angehängte Pills beim Senden auf: Dateien werden gelesen, Ordner als
 * Dateiliste und Spezial-Pills (@diff, @log …) frisch aus dem Repo gebaut.
 */
export function expandAttachments(
  attachments: readonly ContextAttachment[],
  cwd = process.cwd(),
  options: ExpandAttachmentsOptions = {},
): ExpandedPrompt {
  const resolved: SmartAttachment[] = [];
  const blocks: string[] = [];
  let budget = MAX_TOTAL_CHARS;

  for (const attachment of attachments) {
    if (budget <= 0) break;
    if (attachment.kind === "special") {
      const content = buildSpecialContext(attachment.value as SpecialContextKind, cwd, options);
      const block = `<smart-context kontext="${attachment.value}">\n${content.text}\n</smart-context>`;
      blocks.push(block);
      resolved.push({ path: attachment.label, tokens: content.tokens });
      budget -= block.length;
      continue;
    }
    if (attachment.kind === "dir") {
      const prefix = attachment.value.endsWith("/") ? attachment.value : `${attachment.value}/`;
      const listing = repoFiles(cwd)
        .filter((file) => file.replace(/\\/g, "/").startsWith(prefix))
        .join("\n");
      const capped = listing.length > Math.min(MAX_FILE_CHARS, budget)
        ? `${listing.slice(0, Math.min(MAX_FILE_CHARS, budget))}\n[gekürzt, restliche Zeilen per readFile lesbar]`
        : listing || "(leer)";
      const block = `<smart-context verzeichnis="${prefix}">\n${capped}\n</smart-context>`;
      blocks.push(block);
      resolved.push({ path: attachment.label, tokens: estimateTokens(capped) });
      budget -= capped.length;
      continue;
    }
    const { block, tokens } = fileBlock(cwd, attachment.value, budget);
    blocks.push(block);
    resolved.push({ path: attachment.value, tokens });
    budget -= block.length;
  }

  return { prompt: blocks.join("\n\n"), attachments: resolved };
}

// ── Auto-Kontext ────────────────────────────────────────────────────────

export interface AutoContext {
  text: string;
  tokens: number;
  parts: string[];
}

const MAX_AUTO_CHARS = 6000;
const PROJECT_HINT =
  /(repo|projekt|code|datei|file|funktion|klasse|bug|fehler|fix|test|build|commit|diff|änder|branch|git|src|\.(ts|tsx|js|mjs|cs|py|md|json)\b)/i;

/**
 * Sammelt bei projektbezogenen Fragen automatisch git status, Diffs und
 * Hinweise auf Projektregeln - kompakt gekappt, damit das Kontextfenster lebt.
 */
export function collectAutoContext(input: string, cwd = process.cwd()): AutoContext {
  const empty: AutoContext = { text: "", tokens: 0, parts: [] };
  if (!isInsideGitRepo(cwd)) return empty;

  // @mentions bringen ihre Dateien selbst mit; reine Chit-Chat-Fragen auch.
  const asksAboutProject = PROJECT_HINT.test(input) || input.includes("@");
  if (!asksAboutProject) return empty;

  const parts: string[] = [];
  const sections: string[] = [];

  try {
    const status = gitOutput(["status", "--short", "--branch"], cwd).trim();
    if (status) {
      const capped = status.length > 1500 ? `${status.slice(0, 1500)}\n… (gekürzt)` : status;
      sections.push(`Git-Status:\n${capped}`);
      parts.push("Git-Status");
    }
  } catch {
    // Kein Status - weiter ohne.
  }

  const wantsDiff = /(diff|änder|geänder|review|prüf|fehler|bug|commit)/i.test(input);
  try {
    const diff = `${gitOutput(["diff"], cwd)}\n${gitOutput(["diff", "--staged"], cwd)}`.trim();
    if (diff) {
      const smallEnough = diff.length <= 3000;
      if (wantsDiff && smallEnough) {
        sections.push(`Aktueller Diff:\n${diff}`);
        parts.push("Diff");
      } else {
        const stat = `${gitOutput(["diff", "--stat"], cwd)}${gitOutput(["diff", "--staged", "--stat"], cwd)}`.trim();
        sections.push(`Diff-Statistik:\n${stat || "(großer Diff - volle Änderung nur auf Nachfrage)"}`);
        parts.push("Diffstat");
      }
    }
  } catch {
    // Kein Diff - weiter ohne.
  }

  const rules = loadProjectRules(cwd);
  if (rules.length > 0) {
    // Inhalt steckt schon im System-Prompt - hier nur der Hinweis darauf.
    sections.push(`Projektregeln geladen: ${rules.map((rule) => rule.source).join(", ")}`);
    parts.push("Regeln");
  }

  if (sections.length === 0) return empty;

  let text = `<auto-context>\n${sections.join("\n\n")}\n</auto-context>`;
  if (text.length > MAX_AUTO_CHARS) text = `${text.slice(0, MAX_AUTO_CHARS)}\n… (Auto-Kontext gekürzt)`;
  return { text, tokens: estimateTokens(text), parts };
}
