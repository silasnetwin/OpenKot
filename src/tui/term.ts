import { StringDecoder } from "node:string_decoder";
import { KeyStream, type Key } from "./keys.js";

// Öffentliche Fassade bleibt term.js: Parser und Typen kommen aus keys.ts.
export { KeyStream, parseKeySequence, wheelDirection } from "./keys.js";
export type { Key, KeyName, MouseInfo, ParsedKey } from "./keys.js";

/**
 * Nur reine Klicks (1000) + SGR-Koordinaten (1006). Motion-Tracking
 * (1002/1003) wird dauerhaft nie aktiviert: sonst flutet das Terminal die
 * TUI bei jeder Mausbewegung mit Events und demoliert die Latenz.
 */
const MOUSE_ON = "\x1b[?1000h\x1b[?1006h";

/**
 * Vollständiger Terminal-Restore: Maus (inkl. Motion), Bracketed Paste, Cursor
 * und Alternate Screen. Reihenfolge ist bewusst idempotent – mehrfaches Senden
 * ist harmlos, fehlendes Zurücksetzen kostet dagegen einen zweiten Ctrl+C.
 */
const RESTORE_SEQUENCE =
  "\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1006l\x1b[?2004l\x1b[?25h\x1b[?1049l";

/** Wartezeit für echtes alleiniges Esc – großzügig genug für geteilte Chunks. */
const ESCAPE_TIMEOUT_MS = 45;
/** Sicherheitsnetz für unvollständige CSI-/SS3-Sequenzen – nie ewig puffern. */
const SEQUENCE_TIMEOUT_MS = 100;
/** Hält einen möglichen verwaisten SGR-Maus-Rest kurz zurück. */
const MOUSE_TAIL_TIMEOUT_MS = 15;

/** Ist die Vollbild-TUI gerade im Alternate Screen? */
let altScreenActive = false;

export interface TerminalSize {
  columns: number;
  rows: number;
}

/**
 * Aktive Größenabfrage des Terminals. Windows Terminal / ConPTY meldet das
 * Maximieren oder Ziehen am Fensterrand oft gar nicht (oder erst nach der
 * Fenster-Animation) über ein `resize`-Event – `process.stdout.columns/rows`
 * bleiben dann auf dem alten Stand hängen. `getWindowSize()` fragt die echte
 * Win32-Konsole bei jedem Aufruf frisch ab und ist deshalb die primäre Quelle;
 * ohne TTY (Tests, Pipe) fällt alles auf columns/rows bzw. 80x24 zurück.
 */
