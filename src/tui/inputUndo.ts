/** Undo/Redo für den Text der Eingabebox – Snapshots mit Cursor und Auswahl. */

export interface InputSnapshot {
  value: string;
  cursor: number;
  anchor: number | null;
}

export class InputUndoStack {
  private undoStack: InputSnapshot[] = [];
  private redoStack: InputSnapshot[] = [];

  constructor(private readonly max = 100) {}

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** Vor einer Textänderung aufrufen – leert den Redo-Stapel. */
  push(snapshot: InputSnapshot): void {
    this.undoStack.push(snapshot);
    if (this.undoStack.length > this.max) this.undoStack.shift();
    this.redoStack = [];
  }

  /** Einen Schritt zurück – liefert den wiederherzustellenden Snapshot. */
  undo(current: InputSnapshot): InputSnapshot | null {
    const previous = this.undoStack.pop();
    if (!previous) return null;
    this.redoStack.push(current);
    return previous;
  }

  /** Einen Schritt vor – nur nach einem Undo möglich. */
  redo(current: InputSnapshot): InputSnapshot | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push(current);
    return next;
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }
}
