import { StringDecoder } from "node:string_decoder";

export type KeyName =
  | "char"
  | "paste"
  | "mouse"
  | "alt"
  | "enter"
  | "newline"
  | "escape"
  | "tab"
  | "backspace"
  | "delete"
  | "left"
  | "right"
  | "up"
  | "down"
  | "home"
  | "end"
  | "page-up"
  | "page-down"
  | "ctrl-a"
  | "ctrl-b"
  | "ctrl-d"
  | "ctrl-e"
  | "ctrl-f"
  | "ctrl-g"
  | "ctrl-h"
  | "ctrl-k"
  | "ctrl-l"
  | "ctrl-n"
  | "ctrl-p"
  | "ctrl-r"
  | "ctrl-s"
  | "ctrl-t"
  | "ctrl-u"
  | "ctrl-v"
  | "ctrl-w"
  | "ctrl-x"
  | "ctrl-y"
  | "ctrl-z"
  | "ctrl-c"
  | "ctrl-tab"
  | "ctrl-left"
  | "ctrl-right"
  | "ctrl-backspace"
  | "ctrl-delete"
  | "ctrl-page-up"
  | "ctrl-page-down"
  | "alt-up"
  | "alt-down"
  | "alt-left"
  | "alt-right"
  | "backtab"
  | "shift-left"
  | "shift-right"
  | "shift-up"
  | "shift-down"
  | "shift-home"
  | "shift-end"
  | "ctrl-shift-left"
  | "ctrl-shift-right"
  | "f1";

export interface MouseInfo {
  /** Roher Button-Code (0 = links, 64/65 = Wheel). */
  button: number;
  /** 1-basierte Spalte/Zeile wie vom Terminal gemeldet. */
  x: number;
  y: number;
  release: boolean;
}

export interface Key {
  name: KeyName;
  /** Bei "char": das Zeichen (Graphem-Cluster). Bei "paste": der eingefügte Text. Bei "alt": das Zeichen nach ESC. */
  text?: string;
  mouse?: MouseInfo;
}

const CTRL_NAMES: Record<string, KeyName> = {
  "\x01": "ctrl-a",
  "\x02": "ctrl-b",
  "\x03": "ctrl-c",
  "\x04": "ctrl-d",
  "\x05": "ctrl-e",
  "\x06": "ctrl-f",
  "\x07": "ctrl-g",
  "\x08": "ctrl-backspace",
  "\x0b": "ctrl-k",
  "\x0c": "ctrl-l",
  "\x0e": "ctrl-n",
  "\x10": "ctrl-p",
  "\x12": "ctrl-r",
  "\x13": "ctrl-s",
  "\x14": "ctrl-t",
  "\x15": "ctrl-u",
  "\x16": "ctrl-v",
  "\x17": "ctrl-w",
  "\x18": "ctrl-x",
  "\x19": "ctrl-y",
  "\x1a": "ctrl-z",
};

const CSI_KEYS: Record<string, KeyName> = {
  A: "up",
  B: "down",
  C: "right",
  D: "left",
  H: "home",
  F: "end",
  "1~": "home",
  "7~": "home",
  "4~": "end",
  "8~": "end",
  "3~": "delete",
  "5~": "page-up",
  "6~": "page-down",
  // Modifier-Varianten (Ctrl+Pfeil, Ctrl+Entf, Ctrl+Tab, Ctrl+PageUp/Down).
  "1;5C": "ctrl-right",
  "1;5D": "ctrl-left",
  "3;5~": "ctrl-delete",
  "5;5~": "ctrl-page-up",
  "6;5~": "ctrl-page-down",
  "9;5u": "ctrl-tab",
  "27;5;9~": "ctrl-tab",
  // Alt+Pfeil (Queue sortieren, Tab wechseln): Modifier 3.
  "1;3A": "alt-up",
  "1;3B": "alt-down",
  "1;3C": "alt-right",
  "1;3D": "alt-left",
  // Shift+Pfeil/Home/End (Modifier 2) für Text-Selektion in der Eingabe.
  "1;2A": "shift-up",
  "1;2B": "shift-down",
  "1;2C": "shift-right",
  "1;2D": "shift-left",
  "1;2H": "shift-home",
  "1;2F": "shift-end",
  "7;2~": "shift-home",
  "8;2~": "shift-end",
  // Ctrl+Shift+Pfeil (Modifier 6): wortweise markieren.
  "1;6C": "ctrl-shift-right",
  "1;6D": "ctrl-shift-left",
  // Shift+Tab (Rückwärts-Tab, kommt als ESC [ Z).
  Z: "backtab",
  // F1 als sicherer Alternativ-Trigger für die Befehlspalette.
  "11~": "f1",
  P: "f1",
};

