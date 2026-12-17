import chalk from "chalk";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { SPECIAL_CONTEXTS } from "../agent/context.js";
import { matchMention } from "../agent/smartContext.js";
import { bold, brand } from "../lib/ui.js";
import { formatBytes } from "./modelHub.js";
import { formatTokens } from "./stats.js";

/**
 * Das @-Context-Dropdown über der Eingabe: Dateien & Ordner aus dem Repo
 * plus die Spezial-Pills @diff, @staged, @log, @tree und @memory.
 */

export interface ContextItem {
  kind: "file" | "dir" | "special";
  /** Dateipfad, Ordnerpfad (mit /) oder SpecialContextKind. */
  value: string;
  label: string;
  /** Rechte Spalte im Dropdown: Größe/Tokens oder kurze Erklärung. */
  meta: string;
  tokens: number;
}

export interface ContextPickOptions {
  /** Das @-Token ohne @ (leer, direkt nach dem @). */
  token: string;
  files: readonly string[];
  cwd: string;
  limit?: number;
  /** Für Tests: Dateigrößen ohne echtes Dateisystem. */
  statSize?: (path: string) => number;
  /** Für Tests: Zeilenzahl ohne echtes Dateisystem. */
  countLines?: (path: string, size: number) => number;
}

/** Zeilenzahl-Cache: beim Tippen wird dieselbe Datei oft mehrfach angefragt. */
const lineCache = new Map<string, { size: number; lines: number }>();

function cachedLineCount(path: string, size: number): number {
  const cached = lineCache.get(path);
  if (cached && cached.size === size) return cached.lines;
  try {
    // Große Dateien lieber nicht komplett lesen – 0 heißt „unbekannt".
    if (size > 400_000) return 0;
    const content = readFileSync(path, "utf8");
    const lines = content ? content.replace(/\r?\n$/, "").split(/\r?\n/).length : 0;
    lineCache.set(path, { size, lines });
    if (lineCache.size > 500) {
      const oldest = lineCache.keys().next().value;
      if (oldest !== undefined) lineCache.delete(oldest);
    }
    return lines;
  } catch {
    return 0;
  }
}

function fileItem(
  file: string,
  cwd: string,
  statSize?: (path: string) => number,
  countLines?: (path: string, size: number) => number,
): ContextItem {
  let size = 0;
  try {
    size = statSize ? statSize(file) : statSync(resolve(cwd, file)).size;
  } catch {
    // Datei zwischen Scan und Zugriff verschwunden – Größe 0 anzeigen.
  }
  const lines = countLines ? countLines(file, size) : cachedLineCount(resolve(cwd, file), size);
  const tokens = Math.ceil(size / 4);
  return {
    kind: "file",
    value: file,
    label: `@${file}`,
    meta: `${formatBytes(size)}${lines > 0 ? ` · ${lines} Z` : ""} · ~${formatTokens(tokens)} tok`,
    tokens,
  };
}

/**
 * Gefilterte Vorschläge für ein @-Token: Spezial-Pills zuerst, dann Ordner
 * zum Weiterbohren (bei Token mit /) und Dateien aus git ls-files.
 */
export function pickContextItems(options: ContextPickOptions): ContextItem[] {
  const { token, files, cwd, limit = 8 } = options;
  const needle = token.replace(/\\/g, "/").replace(/^\.\//, "");
  const items: ContextItem[] = [];

  for (const special of SPECIAL_CONTEXTS) {
    if (special.kind.startsWith(needle.toLowerCase())) {
      items.push({
        kind: "special",
        value: special.kind,
        label: `@${special.kind}`,
        meta: special.description,
        tokens: 0,
      });
    }
  }

  if (needle.endsWith("/")) {
    const dirs = new Set<string>();
    for (const file of files) {
      const normalized = file.replace(/\\/g, "/");
      if (!normalized.startsWith(needle)) continue;
      const rest = normalized.slice(needle.length);
      const slash = rest.indexOf("/");
      if (slash >= 0) dirs.add(`${needle}${rest.slice(0, slash + 1)}`);
    }
    for (const dir of [...dirs].sort().slice(0, 3)) {
      items.push({ kind: "dir", value: dir, label: `@${dir}`, meta: "Ordner · Enter öffnet", tokens: 0 });
    }
  }

  for (const file of matchMention(files, needle, limit)) {
    items.push(fileItem(file, cwd, options.statSize, options.countLines));
  }
  return items.slice(0, limit);
}

/** Eine Zeile pro Vorschlag – ▸ markiert die Auswahl, Tags unterscheiden Datei/Ordner/Kontext. */
export function renderContextMenu(items: readonly ContextItem[], selected: number): string[] {
  return items.map((item, index) => {
    const active = index === selected;
    const marker = active ? brand.amber("▸") : " ";
    const tag = brand.label(item.kind === "special" ? "ctx " : item.kind === "dir" ? "dir " : "file");
    const label = active ? bold(brand.white(item.label)) : brand.white(item.label);
    return ` ${marker} ${tag} ${label}  ${chalk.gray(item.meta)}`;
  });
}