export function readTerminalSize(stream: NodeJS.WriteStream = process.stdout): TerminalSize {
  let columns = 0;
  let rows = 0;
  try {
    const measured = stream.getWindowSize?.();
    if (Array.isArray(measured) && measured.length >= 2) {
      columns = Number(measured[0]);
      rows = Number(measured[1]);
    }
  } catch {
    // Konsole kann während des Resizes kurz nicht abfragbar sein – Fallback unten.
  }
  if (!(columns > 0) || !(rows > 0)) {
    columns = stream.columns ?? 0;
    rows = stream.rows ?? 0;
  }
  return {
    columns: Number.isFinite(columns) && columns > 0 ? Math.floor(columns) : 80,
    rows: Number.isFinite(rows) && rows > 0 ? Math.floor(rows) : 24,
  };
}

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
  // Raw Mode zuerst verlassen, dann die Steuersequenzen ausgeben.
  try {
    if (process.stdin.isTTY && process.stdin.isRaw) process.stdin.setRawMode(false);
  } catch {
    // Kein TTY / schon freigegeben.
  }
  if (altScreenActive) {
    altScreenActive = false;
    try {
      process.stdout.write(RESTORE_SEQUENCE);
    } catch {
      // stdout kann beim Herunterfahren schon geschlossen sein.
    }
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

/**
 * Rohes Terminal: Alternate Screen, Raw Mode, Tastatur-Parsing.
 * Liefert Keys als AsyncIterator – Escape-Sequenzen werden aus chunks zusammengesetzt.
 */
export class Terminal {
  private decoder = new StringDecoder("utf8");
  /** Puffert in Chunks zerrissene Escape-/Maus-Sequenzen. */
  private stream = new KeyStream();
  private queue: Key[] = [];
  private waiters: Array<(key: Key | null) => void> = [];
  private escapeTimer: NodeJS.Timeout | null = null;
  /** Motion-Meldungen sind nur während eines Thumb-Zugs aktiv. */
  private mouseMotion = false;
  private entered = false;
  private closed = false;
  private readonly resizeHandlers = new Set<() => void>();
  private lastSize = { columns: 80, rows: 24 };

  constructor() {
    process.stdin.on("data", this.onData);
    process.stdout.on("resize", this.onResize);
  }

  private onResize = (): void => {
    // Ein Resize kann Alt-Screen, Maus-Tracking und Raw Mode zurücksetzen –
    // erst wiederherstellen, dann das Layout neu rechnen lassen.
    this.ensureTerminalMode();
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
    const text = typeof chunk === "string" ? chunk : this.decoder.write(chunk);
    for (const key of this.stream.feed(text)) this.emit(key);
    this.schedulePending();
  };

  /**
   * Unvollständigen Rest am Chunk-Ende kurz halten: alleiniges Esc wird nach
   * 15 ms ausgeliefert, eine hängende CSI-Sequenz nach 100 ms verworfen und
   * ein möglicher Maus-Rest nach 15 ms als Text freigegeben.
   */
  private schedulePending(): void {
    const pending = this.stream.pending;
    if (!pending) return;
    const delay =
      pending === "\x1b"
        ? ESCAPE_TIMEOUT_MS
        : pending.startsWith("\x1b")
          ? SEQUENCE_TIMEOUT_MS
          : MOUSE_TAIL_TIMEOUT_MS;
    this.escapeTimer = setTimeout(() => {
      this.escapeTimer = null;
      for (const key of this.stream.expire()) this.emit(key);
    }, delay);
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
    this.mouseMotion = false;
    altScreenActive = false;
    // Erst Raw Mode aus, dann die Steuersequenzen – die Shell übernimmt sofort.
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.stdout.write(RESTORE_SEQUENCE);
  }

  /** Nach suspend() wieder in die Vollbild-TUI zurückkehren. */
  resume(): void {
    if (this.entered || this.closed) return;
    this.entered = true;
    altScreenActive = true;
    // Alt-Screen hart erzwingen, bevor irgendetwas anderes gezeichnet wird:
    // sonst bleibt unter cmd.exe/pwsh die Shell-Prompt-Zeile stehen.
    process.stdout.write(`\x1b[?1049h\x1b[?25l\x1b[2J\x1b[H\x1b[?2004h${MOUSE_ON}`);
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
    if (this.escapeTimer) {
      clearTimeout(this.escapeTimer);
      this.escapeTimer = null;
    }
    this.leave();
    process.stdin.off("data", this.onData);
    process.stdout.off("resize", this.onResize);
    // Nach dem TUI-Ende nichts mehr lesen und den Raw Mode sicher verlassen.
    try {
      if (process.stdin.isTTY && process.stdin.isRaw) process.stdin.setRawMode(false);
      process.stdin.pause();
    } catch {
      // stdin kann bereits beendet sein.
    }
  }

  size(): { columns: number; rows: number } {
    return readTerminalSize(process.stdout);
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

  /**
   * Maus-Tracking erneut aktivieren, falls ein Kindprozess, ein Prompt oder
   * ein Terminal-Reset es abgeschaltet hat. Idempotent – bereits aktive Modi
   * ignoriert das Terminal.
   */
  ensureMouseTracking(): void {
    if (!this.entered || this.closed) return;
    process.stdout.write(MOUSE_ON);
  }

  /**
   * Kompletten TUI-Modus wiederherstellen: Alt-Screen, Maus-Tracking, ggf.
   * laufende Motion-Meldungen (Thumb-Zug) und Raw Mode. Nach jedem externen
   * Kindprozess und jedem Resize aufrufen – Subprozesse (cmd.exe, Editor,
   * Installer) dürfen der TUI das Terminal nicht dauerhaft wegnehmen.
   * Idempotent: bereits aktive Modi ignoriert das Terminal.
   */
  ensureTerminalMode(): void {
    if (!this.entered || this.closed) return;
    try {
      if (process.stdin.isTTY && !process.stdin.isRaw) process.stdin.setRawMode(true);
    } catch {
      // Kein TTY / Raw Mode nicht verfügbar – Anzeige trotzdem härten.
    }
    // 1002 nur, solange wirklich ein Thumb-Zug läuft: dauerhaftes Motion-
    // Tracking würde die TUI mit Events fluten. Cursor wieder verstecken –
    // Subprozesse zeigen ihn gern am Prompt-Ende.
    process.stdout.write(`\x1b[?1049h\x1b[?25l${MOUSE_ON}${this.mouseMotion ? "\x1b[?1002h" : ""}`);
  }

  /**
   * Maus-Bewegungsmeldungen (1002) nur während eines Thumb-Zugs an-/ausschalten.
   * Dauerhaft bleiben sie aus – sonst flutet jede Mausbewegung die TUI.
   */
  setMouseMotion(on: boolean): void {
    if (this.mouseMotion === on) return;
    this.mouseMotion = on;
    process.stdout.write(on ? "\x1b[?1002h" : "\x1b[?1002l");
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
