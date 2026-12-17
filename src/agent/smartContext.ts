import { readFileSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { gitOutput, isInsideGitRepo, listRepoFiles } from "../lib/git.js";
import { buildSpecialContext, loadProjectRules, type SpecialContextKind } from "./context.js";

/** Grobe Schätzung für Token-Vorschauen (4 Zeichen ≈ 1 Token). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

// ── @-Mentions ────────────────────────────────────────────────────────────

interface FileCache {
  files: string[];
  at: number;
  cwd: string;
}

const FILE_CACHE_TTL_MS = 4000;
let fileCache: FileCache | null = null;

/** git ls-files, kurz gecacht – beim Tippen von @ darf nichts hängen. */
export function repoFiles(cwd: string): string[] {
  const now = Date.now();
  if (fileCache && fileCache.cwd === cwd && now - fileCache.at < FILE_CACHE_TTL_MS) return fileCache.files;
  const files = listRepoFiles(cwd);
  fileCache = { files, at: now, cwd };
  return files;
}

/** Findet Kandidaten für ein @-Token: exakter Suffix zuerst, sonst Teilstring. */
export function matchMention(files: readonly string[], token: string, limit = 6): string[] {
  const normalized = token.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!normalized) return [];
  if (normalized.endsWith("/")) {
    return files.filter((file) => file.replace(/\\/g, "/").startsWith(normalized)).slice(0, limit);
  }
  const exact = files.filter((file) => {
    const f = file.replace(/\\/g, "/");
    return f === normalized || f.endsWith(`/${normalized}`);
  });
  if (exact.length > 0) return exact.slice(0, limit);
  const needle = normalized.toLowerCase();
  return files.filter((file) => file.toLowerCase().includes(needle)).slice(0, limit);
}

/** Das @-Wort direkt vor dem Cursor (oder null, wenn gerade keins getippt wird). */
export function currentMention(value: string, cursor: number): { token: string; start: number; end: number } | null {
  const before = value.slice(0, cursor);
  const match = /@([^\s@]*)$/.exec(before);
  if (!match) return null;
  return { token: match[1], start: cursor - match[1].length - 1, end: cursor };
}

export interface SmartAttachment {
  path: string;
  tokens: number;
}

export interface ExpandedPrompt {
  prompt: string;
  attachments: SmartAttachment[];
}

const MAX_FILE_CHARS = 24_000;
const MAX_TOTAL_CHARS = 60_000;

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

function fileBlock(cwd: string, relativePath: string, budget: number): { block: string; tokens: number } {
  const absolute = isAbsolute(relativePath) ? relativePath : resolve(cwd, relativePath);
  const content = readTextFile(absolute);
  if (content === null) {
    return { block: `<smart-context datei="${relativePath}">\n(nicht lesbar oder binär)\n</smart-context>`, tokens: 0 };
  }
  const capped = content.length > Math.min(MAX_FILE_CHARS, budget) ? `${content.slice(0, Math.min(MAX_FILE_CHARS, budget))}\n… (gekürzt)` : content;
  return {
    block: `<smart-context datei="${relativePath}">\n${capped}\n</smart-context>`,
    tokens: estimateTokens(capped),
  };
}

/**
 * Löst @mentions im Text auf: Dateien werden gelesen, Verzeichnisse als
 * Dateiliste angehängt – als <smart-context>-Block hinter dem Prompt.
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

// ── Angehängte Context-Pills ──────────────────────────────────────────────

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

/**
 * Löst angehängte Pills beim Senden auf: Dateien werden gelesen, Ordner als
 * Dateiliste und Spezial-Pills (@diff, @log …) frisch aus dem Repo gebaut.
 */
export function expandAttachments(
  attachments: readonly ContextAttachment[],
  cwd = process.cwd(),
): ExpandedPrompt {
  const resolved: SmartAttachment[] = [];
  const blocks: string[] = [];
  let budget = MAX_TOTAL_CHARS;

  for (const attachment of attachments) {
    if (budget <= 0) break;
    if (attachment.kind === "special") {
      const content = buildSpecialContext(attachment.value as SpecialContextKind, cwd);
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
      const block = `<smart-context verzeichnis="${prefix}">\n${listing || "(leer)"}\n</smart-context>`;
      blocks.push(block);
      resolved.push({ path: attachment.label, tokens: estimateTokens(listing) });
      budget -= block.length;
      continue;
    }
    const { block, tokens } = fileBlock(cwd, attachment.value, budget);
    blocks.push(block);
    resolved.push({ path: attachment.value, tokens });
    budget -= block.length;
  }

  return { prompt: blocks.join("\n\n"), attachments: resolved };
}

// ── Auto-Kontext ─────────────────────────────────────────────────────────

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
 * Hinweise auf Projektregeln – kompakt gekappt, damit das Kontextfenster lebt.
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
    // Kein Status – weiter ohne.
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
        sections.push(`Diff-Statistik:\n${stat || "(großer Diff – volle Änderung nur auf Nachfrage)"}`);
        parts.push("Diffstat");
      }
    }
  } catch {
    // Kein Diff – weiter ohne.
  }

  const rules = loadProjectRules(cwd);
  if (rules.length > 0) {
    // Inhalt steckt schon im System-Prompt – hier nur der Hinweis darauf.
    sections.push(`Projektregeln geladen: ${rules.map((rule) => rule.source).join(", ")}`);
    parts.push("Regeln");
  }

  if (sections.length === 0) return empty;

  let text = `<auto-context>\n${sections.join("\n\n")}\n</auto-context>`;
  if (text.length > MAX_AUTO_CHARS) text = `${text.slice(0, MAX_AUTO_CHARS)}\n… (Auto-Kontext gekürzt)`;
  return { text, tokens: estimateTokens(text), parts };
}
