import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectStoreDir } from "./config.js";

/**
 * Datei-Checkpoints pro User-Turn: jede durch Tools erzeugte, bearbeitete oder
 * gelöschte Datei wird mit ihrem Vorher-Inhalt protokolliert und unter
 * ~/.openkot/projects/<slug>/checkpoints/ persistiert. Damit funktionieren
 * /rewind, Bearbeiten und Löschen von Nachrichten auch ohne Git-Repo und
 * überleben einen Absturz.
 */

export interface CheckpointEntry {
  path: string;
  /** Inhalt vor der ersten Änderung im Turn (null = Datei war neu). */
  before: string | null;
}

export interface Checkpoint {
  id: string;
  /** Turn-ID der Session (aufsteigend pro Tab). */
  turnId: number;
  /** Session-ID – verhindert Verwechslung zwischen zwei Läufen. */
  sessionId: string;
  createdAt: number;
  /** Erste Zeile der User-Nachricht (Anzeige). */
  label: string;
  entries: CheckpointEntry[];
}

export interface RevertSummary {
  /** Anzahl betroffener Checkpoints. */
  checkpoints: number;
  /** Anzahl eindeutig betroffener Dateien. */
  files: number;
  /** Anzahl erfolgreich wiederhergestellter Einträge. */
  reverted: number;
  failed: string[];
}

export interface CheckpointManagerOptions {
  cwd: string;
  sessionId: string;
  home?: string;
  now?: () => number;
  /** Max. gespeicherte Checkpoints pro Projekt (Default 50). */
  keep?: number;
}

export class CheckpointManager {
  private readonly checkpoints: Checkpoint[] = [];
  private current: Checkpoint | null = null;
  private sessionId: string;
  private readonly now: () => number;

  constructor(private readonly options: CheckpointManagerOptions) {
    this.sessionId = options.sessionId;
    this.now = options.now ?? (() => Date.now());
    this.load();
  }

  /** Ablage-Ordner der Schatten-Backups. */
  get dir(): string {
    return join(projectStoreDir(this.options.cwd, this.options.home), "checkpoints");
  }

  get active(): Checkpoint | null {
    return this.current;
  }

  /** Nur die Checkpoints der aktuellen Session (für Anzeige/Rollback). */
  list(): readonly Checkpoint[] {
    return this.checkpoints.filter((checkpoint) => checkpoint.sessionId === this.sessionId);
  }

  /** Session-Wechsel (Session laden) – alte Checkpoints bleiben auf der Platte. */
  setSessionId(sessionId: string): void {
    this.sessionId = sessionId;
  }

  /** Beginnt den Checkpoint eines User-Turns. */
  begin(turnId: number, label: string): void {
    this.current = {
      id: `${this.now().toString(36)}-${turnId}`,
      turnId,
      sessionId: this.sessionId,
      createdAt: this.now(),
      label: label.split(/\r?\n/).map((line) => line.trim()).find(Boolean)?.slice(0, 80) ?? "Turn",
      entries: [],
    };
  }

  /** Dateiänderung im laufenden Turn protokollieren (die erste Vorher-Version gewinnt). */
  record(path: string, before: string | null): void {
    if (!this.current) return;
    if (this.current.entries.some((entry) => entry.path === path)) return;
    this.current.entries.push({ path, before });
  }

  /** Turn beenden und den Checkpoint persistieren – nur wenn Dateien geändert wurden. */
  commit(): Checkpoint | null {
    const checkpoint = this.current;
    this.current = null;
    if (!checkpoint || checkpoint.entries.length === 0) return null;
    this.checkpoints.push(checkpoint);
    this.persist(checkpoint);
    this.prune();
    return checkpoint;
  }

  /** Turn ohne Commit verwerfen (nichts geändert / abgebrochen ohne Writes). */
  abort(): void {
    this.current = null;
  }

  hasCheckpoint(turnId: number): boolean {
    return this.list().some((checkpoint) => checkpoint.turnId === turnId);
  }

  /** Alle Checkpoints ab (inkl.) diesem Turn zurückrollen. */
  revertFrom(turnId: number): RevertSummary {
    return this.revert(this.list().filter((checkpoint) => checkpoint.turnId >= turnId));
  }

  /** Genau einen Turn zurückrollen (z. B. letzte Antwort neu generieren). */
  revertTurn(turnId: number): RevertSummary {
    return this.revert(this.list().filter((checkpoint) => checkpoint.turnId === turnId));
  }

  /**
   * Stellt die Dateien wieder her: neueste Checkpoints zuerst, damit am Ende
   * der älteste Vorher-Stand gewinnt (Datei kann mehrfach geändert worden sein).
   */
  private revert(affected: readonly Checkpoint[]): RevertSummary {
    const files = new Set<string>();
    let reverted = 0;
    const failed: string[] = [];
    const ordered = [...affected].sort((a, b) => b.createdAt - a.createdAt);

    for (const checkpoint of ordered) {
      for (const entry of [...checkpoint.entries].reverse()) {
        files.add(entry.path);
        try {
          if (entry.before === null) {
            if (existsSync(entry.path)) unlinkSync(entry.path);
          } else {
            writeFileSync(entry.path, entry.before, "utf8");
          }
          reverted++;
        } catch {
          failed.push(entry.path);
        }
      }
    }

    // Betroffene Checkpoints sind verbraucht – aus Speicher und Platte entfernen.
    for (const checkpoint of affected) {
      const index = this.checkpoints.indexOf(checkpoint);
      if (index >= 0) this.checkpoints.splice(index, 1);
      this.removeFile(checkpoint);
    }
    return { checkpoints: affected.length, files: files.size, reverted, failed };
  }

  private fileOf(checkpoint: Checkpoint): string {
    return join(this.dir, `${checkpoint.id}.json`);
  }

  private persist(checkpoint: Checkpoint): void {
    try {
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(this.fileOf(checkpoint), `${JSON.stringify(checkpoint)}\n`, "utf8");
    } catch {
      // Backup ist optional – der Turn selbst läuft weiter.
    }
  }

  private removeFile(checkpoint: Checkpoint): void {
    try {
      unlinkSync(this.fileOf(checkpoint));
    } catch {
      // Schon weg oder nie geschrieben.
    }
  }

  /** Persistierte Checkpoints der aktuellen Session laden (nach Neustart/Absturz). */
  private load(): void {
    try {
      if (!existsSync(this.dir)) return;
      for (const file of readdirSync(this.dir)) {
        if (!file.endsWith(".json")) continue;
        try {
          const raw = JSON.parse(readFileSync(join(this.dir, file), "utf8")) as Checkpoint;
          if (!Array.isArray(raw.entries) || raw.sessionId !== this.sessionId) continue;
          this.checkpoints.push(raw);
        } catch {
          // Kaputte Datei: ignorieren.
        }
      }
      this.checkpoints.sort((a, b) => a.createdAt - b.createdAt);
    } catch {
      // Kein Zugriff auf den Store: ohne Altlasten weiter.
    }
  }

  private prune(): void {
    const max = this.options.keep ?? 50;
    const sorted = [...this.checkpoints].sort((a, b) => a.createdAt - b.createdAt);
    while (sorted.length > max) {
      const oldest = sorted.shift();
      if (!oldest) break;
      const index = this.checkpoints.indexOf(oldest);
      if (index >= 0) this.checkpoints.splice(index, 1);
      this.removeFile(oldest);
    }
  }
}
