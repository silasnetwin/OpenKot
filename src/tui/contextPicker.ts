import chalk from "chalk";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { SPECIAL_CONTEXTS } from "../agent/context.js";
import { fuzzyMatchFiles } from "../agent/smartContext.js";
import { bold, brand } from "../lib/ui.js";
import { formatBytes } from "./modelHub.js";
import { formatTokens } from "./stats.js";

/**
 * Das @-Context-Dropdown über der Eingabe: Spezial-Pills plus Dateien/Ordner
 * aus dem Repo. Filterung ist fuzzy und läuft nur im RAM (<5 ms).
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
    // Große Dateien lieber nicht komplett lesen - 0 heißt "unbekannt".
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
    // Datei zwischen Scan und Zugriff verschwunden - Größe 0 anzeigen.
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

function dirItem(dir: string): ContextItem {
  const normalized = dir.endsWith("/") ? dir : `${dir}/`;
  return { kind: "dir", value: normalized, label: `@${normalized}`, meta: "Ordner · Enter öffnet", tokens: 0 };
}

function matchesNeedle(value: string, needle: string): boolean {
  if (!needle) return true;
  return value.toLowerCase().includes(needle.toLowerCase());
}

function collectDirs(files: readonly string[], needle: string, limit: number): string[] {
  const out = new Set<string>();
  const normalizedNeedle = needle.replace(/\\/g, "/").replace(/^\.\//, "").trim().toLowerCase();
  for (const file of files) {
    const normalized = file.replace(/\\/g, "/");
    const parts = normalized.split("/");
    let prefix = "";
    for (let index = 0; index < parts.length - 1; index++) {
      prefix = prefix ? `${prefix}/${parts[index]}` : parts[index];
      const dir = `${prefix}/`;
      if (!normalizedNeedle || dir.toLowerCase().includes(normalizedNeedle) || prefix.toLowerCase().includes(normalizedNeedle)) {
        out.add(dir);
      }
    }
  }
  return [...out]
    .sort((a, b) => {
      const aStarts = normalizedNeedle && a.toLowerCase().startsWith(normalizedNeedle) ? 0 : 1;
      const bStarts = normalizedNeedle && b.toLowerCase().startsWith(normalizedNeedle) ? 0 : 1;
      return aStarts - bStarts || a.length - b.length || a.localeCompare(b);
    })
    .slice(0, limit);
}

/**
 * Gefilterte Vorschläge für ein @-Token: Spezial-Pills zuerst, dann Ordner
 * und Dateien (fuzzy) aus dem gecachten Repo-Index.
 */
export function pickContextItems(options: ContextPickOptions): ContextItem[] {
  const { token, files, cwd, limit = 8 } = options;
  const needle = token.replace(/\\/g, "/").replace(/^\.\//, "").trim();
  const items: ContextItem[] = [];

  for (const special of SPECIAL_CONTEXTS) {
    const label = `@${special.kind}`;
    if (!needle || matchesNeedle(special.kind, needle) || matchesNeedle(label, needle)) {
      items.push({
        kind: "special",
        value: special.kind,
        label,
        meta: special.description,
        tokens: 0,
      });
    }
  }

  const remaining = () => Math.max(0, limit - items.length);
  if (remaining() > 0) {
    const dirLimit = needle.endsWith("/") ? Math.min(3, remaining()) : Math.min(2, remaining());
    for (const dir of collectDirs(files, needle, dirLimit)) {
      if (remaining() <= 0) break;
      items.push(dirItem(dir));
    }
  }

  if (remaining() > 0) {
    for (const file of fuzzyMatchFiles(files, needle, remaining())) {
      if (remaining() <= 0) break;
      items.push(fileItem(file, cwd, options.statSize, options.countLines));
    }
  }

  return items.slice(0, limit);
}

/** Eine Zeile pro Vorschlag - ▸ markiert die Auswahl, Tags unterscheiden Datei/Ordner/Kontext. */
export function renderContextMenu(items: readonly ContextItem[], selected: number): string[] {
  return items.map((item, index) => {
    const active = index === selected;
    const marker = active ? brand.amber("▸") : " ";
    const tag = brand.label(item.kind === "special" ? "ctx " : item.kind === "dir" ? "dir " : "file");
    const label = active ? bold(brand.white(item.label)) : brand.white(item.label);
    return ` ${marker} ${tag} ${label}  ${chalk.gray(item.meta)}`;
  });
}
