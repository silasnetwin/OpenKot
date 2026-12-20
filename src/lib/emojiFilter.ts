/**
 * Leichter Streaming-Emoji-Filter für Modell-Antworten (Zero-Emoji-Policy
 * auch für LLM-Output). Er entfernt Unicode-Emojis – auch wenn ein
 * Surrogate-Pair über zwei Text-Chunks verteilt ankommt –, lässt die
 * geometrischen UI-Zeichen der TUI unangetastet und glättet doppelte
 * Leerzeichen, die durch das Entfernen entstehen.
 */

/**
 * Zeichen, die die TUI selbst als Gestaltungselemente nutzt (Rahmen, Marker,
 * Balken, Fortschritt) – sie werden niemals entfernt.
 */
const ALLOWED_UI = new Set(Array.from("▸•▪✓▲▼↓×█│╭╮╰╯─▀▄▁▃▆▰▱◆↑→←…·"));

/** Code-Point, der zu einer Emoji-Sequenz gehört (Joiner, Hautton, Flagge …). */
function isEmojiScalar(codePoint: number): boolean {
  // ZWJ, Variation Selectors und Keycap-Marker.
  if (codePoint === 0x200d || codePoint === 0xfe0f || codePoint === 0xfe0e || codePoint === 0x20e3) return true;
  // Hauttöne, Flaggen-Indikatoren, Tag-Zeichen (Subdivision-Flaggen).
  if (codePoint >= 0x1f3fb && codePoint <= 0x1f3ff) return true;
  if (codePoint >= 0x1f1e6 && codePoint <= 0x1f1ff) return true;
  if (codePoint >= 0xe0020 && codePoint <= 0xe007f) return true;
  return /\p{Emoji_Presentation}/u.test(String.fromCodePoint(codePoint));
}

/** Emojis entfernen und die dadurch entstandenen Leerzeichen glätten. */
export function sanitizeEmoji(text: string): string {
  let removed = false;
  const kept: string[] = [];
  // for…of läuft über Code-Points – Surrogate-Pairs bleiben ganz.
  for (const char of text) {
    if (ALLOWED_UI.has(char)) {
      kept.push(char);
      continue;
    }
    const codePoint = char.codePointAt(0) ?? 0;
    if (isEmojiScalar(codePoint)) {
      removed = true;
      continue;
    }
    kept.push(char);
  }
  if (!removed) return text;
  return kept
    .join("")
    .replace(/ {2,}/g, " ")
    .replace(/ +([,.;:!?])/g, "$1");
}

/**
 * Länge eines unvollständigen Endes, das der nächste Chunk fortsetzen könnte:
 * hohes Surrogate, ZWJ, Variation Selector oder Flaggen-Indikator.
 */
function holdLength(text: string): number {
  if (!text) return 0;
  const lastUnit = text.charCodeAt(text.length - 1);
  // Hohes Surrogate: das niedrige kommt vielleicht erst im nächsten Chunk.
  if (lastUnit >= 0xd800 && lastUnit <= 0xdbff) return 1;
  const lastCodePoint = text.codePointAt(text.length - 1) ?? 0;
  if (
    lastCodePoint === 0x200d ||
    lastCodePoint === 0xfe0f ||
    (lastCodePoint >= 0x1f1e6 && lastCodePoint <= 0x1f1ff)
  ) {
    return lastCodePoint > 0xffff ? 2 : 1;
  }
  return 0;
}

export interface EmojiStreamFilter {
  /** Nächsten Chunk filtern – unvollständige Sequenzen bleiben bis zum Folgechunk zurück. */
  push(chunk: string): string;
  /** Rest am Ende der Antwort ausgeben. */
  flush(): string;
}

export function createEmojiStreamFilter(): EmojiStreamFilter {
  let held = "";
  /** Letzte Ausgabe endete mit einem Leerzeichen? Dann kein doppeltes am Chunk-Anfang. */
  let pendingSpace = false;
  const settle = (raw: string): string => {
    const piece = sanitizeEmoji(raw);
    if (!piece) return "";
    let out = piece;
    if (pendingSpace && out.startsWith(" ")) out = out.replace(/^ +/, "");
    pendingSpace = / $/.test(out);
    return out;
  };
  return {
    push(chunk) {
      const text = held + chunk;
      const hold = holdLength(text);
      held = hold > 0 ? text.slice(text.length - hold) : "";
      return settle(hold > 0 ? text.slice(0, text.length - hold) : text);
    },
    flush() {
      const rest = held;
      held = "";
      const out = settle(rest);
      pendingSpace = false;
      return out;
    },
  };
}
