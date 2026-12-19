import stringWidth from "string-width";

/**
 * Kleine ANSI-Helfer: Breite, Kürzen, Auffüllen und Umbrechen von Text,
 * der Escape-Sequenzen enthalten darf. Emojis werden per Intl.Segmenter
 * als Graphem-Cluster behandelt und mit string-width korrekt gezählt.
 */

const ANSI_PATTERN = /^\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\)|[@-_])/;
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

interface Token {
  ansi: boolean;
  value: string;
}

function* tokenize(input: string): Generator<Token> {
  let index = 0;
  while (index < input.length) {
    if (input[index] === "\x1b") {
      const match = ANSI_PATTERN.exec(input.slice(index));
      if (match) {
        yield { ansi: true, value: match[0] };
        index += match[0].length;
        continue;
      }
    }
    const rest = input.slice(index);
    const first = segmenter.segment(rest)[Symbol.iterator]().next().value as { segment: string };
    yield { ansi: false, value: first.segment };
    index += first.segment.length;
  }
}

export function stripAnsi(text: string): string {
  let out = "";
  for (const token of tokenize(text)) if (!token.ansi) out += token.value;
  return out;
}

export function visibleWidth(text: string): number {
  return stringWidth(stripAnsi(text));
}

/** Kürzt auf maxWidth sichtbare Spalten – ANSI-Styles bleiben heil (inkl. Reset). */
export function truncateAnsi(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  let out = "";
  let width = 0;
  let sawAnsi = false;
  for (const token of tokenize(text)) {
    if (token.ansi) {
      sawAnsi = true;
      out += token.value;
      continue;
    }
    const tokenWidth = stringWidth(token.value);
    if (width + tokenWidth > maxWidth) return `${out}\x1b[0m`;
    out += token.value;
    width += tokenWidth;
  }
  return sawAnsi ? `${out}\x1b[0m` : out;
}

/** Füllt rechts mit Leerzeichen auf (oder kürzt, wenn der Text zu breit ist). */
export function padAnsi(text: string, width: number): string {
  const current = visibleWidth(text);
  if (current > width) return truncateAnsi(text, width);
  return text + " ".repeat(width - current);
}

/**
 * Schneidet einen ANSI-String auf die sichtbaren Spalten [start, end) zu.
 * Wird genutzt, um Overlays deckend über bestehende Zeilen zu legen.
 */
export function sliceAnsi(text: string, start: number, end: number): string {
  if (end <= start) return "";
  let active = "";
  let out = "";
  let emitted = false;
  let column = 0;
  for (const token of tokenize(text)) {
    if (token.ansi) {
      if (token.value === "\x1b[0m" || token.value === "\x1b[m") active = "";
      else if (/^\x1b\[[0-9;]*m$/.test(token.value)) active += token.value;
      // SGR-Wechsel innerhalb des Ausschnitts erhalten – sonst verliert der
      // rechte Rand des Overlays seine Farben und der Rahmen wirkt zerrissen.
      if (emitted && column < end) out += token.value;
      continue;
    }
    const tokenWidth = stringWidth(token.value);
    const tokenStart = column;
    const tokenEnd = column + tokenWidth;
    column = tokenEnd;
    if (tokenEnd <= start || tokenStart >= end) continue;
    if (!emitted) {
      out += active;
      emitted = true;
    }
    if (tokenStart >= start && tokenEnd <= end) {
      out += token.value;
    } else {
      // Breites Graphem wird angeschnitten: die sichtbare Spanne als Leerzeichen halten.
      out += " ".repeat(Math.max(0, Math.min(end, tokenEnd) - Math.max(start, tokenStart)));
    }
  }
  return emitted ? `${out}\x1b[0m` : "";
}

/** Baut die zuletzt aktive SGR-Sequenz nach, damit Umbrüche die Farbe behalten. */
function activeSgr(history: string): string {
  let active = "";
  for (const token of tokenize(history)) {
    if (!token.ansi) continue;
    if (token.value === "\x1b[0m" || token.value === "\x1b[m") active = "";
    else if (/^\x1b\[[0-9;]*m$/.test(token.value)) active += token.value;
  }
  return active;
}

/**
 * Bricht Text (inkl. ANSI) an Wortgrenzen auf width Spalten um. Wörter, die
 * allein breiter als die Zeile sind, werden hart getrennt. Explizite \n
 * bleiben erhalten.
 */
export function wrapAnsi(text: string, width: number): string[] {
  const max = Math.max(1, width);
  const lines: string[] = [];

  for (const rawLine of text.split("\n")) {
    const line = rawLine.replace(/\t/g, "    ");
    if (!line) {
      lines.push("");
      continue;
    }
    let current = "";
    let currentWidth = 0;
    let sgrHistory = "";

    const flush = () => {
      lines.push(currentWidth > 0 || current ? `${current}\x1b[0m` : "");
      current = activeSgr(sgrHistory);
      currentWidth = 0;
    };

    /**
     * Bricht an der letzten Wortgrenze statt mitten im Wort. false = es gibt
     * keine sinnvolle Lücke (dann hart trennen).
     */
    const breakAtSpace = (): boolean => {
      const index = current.lastIndexOf(" ");
      if (index <= 0) return false;
      const head = current.slice(0, index);
      if (visibleWidth(head) === 0) return false;
      const tail = current.slice(index + 1);
      lines.push(`${head}\x1b[0m`);
      current = `${activeSgr(sgrHistory)}${tail}`;
      currentWidth = visibleWidth(current);
      return true;
    };

    for (const token of tokenize(line)) {
      if (token.ansi) {
        sgrHistory += token.value;
        current += token.value;
        continue;
      }
      const tokenWidth = stringWidth(token.value);
      if (currentWidth > 0 && currentWidth + tokenWidth > max) {
        if (!breakAtSpace()) flush();
      }
      current += token.value;
      currentWidth += tokenWidth;
    }
    lines.push(current);
  }
  return lines;
}
