import { existsSync, unlinkSync, writeFileSync } from "node:fs";

export interface FileWrite {
  path: string;
  /** Inhalt vor dem Schreiben – null, wenn die Datei neu war. */
  before: string | null;
}

/** Merkt sich Dateiänderungen pro Turn, damit /undo sie zurücknehmen kann. */
export class WriteJournal {
  private stack: FileWrite[][] = [];
  private current: FileWrite[] | null = null;

  begin(): void {
    this.current = [];
  }

  record(write: FileWrite): void {
    this.current?.push(write);
  }

  commit(): void {
    if (this.current) this.stack.push(this.current);
    this.current = null;
  }

  undo(): FileWrite[] | null {
    return this.stack.pop() ?? null;
  }

  clear(): void {
    this.stack = [];
    this.current = null;
  }
}

export interface RevertResult {
  reverted: number;
  failed: string[];
}

export function revertFileWrites(writes: FileWrite[]): RevertResult {
  const failed: string[] = [];
  let reverted = 0;

  for (const entry of [...writes].reverse()) {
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

  return { reverted, failed };
}