const MOUSE_PATTERN = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/;

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/**
 * Nur reine Klicks (1000) + SGR-Koordinaten (1006). Motion-Tracking
 * (1002/1003) wird absichtlich NIE aktiviert: sonst flutet das Terminal die
 * TUI bei jeder Mausbewegung mit Events und demoliert die Latenz.
 */
const MOUSE_ON = "\x1b[?1000h\x1b[?1006h";
const MOUSE_OFF = "\x1b[?1000l\x1b[?1006l";

/** Verlässt den Alt-Screen, schaltet Maus & Bracketed Paste ab, zeigt den Cursor. */
const RESTORE_SEQUENCE = `${MOUSE_OFF}\x1b[?2004l\x1b[?25h\x1b[?1049l`;

/** Ist die Vollbild-TUI gerade im Alternate Screen? */
let altScreenActive = false;

/** Für den Console-Guard: schreibt die TUI gerade im Vollbild? */
export function isAltScreenActive(): boolean {
  return altScreenActive;
}

/**
 * Setzt das Terminal zuverlässig in den Normalzustand zurück – idempotent und
 * auch aus Signal-/Crash-Handlern aufrufbar. Schreibt nur, wenn die TUI den
 * Alt-Screen wirklich betreten hat (piped output bleibt sauber).
 */
export function restoreTerminal(): void {
  if (altScreenActive) {
    altScreenActive = false;
    try {
      process.stdout.write(RESTORE_SEQUENCE);
    } catch {
      // stdout kann beim Herunterfahren schon geschlossen sein.
    }
  }
  try {
    if (process.stdin.isTTY && process.stdin.isRaw) process.stdin.setRawMode(false);
  } catch {
    // Kein TTY / schon freigegeben.
  }
  try {
    process.stdin.pause();
  } catch {
    // stdin kann bereits beendet sein.
  }
}

/**
 * Globale Notfall-Handler: Ctrl+C (SIGINT), SIGTERM/SIGHUP, Crashes und
 * process.exit verlassen immer sauber den Alt-Screen – auch mitten in einem
 * Dialog. Gibt eine Funktion zum Abmelden zurück.
 */
