import { existsSync, readdirSync, statfsSync, statSync } from "node:fs";
import type { Dirent, Stats, StatsFs } from "node:fs";

/**
 * Sichere Dateisystem-Checks für Windows: Unter AppData\Local (etwa in
 * WindowsApps) oder in geschützten System-Ordnern wirft Node sonst
 * EACCES/EPERM – selbst als Administrator. Ein gesperrter Ordner darf aber
 * niemals Start oder Setup crashen, deshalb liefern diese Helfer bei
 * Fehlern einfach null, false oder eine leere Liste.
 *
 * Die echte fs-Funktion ist injizierbar, damit Tests einen EACCES-Fehler
 * simulieren können.
 */

export function safeStat(path: string, stat: (path: string) => Stats = statSync): Stats | null {
  try {
    return stat(path);
  } catch {
    return null;
  }
}

export function safeExists(path: string, exists: (path: string) => boolean = existsSync): boolean {
  try {
    return exists(path);
  } catch {
    return false;
  }
}

/** Ist der Pfad ein lesbarer Ordner? (AppData\Local\WindowsApps ist es oft nicht.) */
export function safeIsDirectory(path: string): boolean {
  return safeStat(path)?.isDirectory() ?? false;
}

export function safeReaddir(
  path: string,
  readdir: (path: string) => Dirent[] = (dir) => readdirSync(dir, { withFileTypes: true }),
): Dirent[] {
  try {
    return readdir(path);
  } catch {
    return [];
  }
}

export function safeStatfs(path: string, statfs: (path: string) => StatsFs = statfsSync): StatsFs | null {
  try {
    return statfs(path);
  } catch {
    return null;
  }
}
