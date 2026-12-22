/**
 * Minimaler ANSI-Screenbuffer für E2E-Tests: wertet Cursor-Positionierung
 * (\x1b[row;colH), Clears (\x1b[2J / \x1b[3J / \x1b[K), Zeilenumbrüche und
 * Text aus, damit Tests das tatsächlich gerenderte Terminalbild prüfen können.
 * SGR-Farben und OSC-Titel werden ignoriert.
 *
 * Standardmäßig klemmt der Buffer am unteren Rand (wie ein stark vereinfachtes
 * Terminal). Mit `emulateScroll` verhält er sich wie ein echtes Terminal:
 * Schreiben am unteren Rand schiebt den Inhalt nach oben – so fällt auf, wenn
 * die TUI versehentlich scrollt.
 */
export interface VirtualScreenOptions {
  /**
   * Echtes Terminal-Verhalten: Zeilenumbrüche und Auto-Wrap am unteren Rand
   * scrollen den Inhalt nach oben statt ihn zu klemmen. `resize` behält dabei
   * den vorhandenen Inhalt (crop/pad) wie ein reales Terminal.
   */
  emulateScroll?: boolean;
}

export class VirtualScreen {
  private cells: string[][];
  private row = 0;
  private col = 0;
  /** Zeichen, die rechts außerhalb der Terminalbreite geschrieben wurden. */
  overflow = 0;
  /** Wie oft der Bildschirminhalt nach oben gescrollt ist (nur mit emulateScroll). */
  scrolls = 0;
  readonly emulateScroll: boolean;

  constructor(
    public columns: number,
    public rows: number,
    options: VirtualScreenOptions = {},
  ) {
    this.emulateScroll = options.emulateScroll ?? false;
    this.cells = this.blank();
  }

  private blank(): string[][] {
    return Array.from({ length: this.rows }, () => Array<string>(this.columns).fill(" "));
  }

  resize(columns: number, rows: number): void {
    if (this.emulateScroll) {
      // Reales Terminal: Inhalt bleibt, wird links oben angezeigt und gecroppt/aufgefüllt.
      const next = Array.from({ length: rows }, (_, index) => {
        const old = this.cells[index] ?? [];
        const line = old.slice(0, columns);
        while (line.length < columns) line.push(" ");
        return line;
      });
      this.cells = next;
    } else {
      this.cells = this.blank();
    }
    this.columns = columns;
    this.rows = rows;
    this.row = 0;
    this.col = 0;
  }

  clear(): void {
    this.cells = this.blank();
    this.row = 0;
    this.col = 0;
  }

  /** Eine Zeile als Text (rechts mit Leerzeichen aufgefüllt). */
  line(index: number): string {
    return (this.cells[index] ?? []).join("");
  }

  get lines(): string[] {
    return this.cells.map((_, index) => this.line(index));
  }

  /** Vollständiger sichtbarer Text. */
  get text(): string {
    return this.lines.join("\n");
  }

  /** Eine Zeile nach oben schieben (unterste Zeile wird leer). */
  private scrollUp(): void {
    this.scrolls++;
    this.cells.shift();
    this.cells.push(Array<string>(this.columns).fill(" "));
  }

  /** Zeilenwechsel am unteren Rand: echtes Terminal scrollt, der Testbuffer klemmt. */
  private newline(): void {
    if (this.row >= this.rows - 1) {
      if (this.emulateScroll) this.scrollUp();
      return;
    }
    this.row++;
  }

  private writeChar(char: string): void {
    if (this.col >= this.columns) {
      this.overflow++;
      if (!this.emulateScroll) return;
      this.col = 0;
      this.newline();
    }
    if (this.row < 0 || this.row >= this.rows) return;
    if (this.col >= 0) this.cells[this.row][this.col] = char;
    this.col++;
  }

  resetOverflow(): void {
    this.overflow = 0;
  }

  feed(chunk: string): void {
    let index = 0;
    while (index < chunk.length) {
      const char = chunk[index];
      if (char === "\x1b") {
        const next = chunk[index + 1];
        if (next === "[") {
          // CSI: Parameter bis zum Finalbyte @-~
          let end = index + 2;
          while (end < chunk.length && !/[@-~]/.test(chunk[end])) end++;
          const final = chunk[end] ?? "";
          const params = chunk.slice(index + 2, end);
          this.applyCsi(params, final);
          index = end + 1;
          continue;
        }
        if (next === "]") {
          // OSC bis BEL oder ST
          let end = index + 2;
          while (end < chunk.length && chunk[end] !== "\x07" && !(chunk[end] === "\x1b" && chunk[end + 1] === "\\")) end++;
          index = chunk[end] === "\x07" ? end + 1 : end + 2;
          continue;
        }
        index += 2;
        continue;
      }
      if (char === "\r") {
        this.col = 0;
      } else if (char === "\n") {
        if (this.emulateScroll) this.col = 0;
        this.newline();
      } else if (char === "\b") {
        this.col = Math.max(0, this.col - 1);
      } else if (char >= " ") {
        this.writeChar(char);
      }
      index++;
    }
  }

  private applyCsi(params: string, final: string): void {
    const numbers = params
      .replace(/^[?>=!]/, "")
      .split(";")
      .filter((part) => part.length > 0)
      .map(Number);
    const first = numbers[0] ?? 1;
    const second = numbers[1] ?? 1;
    switch (final) {
      case "H":
      case "f":
        this.row = Math.max(0, Math.min(this.rows - 1, first - 1));
        this.col = Math.max(0, Math.min(this.columns - 1, second - 1));
        break;
      case "J":
        // 2J = ganzer Screen, 3J = inkl. Scrollback
        if (first === 2 || first === 3) this.clear();
        break;
      case "K": {
        // Bis Zeilenende leeren
        const row = this.cells[this.row];
        if (row) for (let c = this.col; c < this.columns; c++) row[c] = " ";
        break;
      }
      case "A":
        this.row = Math.max(0, this.row - first);
        break;
      case "B":
        this.row = Math.min(this.rows - 1, this.row + first);
        break;
      case "C":
        this.col = Math.min(this.columns - 1, this.col + first);
        break;
      case "D":
        this.col = Math.max(0, this.col - first);
        break;
      default:
        // SGR (m), Modus (?…h/l), Synchronized Output (?2026h/l) u. a. ignorieren.
        break;
    }
  }
}
