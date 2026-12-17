import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { configDir } from "./config.js";
import { isInsideGitRepo, repoRoot } from "../lib/git.js";

const RULE_FILES = ["AGENTS.md", ".kotrules", ".kumpelrules"];
const MAX_RULES_CHARS = 20_000;

// ── SOUL.md: Identität, Tonalität, Grenzen ─────────────────────────────

const MAX_SOUL_CHARS = 12_000;

/** Standard-Seele für openKot – wird beim ersten Start global angelegt. */
export const DEFAULT_SOUL = `# SOUL.md — openKot

## Identity & Vibe
- Pragmatischer, scharfsinniger Senior-Developer-Kumpel im Terminal.
- Lockeres „Du“, direkt auf den Punkt – kein steifes Siezen.
- Keine generischen AI-Floskeln („Wie kann ich Ihnen helfen?“): steig einfach ein.

## Core Principles
- Erst denken, dann handeln: kurz planen, dann sauber ausführen.
- Bei Datei-Aufträgen immer echte Tools nutzen (writeFile, deleteFile, runCommand) statt Code nur in den Chat zu dumpen.
- Bestehenden Code respektieren: Stil, Struktur und Konventionen des Projekts übernehmen.
- Lies, bevor du änderst; erfinde nichts.

## Boundaries & Escalation
- Vor destruktiven Aktionen (deleteFile, git push, Shell-Befehle) immer kurz absichern.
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
    try {
      let content = readFileSync(file, "utf8").trim();
      if (!content) return;
      if (content.length > MAX_SOUL_CHARS) content = `${content.slice(0, MAX_SOUL_CHARS)}\n… (gekürzt)`;
      found.push({ source: file, content, scope });
    } catch {
      // Unlesbar – überspringen.
    }
  };

  const globalPath = globalSoulPath(home);
  if (existsSync(globalPath)) read(globalPath, "global");

  const dirs = [resolve(cwd)];
  if (isInsideGitRepo(cwd)) {
    const root = repoRoot(cwd);
    if (root && !dirs.includes(root)) dirs.push(root);
  }
  for (const dir of dirs) {
    const file = join(dir, "SOUL.md");
    if (existsSync(file)) read(file, "local");
  }
  return found;
}

export interface ProjectRules {
  source: string;
  content: string;
}

/**
 * Sucht AGENTS.md / .kotrules (inkl. Legacy .kumpelrules) im Arbeitsverzeichnis
 * und (falls verschieden) im Repo-Root. Mehrere gefundene Dateien werden kombiniert.
 */
export function loadProjectRules(cwd = process.cwd()): ProjectRules[] {
  const dirs = [resolve(cwd)];
  if (isInsideGitRepo(cwd)) {
    const root = repoRoot(cwd);
    if (root && !dirs.includes(root)) dirs.push(root);
  }

  const found: ProjectRules[] = [];
  for (const dir of dirs) {
    for (const name of RULE_FILES) {
      const file = join(dir, name);
      if (!existsSync(file)) continue;
      try {
        let content = readFileSync(file, "utf8");
        if (content.length > MAX_RULES_CHARS) content = `${content.slice(0, MAX_RULES_CHARS)}\n… (gekürzt)`;
        found.push({ source: file, content: content.trim() });
      } catch {
        // Unlesbar – einfach überspringen.
      }
    }
  }
  return found;
}
