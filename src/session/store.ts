import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelMessage } from "ai";
import { ensureProjectStore } from "../agent/config.js";

/** Gespeicherte Kennzahlen einer Session (für die Wiederherstellung der Sidebar). */
export interface SessionSummary {
  turns: number;
  inputTokens: number;
  outputTokens: number;
  toolCalls: number;
  contextTokens: number;
  /** Aus dem Provider-Cache gelesene Input-Tokens (optional, ältere Sessions haben sie nicht). */
  cachedInputTokens?: number;
  /** Aufgelaufene Kosten in Euro – bleibt beim Laden erhalten. */
  costEur?: number;
}

/**
 * Eine Chat-Session, wie sie unter ~/.openkot/projects/<projekt>/sessions/<id>.json liegt:
 * kompletter Modell-Verlauf, das sichtbare Transkript (mit Farben) und Kennzahlen.
 */
export interface SessionRecord {
  version: 1;
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  provider: string;
  model: string;
  /** Arbeitsordner des Projekts, in dem die Session lief (für Multi-Projekt-Tabs). */
  cwd?: string;
  messages: ModelMessage[];
  transcript: string[];
  stats: SessionSummary;
}

/** Im Verlauf behalten wir höchstens so viele Zeilen pro Session. */
const MAX_TRANSCRIPT_LINES = 4000;
/** So viele Sessions bleiben auf der Platte, der Rest wird weggeräumt. */
const MAX_SESSIONS = 100;

/**
 * Sessions liegen pro Projekt isoliert unter
 * ~/.openkot/projects/<slug>/sessions/ – so bleiben Projekte getrennt und
 * das Repo wird nicht zugemüllt. Ohne cwd gilt das aktuelle Verzeichnis.
 */
export function sessionsDir(cwd = process.cwd()): string {
  return join(ensureProjectStore(cwd), "sessions");
}

export function sessionPath(id: string, dir = sessionsDir()): string {
  return join(dir, `${id}.json`);
}

export function createSession(options: { provider: string; model: string }): SessionRecord {
  const now = Date.now();
  return {
    version: 1,
    id: randomUUID(),
    title: "Neuer Chat",
    createdAt: now,
    updatedAt: now,
    provider: options.provider,
    model: options.model,
    messages: [],
    transcript: [],
    stats: { turns: 0, inputTokens: 0, outputTokens: 0, toolCalls: 0, contextTokens: 0 },
  };
}

/** Speichert eine Session als JSON und räumt alte Sessions auf. */
export function saveSession(record: SessionRecord, dir = sessionsDir()): string {
  mkdirSync(dir, { recursive: true });
  const data: SessionRecord = {
    ...record,
    updatedAt: Date.now(),
    transcript: record.transcript.slice(-MAX_TRANSCRIPT_LINES),
  };
  const path = sessionPath(record.id, dir);
  // Erst vollständig in eine Temp-Datei schreiben, dann atomar umbenennen:
  // ein Absturz mitten im Schreiben hinterlässt nie eine halbe Session-JSON –
  // die alte Fassung bleibt lesbar, Fortsetzen via /resume funktioniert weiter.
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(data)}\n`, "utf8");
    renameSync(temp, path);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // Temp-Datei war schon weg oder nie angelegt.
    }
    throw error;
  }
  pruneSessions(dir);
  return path;
}

function isSessionRecord(value: unknown): value is SessionRecord {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<SessionRecord>;
  return candidate.version === 1 && typeof candidate.id === "string" && Array.isArray(candidate.transcript);
}

/** Alle Sessions, neueste zuerst – kaputte Dateien werden still übersprungen. */
export function listSessions(dir = sessionsDir()): SessionRecord[] {
  if (!existsSync(dir)) return [];
  const sessions: SessionRecord[] = [];
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith(".json")) continue;
    try {
      const parsed = JSON.parse(readFileSync(join(dir, entry), "utf8")) as unknown;
      if (isSessionRecord(parsed) && Array.isArray(parsed.messages)) sessions.push(parsed);
    } catch {
      // Kaputte Session – ignorieren statt crashen.
    }
  }
  return sessions.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function loadSession(id: string, dir = sessionsDir()): SessionRecord | null {
  try {
    const parsed = JSON.parse(readFileSync(sessionPath(id, dir), "utf8")) as unknown;
    return isSessionRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function deleteSession(id: string, dir = sessionsDir()): boolean {
  try {
    unlinkSync(sessionPath(id, dir));
    return true;
  } catch {
    return false;
  }
}

/** Behält nur die neuesten MAX_SESSIONS. */
export function pruneSessions(dir = sessionsDir()): void {
  const all = listSessions(dir);
  for (const record of all.slice(MAX_SESSIONS)) deleteSession(record.id, dir);
}

/** Titel-Vorschlag aus der ersten User-Nachricht. */
export function titleFromMessage(message: string): string {
  const firstLine = message.split("\n").map((line) => line.trim()).find((line) => line.length > 0) ?? "Neuer Chat";
  const clean = firstLine.replace(/\s+/g, " ");
  return clean.length > 48 ? `${clean.slice(0, 47)}…` : clean;
}
