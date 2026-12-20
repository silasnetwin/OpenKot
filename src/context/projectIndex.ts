import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fuzzyMatchFiles } from "../agent/smartContext.js";

/**
 * Nativer Projekt- und Symbol-Index: läuft komplett über Node.js `fs`,
 * ohne externe Prozesse. Hält eine kompakte Landkarte (Dateibaum + Symbole)
 * im Speicher und aktualisiert sie nach TTL bzw. auf Wunsch.
 */

/** Nie Teil der Landkarte: Abhängigkeiten, Build-Ausgaben, Caches. */
const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  ".next",
  "coverage",
  ".openkot",
  "bin",
  "obj",
  ".cache",
  ".turbo",
]);
/** Binärdateien werden nicht indiziert. */
const BINARY_EXT =
  /\.(png|jpe?g|gif|webp|ico|bmp|pdf|zip|gz|7z|exe|dll|so|dylib|woff2?|ttf|mp[34]|wav|ogg|webm|mov|db|sqlite|class|jar)$/i;
/** Nur Quelltexte werden nach Symbolen durchsucht. */
const SOURCE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|cs|java|rb|php|sh|ps1|vue|svelte)$/i;
const MAX_FILES = 5000;
const MAX_SYMBOL_BYTES = 400_000;

export type SymbolKind = "function" | "class" | "type" | "route" | "export";

export interface ProjectSymbol {
  name: string;
  kind: SymbolKind;
  /** Pfad relativ zum Projekt-Root (forward slashes). */
  file: string;
  /** 1-basierte Zeile. */
  line: number;
}

export interface ProjectIndexSnapshot {
  root: string;
  /** Alle indizierten Dateien relativ zum Root. */
  files: string[];
  /** Alle Ordner mit abschließendem "/". */
  dirs: string[];
  symbols: ProjectSymbol[];
  builtAt: number;
}

const SYMBOL_PATTERNS: Array<[SymbolKind, RegExp]> = [
  ["function", /(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/],
  ["class", /(?:export\s+)?(?:default\s+)?class\s+([A-Za-z_$][\w$]*)/],
  ["type", /(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/],
  ["export", /export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/],
  ["route", /\b(?:app|router|server)\s*\.\s*(?:get|post|put|patch|delete)\s*\(\s*["'`]([^"'`]+)/],
  ["function", /^\s*def\s+([A-Za-z_]\w*)/], // Python
  ["class", /^\s*class\s+([A-Za-z_]\w*)/], // Python
  ["function", /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/], // Go
  ["function", /^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/], // Rust
  ["class", /^\s*(?:public|internal|private|protected)?\s*(?:sealed\s+|abstract\s+|static\s+)*class\s+([A-Za-z_]\w*)/], // C#
];

/** Symbole (Funktionen, Klassen, Typen, Routen) aus einer Quelldatei ziehen. */
export function extractSymbols(file: string, content: string): ProjectSymbol[] {
  const symbols: ProjectSymbol[] = [];
  content.split(/\r?\n/).forEach((line, index) => {
    for (const [kind, pattern] of SYMBOL_PATTERNS) {
      const match = pattern.exec(line);
      if (!match) continue;
      symbols.push({ name: match[1], kind, file, line: index + 1 });
      break;
    }
  });
  return symbols;
}

/** Baut die komplette Landkarte – rein über `fs`, ohne Subprozess. */
export function indexProject(root: string, options: { maxFiles?: number } = {}): ProjectIndexSnapshot {
  const maxFiles = options.maxFiles ?? MAX_FILES;
  const files: string[] = [];
  const dirs = new Set<string>();
  const symbols: ProjectSymbol[] = [];

  const walk = (dir: string): void => {
    if (files.length >= maxFiles) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= maxFiles) return;
      if (IGNORED_DIRS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        dirs.add(`${relative(root, full).replace(/\\/g, "/")}/`);
        walk(full);
        continue;
      }
      if (!entry.isFile() || BINARY_EXT.test(entry.name)) continue;
      const rel = relative(root, full).replace(/\\/g, "/");
      files.push(rel);
      if (!SOURCE_EXT.test(entry.name)) continue;
      try {
        if (statSync(full).size > MAX_SYMBOL_BYTES) continue;
        symbols.push(...extractSymbols(rel, readFileSync(full, "utf8")));
      } catch {
        // Nicht lesbar – Datei bleibt im Baum, ohne Symbole.
      }
    }
  };
  walk(root);
  files.sort();
  return { root, files, dirs: [...dirs].sort(), symbols, builtAt: Date.now() };
}

/**
 * Gecachter Index pro Projektordner: liefert die Landkarte in Millisekunden
 * und baut sie nach Ablauf der TTL (Default 10 s) im Hintergrund neu auf.
 */
export class ProjectIndex {
  private snapshot: ProjectIndexSnapshot | null = null;
  /** Zeitpunkt des letzten Aufbaus über die (injizierbare) Uhr. */
  private builtAt = 0;

  constructor(
    readonly root: string,
    private readonly ttlMs = 10_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Aktuelle Landkarte (baut bei Bedarf neu). */
  get current(): ProjectIndexSnapshot {
    if (!this.snapshot || this.now() - this.builtAt >= this.ttlMs) {
      this.snapshot = indexProject(this.root);
      this.builtAt = this.now();
    }
    return this.snapshot;
  }

  files(): string[] {
    return this.current.files;
  }

  dirs(): string[] {
    return this.current.dirs;
  }

  /** Erzwungen neu aufbauen (z. B. nach Datei-Änderungen). */
  refresh(): ProjectIndexSnapshot {
    this.snapshot = indexProject(this.root);
    this.builtAt = this.now();
    return this.snapshot;
  }

  /** Fuzzy-Suche über Dateien (für das @-Popup). */
  searchFiles(query: string, limit = 8): string[] {
    return fuzzyMatchFiles(this.current.files, query, limit);
  }

  /** Exakte/Teil-Definitionen im Symbol-Index (Datei + Zeile). */
  findSymbol(query: string, limit = 20): ProjectSymbol[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    return this.current.symbols
      .filter((symbol) => symbol.name.toLowerCase().includes(needle))
      .sort((a, b) => {
        const aExact = a.name.toLowerCase() === needle ? 0 : 1;
        const bExact = b.name.toLowerCase() === needle ? 0 : 1;
        return aExact - bExact || a.name.length - b.name.length || a.name.localeCompare(b.name);
      })
      .slice(0, limit);
  }
}
