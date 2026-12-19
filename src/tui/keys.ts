/**
 * Tastatur-/Maus-Parser des Terminals: SGR-Maus, CSI-/SS3-Sequenzen,
 * Steuerzeichen und Graphem-Cluster – rein und ohne Terminal-Zustand.
 * Dazu der inkrementelle Puffer für in Chunks zerrissene Sequenzen.
 */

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
/** X10-Maus (ältere Terminals): \x1b[M + 3 Bytes, jeweils Wert + 32. */
const X10_MOUSE_PATTERN = /^\x1b\[M([\x20-\x7e])([\x20-\x7e])([\x20-\x7e])/;
/**
 * Verwaister SGR-Maus-Rest (z. B. "[64;22;43M"), wenn der ESC-Teil in einem
 * früheren Chunk verloren ging – Terminal-Rauschen, niemals Text.
 */
const ORPHAN_MOUSE_PATTERN = /^\[\<?\d+;\d+;\d+[Mm]/;
/** Möglicher Anfang eines solchen Rests: kurz auf die Fortsetzung warten. */
const PARTIAL_MOUSE_TAIL = /^\[\<?\d+(;\d+){0,2}$/;

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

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
    // Verwaister SGR-Maus-Rest (ESC ging im Vorchunk verloren): still schlucken.
    const orphan = ORPHAN_MOUSE_PATTERN.exec(buffer);
    if (orphan) {
      buffer = buffer.slice(orphan[0].length);
      continue;
    }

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

    // X10-Maus (Fallback): \x1b[M + Button/X/Y als Byte+32. Das Rad nutzt
    // dieselben Button-Codes 64/65 wie SGR – wheelDirection greift also auch hier.
    if (buffer.startsWith("\x1b[M")) {
      const x10 = X10_MOUSE_PATTERN.exec(buffer);
      if (!x10) return null; // Chunk unvollständig – warten, nie als Text ausgeben
      const button = x10[1].charCodeAt(0) - 32;
      return {
        key: {
          name: "mouse",
          mouse: {
            button,
            x: x10[2].charCodeAt(0) - 32,
            y: x10[3].charCodeAt(0) - 32,
            release: (button & 3) === 3 && (button & 64) === 0,
          },
        },
        rest: buffer.slice(x10[0].length),
      };
    }

    if (buffer[0] === "\x1b") {
      if (buffer.length === 1) return null; // entscheidet der Escape-Timer
      if (buffer[1] === "[") {
        // Volle CSI-Grammatik: Parameter, Intermediate und Finalbyte (@-~).
        // So werden auch Windows-Terminal-Sequenzen wie \x1b[38;0;65;1;..._
        // oder CSI-u (\x1b[65;1u) komplett geschluckt statt als Text zu enden.
        const match = /^\x1b\[([0-9;:?<=>]*)([ -/]*)([@-~])/.exec(buffer);
        if (!match) {
          // Abgeschnittene Sequenz: warten. Bei Überlänge ohne Finalbyte
          // komplett verwerfen – niemals den Rest als Text ausgeben.
          if (buffer.length > 64) return { key: { name: "escape" }, rest: "" };
          return null;
        }
        buffer = buffer.slice(match[0].length);
        const name = CSI_KEYS[`${match[1]}${match[3]}`];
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
 * Inkrementeller Key-Puffer: hält unvollständige Sequenzen am Chunk-Ende
 * zurück, bis der Rest da ist. So wird eine mitten im \x1b[...-Stream
 * zerrissene Mausrad-Salve nie teilweise als Text interpretiert.
 */
export interface KeyStreamBatch {
  /** Wird vor dem Parsen eines stdin-Chunks gerufen (Batch beginnt). */
  onBatchStart?: () => void;
  /** Wird nach dem Parsen gerufen – hier genau ein Render anstoßen, nicht pro Key. */
  onBatchEnd?: (keys: Key[]) => void;
}

export class KeyStream {
  private buffer = "";
  /** Nach einem alleinigen/verworfenen ESC: nächster Chunk könnte der Rest sein. */
  private afterEscape = false;
  private batching = false;

  constructor(private readonly batch: KeyStreamBatch = {}) {}

  /** Wird gerade ein stdin-Chunk geparst? Dann keine Zwischen-Renders. */
  get isBatching(): boolean {
    return this.batching;
  }

  /** Noch nicht entschiedener Rest (wartet auf den nächsten Chunk oder Timeout). */
  get pending(): string {
    return this.buffer;
  }

  /** Füttert den nächsten dekodierten Chunk und liefert alle fertigen Keys. */
  feed(chunk: string): Key[] {
    // Kam der Rest einer abgebrochenen Sequenz? Dann als Sequenz rekonstruieren –
    // nie als Text tippen. Nur CSI-artige Fortsetzungen (Zahl, <, ?, ;) zählen.
    if (this.afterEscape) {
      this.afterEscape = false;
      if (/^\[[\d;:?<=>]/.test(chunk)) chunk = `\x1b${chunk}`;
    }
    this.buffer += chunk;
    this.batching = true;
    this.batch.onBatchStart?.();
    let keys: Key[] = [];
    try {
      keys = this.drain(true);
    } finally {
      this.batching = false;
    }
    this.batch.onBatchEnd?.(keys);
    return keys;
  }

  /**
   * Timeout ohne neue Daten: alleiniges Esc ausliefern, kaputte Steuer-
   * sequenz verwerfen, gehaltenen Maus-Rest als normalen Text freigeben.
   */
  expire(): Key[] {
    if (this.buffer === "\x1b") {
      this.buffer = "";
      this.afterEscape = true;
      return [{ name: "escape" }];
    }
    if (this.buffer.startsWith("\x1b")) {
      this.buffer = "";
      this.afterEscape = true;
      return [];
    }
    return this.drain(false);
  }

  private drain(hold: boolean): Key[] {
    const keys: Key[] = [];
    for (;;) {
      // Möglicher verwaister Maus-Rest: kurz auf die Fortsetzung warten,
      // statt "[64;22" als Text zu tippen.
      if (hold && PARTIAL_MOUSE_TAIL.test(this.buffer)) break;
      // Vollständiger Rest ohne ESC: direkt aus dem Puffer entfernen, damit
      // nichts davon als Text übrig bleibt.
      const orphan = ORPHAN_MOUSE_PATTERN.exec(this.buffer);
      if (orphan) {
        this.buffer = this.buffer.slice(orphan[0].length);
        continue;
      }
      const parsed = parseKeySequence(this.buffer);
      if (!parsed) break;
      this.buffer = parsed.rest;
      keys.push(parsed.key);
    }
    return keys;
  }
}
