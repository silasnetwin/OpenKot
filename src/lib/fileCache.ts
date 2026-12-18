import { readFileSync, statSync } from "node:fs";

/**
 * In-Memory-Cache für kleine Konfigurations- und Kontextdateien (SOUL.md,
 * AGENTS.md, MEMORY.md, CONTEXT.md, mcp.json …). Die TUI liest diese Dateien
 * sonst bei jedem Frame/Keypress synchron von der Platte.
 *
 * Frisch bleibt der Cache über mtime+Größe: ein stat() pro Zugriff ist um
 * Größenordnungen billiger als Lesen+Parsen. Eigene Schreibvorgänge rufen
 * zusätzlich invalidateFileCache(path) auf, damit Änderungen sofort sichtbar
 * sind – externe Edits erkennt der mtime-Vergleich beim nächsten Zugriff.
 */

interface CacheEntry {
  mtimeMs: number;
  size: number;
  content: string;
}

const cache = new Map<string, CacheEntry>();
/** Obergrenze, damit lange Sessions nicht unbegrenzt Speicher halten. */
const MAX_ENTRIES = 256;

/** Liest eine Textdatei gecacht. null = nicht vorhanden/nicht lesbar. */
export function readTextCached(path: string): string | null {
  try {
    const stat = statSync(path);
    if (!stat.isFile()) return null;
    const hit = cache.get(path);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.content;
    const content = readFileSync(path, "utf8");
    if (cache.size >= MAX_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, content });
    return content;
  } catch {
    cache.delete(path);
    return null;
  }
}

/** Ist die Datei vorhanden und lesbar? (Ein stat statt readFile.) */
export function fileExistsCached(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Verwirft einen Eintrag (nach eigenem Schreiben) oder den ganzen Cache. */
export function invalidateFileCache(path?: string): void {
  if (path === undefined) cache.clear();
  else cache.delete(path);
}