export function installTerminalGuards(): () => void {
  const onExit = (): void => restoreTerminal();
  const onSignal = (signal: NodeJS.Signals) => (): void => {
    restoreTerminal();
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  const onCrash = (error: unknown): void => {
    restoreTerminal();
    console.error(error);
    process.exit(1);
  };
  const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
  const signalHandlers = signals.map((signal) => {
    const handler = onSignal(signal);
    process.on(signal, handler);
    return { signal, handler };
  });

  process.on("exit", onExit);
  process.on("uncaughtException", onCrash);

  return () => {
    process.off("exit", onExit);
    process.off("uncaughtException", onCrash);
    for (const { signal, handler } of signalHandlers) process.off(signal, handler);
  };
}

export interface ParsedKey {
  key: Key;
  /** Rest des Buffers nach dem Key. */
  rest: string;
}

/**
 * Mausrad-Richtung aus dem SGR-Button-Code: 1 = hoch, -1 = runter, 0 = kein Rad.
 * Bit 6 (64) markiert das Rad, das niederwertigste Bit die Richtung; Shift-,
 * Ctrl- und Alt-Bits (4/8/16) werden ignoriert.
 */
export function wheelDirection(button: number): 1 | -1 | 0 {
  if ((button & 64) === 0) return 0;
  return (button & 1) === 0 ? 1 : -1;
}

/**
 * Parst genau einen Key vom Anfang des Buffers – rein und ohne Terminal-Zustand.
 *
 * Die Eingabe ist bereits UTF-8-dekodiert (StringDecoder im Terminal):
 * mehrbytige Zeichen wie ä, ö, ü, ß oder € kommen als vollständige
 * Graphem-Cluster an und werden hier nie durch Byte- oder Alt-Masken
 * verstümmelt – sie landen unverändert als { name: "char", text } bzw.
 * im Paste-Text. null = Sequenz ist noch unvollständig (mehr Daten abwarten).
 */
export function parseKeySequence(input: string): ParsedKey | null {
  let buffer = input;
  while (buffer) {
    if (buffer.startsWith(PASTE_START)) {
      const end = buffer.indexOf(PASTE_END);
      if (end < 0) return null; // warten, bis die Einfügung komplett ist
      return {
        key: { name: "paste", text: buffer.slice(PASTE_START.length, end) },
        rest: buffer.slice(end + PASTE_END.length),
      };
    }

    // SGR-Maus (1006): \x1b[<button;x;yM/m – erst parsen, wenn sie komplett ist.
    if (buffer.startsWith("\x1b[<")) {
      const mouse = MOUSE_PATTERN.exec(buffer);
      if (!mouse) return null;
      return {
        key: {
          name: "mouse",
          mouse: {
            button: Number(mouse[1]),
            x: Number(mouse[2]),
            y: Number(mouse[3]),
            release: mouse[4] === "m",
          },
        },
        rest: buffer.slice(mouse[0].length),
      };
    }

    if (buffer[0] === "\x1b") {
      if (buffer.length === 1) return null; // entscheidet der Escape-Timer
      if (buffer[1] === "[") {
        const match = /^\x1b\[([0-9;?]*)([A-Za-z~])/.exec(buffer);
        if (!match) {
          // Unbekannte/abgeschnittene Sequenz: bei Überlänge verwerfen, sonst warten.
          if (buffer.length > 12) return { key: { name: "escape" }, rest: buffer.slice(2) };
          return null;
        }
        buffer = buffer.slice(match[0].length);
        const name = CSI_KEYS[`${match[1]}${match[2]}`];
        if (name) return { key: { name }, rest: buffer };
        continue; // unbekannte Sequenz still überspringen
      }
      if (buffer[1] === "O") {
        if (buffer.length < 3) return null;
        const name = CSI_KEYS[buffer[2]];
        buffer = buffer.slice(3);
        if (name) return { key: { name }, rest: buffer };
        continue;
      }
      // Alt+Zeichen (Alt+1 … Alt+9 wechselt Tabs): Zeichen mitliefern.
      const first = segmenter.segment(buffer.slice(1))[Symbol.iterator]().next().value as
        | { segment: string }
        | undefined;
      if (!first) return null;
      return { key: { name: "alt", text: first.segment }, rest: buffer.slice(1 + first.segment.length) };
    }

    const char = buffer[0];
    if (char === "\r") return { key: { name: "enter" }, rest: buffer.slice(1) };
    if (char === "\n") return { key: { name: "newline" }, rest: buffer.slice(1) };
    if (char === "\t") return { key: { name: "tab" }, rest: buffer.slice(1) };
    if (char === "\x7f") return { key: { name: "backspace" }, rest: buffer.slice(1) };
    const ctrl = CTRL_NAMES[char];
    if (ctrl) return { key: { name: ctrl }, rest: buffer.slice(1) };

    // Ein ganzes Graphem-Cluster (Umlaut, Emoji …) einsammeln – nie ein halbes Zeichen.
    const first = segmenter.segment(buffer)[Symbol.iterator]().next().value as
      | { segment: string }
      | undefined;
    if (!first) return null;
    return { key: { name: "char", text: first.segment }, rest: buffer.slice(first.segment.length) };
  }
  return null;
}

/**
 * Rohes Terminal: Alternate Screen, Raw Mode, Tastatur-Parsing.
 * Liefert Keys als AsyncIterator – Escape-Sequenzen werden aus chunks zusammengesetzt.
 */
export class Terminal {
  private decoder = new StringDecoder("utf8");
  private buffer = "";
  private queue: Key[] = [];
  private waiters: Array<(key: Key | null) => void> = [];
  private escapeTimer: NodeJS.Timeout | null = null;
  private entered = false;
  private closed = false;
  private readonly resizeHandlers = new Set<() => void>();
  private lastSize = { columns: 80, rows: 24 };

  constructor() {
    process.stdin.on("data", this.onData);
    process.stdout.on("resize", this.onResize);
  }

  private onResize = (): void => {
    for (const handler of this.resizeHandlers) handler();
  };

  private onData = (chunk: Buffer | string): void => {
    // Während clack-Prompts (suspend) gehört die Tastatur dem Prompt, nicht uns.
    if (this.closed || !this.entered) return;
    if (this.escapeTimer) {
      clearTimeout(this.escapeTimer);
      this.escapeTimer = null;
    }
    // UTF-8 immer über den StringDecoder: mehrbytige Zeichen (ä, ö, ü, ß, €)
    // können so nie zwischen zwei Chunks in der Mitte zerrissen werden.
    // Falls stdin doch einmal im String-Modus ist, den String direkt übernehmen.
    this.buffer += typeof chunk === "string" ? chunk : this.decoder.write(chunk);

    let key: Key | null;
    while ((key = this.parseOne())) this.emit(key);

    // Ein einzelnes ESC könnte ein einsamer Escape-Druck sein – kurz warten, ob noch was kommt.
    if (this.buffer === "\x1b") {
      this.escapeTimer = setTimeout(() => {
        this.escapeTimer = null;
        if (this.buffer === "\x1b") {
          this.buffer = "";
          this.emit({ name: "escape" });
        }
      }, 60);
    }
  };

  private take(count: number): string {
    const value = this.buffer.slice(0, count);
    this.buffer = this.buffer.slice(count);
    return value;
  }

  /** Entnimmt genau einen Key vom Anfang des Buffers – null, wenn mehr Daten nötig sind. */
  private parseOne(): Key | null {
    const parsed = parseKeySequence(this.buffer);
    if (!parsed) return null;
    this.buffer = parsed.rest;
    return parsed.key;
  }

  private emit(key: Key): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter(key);
    else this.queue.push(key);
  }

  enter(): void {
    if (this.entered) return;
    this.closed = false;
    this.resume();
  }

  /** Alt-Screen + Raw Mode verlassen, ohne den Key-Stream zu beenden (für clack-Prompts). */
  suspend(): void {
    if (!this.entered) return;
    this.entered = false;
    altScreenActive = false;
    process.stdout.write(RESTORE_SEQUENCE);
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
  }

  /** Nach suspend() wieder in die Vollbild-TUI zurückkehren. */
  resume(): void {
    if (this.entered || this.closed) return;
    this.entered = true;
    altScreenActive = true;
    process.stdout.write(`\x1b[?1049h\x1b[2J\x1b[H\x1b[?25l\x1b[?2004h${MOUSE_ON}`);
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(true);
      process.stdin.resume();
    }
    this.lastSize = this.size();
  }

  leave(): void {
    this.suspend();
    if (this.closed) return;
    this.closed = true;
    if (this.escapeTimer) {
      clearTimeout(this.escapeTimer);
      this.escapeTimer = null;
    }
    for (const waiter of this.waiters.splice(0)) waiter(null);
  }

  dispose(): void {
    this.leave();
    process.stdin.off("data", this.onData);
    process.stdout.off("resize", this.onResize);
    // Kein Tastatur-Input mehr nach dem TUI-Ende (Guards räumen zusätzlich auf).
    try {
      process.stdin.pause();
    } catch {
      // stdin kann bereits beendet sein.
    }
  }

  size(): { columns: number; rows: number } {
    const columns = process.stdout.columns && process.stdout.columns > 0 ? process.stdout.columns : 80;
    const rows = process.stdout.rows && process.stdout.rows > 0 ? process.stdout.rows : 24;
    return { columns, rows };
  }

  /** Hat sich die Größe seit dem letzten Aufruf geändert? */
  takeResized(): boolean {
    const size = this.size();
    const changed = size.columns !== this.lastSize.columns || size.rows !== this.lastSize.rows;
    this.lastSize = size;
    return changed;
  }

  onResizeEvent(handler: () => void): () => void {
    this.resizeHandlers.add(handler);
    return () => this.resizeHandlers.delete(handler);
  }

  nextKey(): Promise<Key | null> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    if (this.closed) return Promise.resolve(null);
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  [Symbol.asyncIterator](): AsyncIterator<Key> {
    return {
      next: async (): Promise<IteratorResult<Key>> => {
        const key = await this.nextKey();
        return key ? { done: false, value: key } : { done: true, value: undefined as never };
      },
    };
  }
}
