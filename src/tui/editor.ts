/**
 * Testbare Bausteine für den mehrzeiligen Prompt-Editor:
 * Wortgrenzen, Zeilengrenzen und vertikale Cursor-Bewegung.
 */

import stringWidth from "string-width";

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function isWordChar(char: string): boolean {
  return /[\p{L}\p{N}_]/u.test(char);
}

/** Anfang der Zeile, in der index liegt. */
export function lineStart(value: string, index: number): number {
  return value.lastIndexOf("\n", index - 1) + 1;
}

/** Ende der Zeile (Position des \n oder Länge). */
export function lineEnd(value: string, index: number): number {
  const next = value.indexOf("\n", index);
  return next === -1 ? value.length : next;
}

/** Anfang des Wortes vor index (Ctrl+Left / Ctrl+Backspace). */
export function previousWordBoundary(value: string, index: number): number {
  let i = index;
  while (i > 0 && !isWordChar(value[i - 1])) i--;
  while (i > 0 && isWordChar(value[i - 1])) i--;
  return i;
}

/** Ende des Wortes ab index (Ctrl+Right / Ctrl+Delete). */
export function nextWordBoundary(value: string, index: number): number {
  let i = index;
  while (i < value.length && !isWordChar(value[i])) i++;
  while (i < value.length && isWordChar(value[i])) i++;
  return i;
}

/**
 * Shift-Bewegung: Cursor zum Ziel, Anker bleibt am Startpunkt der Auswahl.
 * Ohne bestehende Auswahl wird der aktuelle Cursor zum Anker.
 */
export function extendSelection(
  cursor: number,
  anchor: number | null,
  target: number,
): { cursor: number; anchor: number } {
  return { cursor: Math.max(0, target), anchor: anchor ?? cursor };
}

/**
 * Cursor eine Zeile hoch (-1) oder runter (1), Spalte bleibt erhalten.
 * null, wenn es keine weitere Zeile gibt – dann darf die History übernehmen.
 */
export function verticalTarget(value: string, index: number, direction: -1 | 1): number | null {
  if (direction === -1) {
    const start = lineStart(value, index);
    if (start === 0) return null;
    const column = index - start;
    const previousStart = lineStart(value, start - 1);
    return Math.min(previousStart + column, start - 1);
  }
  const end = lineEnd(value, index);
  if (end >= value.length) return null;
  const column = index - lineStart(value, index);
  const nextStart = end + 1;
  return Math.min(nextStart + column, lineEnd(value, nextStart));
}

/** Eine visuelle Zeile der Eingabe: harter \n oder Umbruch an der Innenbreite. */
export interface VisualLine {
  text: string;
  start: number;
  end: number;
}

/**
 * Bricht einen Abschnitt (ohne \n) an Wortgrenzen auf höchstens max Zellen um.
 * Wörter bleiben ganz; nur ein einzelnes Wort, das breiter als die Zeile ist,
 * wird hart getrennt. Das Leerzeichen am Umbruch bleibt am Zeilenende.
 */
function wrapParagraph(
  value: string,
  start: number,
  end: number,
  max: number,
): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  let lineStart = start;
  while (lineStart < end) {
    let width = 0;
    let breakAt = -1;
    let hardAt = -1;
    for (const part of segmenter.segment(value.slice(lineStart, end))) {
      const index = lineStart + part.index;
      const cellWidth = stringWidth(part.segment);
      if (width > 0 && width + cellWidth > max) {
        hardAt = index;
        break;
      }
      width += cellWidth;
      if (part.segment === " ") breakAt = index + 1;
    }
    if (hardAt === -1) {
      // Rest passt komplett.
      spans.push({ start: lineStart, end });
      break;
    }
    if (breakAt > lineStart) {
      // An der letzten Wortgrenze umbrechen.
      spans.push({ start: lineStart, end: breakAt });
      lineStart = breakAt;
    } else if (value[hardAt] === " ") {
      // Genau auf einem Leerzeichen umgebrochen: nicht in die nächste Zeile ziehen.
      spans.push({ start: lineStart, end: hardAt });
      lineStart = hardAt + 1;
    } else {
      // Einzelnes überlanges Wort: hart trennen.
      spans.push({ start: lineStart, end: hardAt });
      lineStart = hardAt;
    }
  }
  if (spans.length === 0) spans.push({ start, end });
  return spans;
}

/**
 * Visuelle Zeilen eines Textes bei gegebener Breite – exakt wie die
 * Eingabebox rendert: explizite \n bleiben, lange Zeilen brechen bevorzugt
 * an Wortgrenzen (nur überlange Wörter hart), breite Zeichen zählen doppelt.
 * Cursor, Pfeil-Bewegung und Auswahl-Highlighting arbeiten auf denselben
 * start/end-Bereichen.
 */
export function visualLines(value: string, width: number): VisualLine[] {
  const max = Math.max(4, width);
  if (!value) return [{ text: "", start: 0, end: 0 }];
  const lines: VisualLine[] = [];
  let paragraphStart = 0;
  for (let index = 0; index <= value.length; index++) {
    if (index < value.length && value[index] !== "\n") continue;
    for (const span of wrapParagraph(value, paragraphStart, index, max)) {
      lines.push({ text: value.slice(span.start, span.end), start: span.start, end: span.end });
    }
    paragraphStart = index + 1;
  }
  return lines;
}

/** Zeile, in der index steht – an der Umbruchkante zählt wie beim Rendern die untere. */
function visualRowAt(lines: VisualLine[], index: number): number {
  let row = 0;
  for (let i = 0; i < lines.length; i++) if (lines[i].start <= index) row = i;
  return row;
}

/** Textindex für eine Ziel-Spalte (in Zellen) innerhalb einer visuellen Zeile. */
function indexAtColumn(value: string, line: VisualLine, column: number): number {
  let width = 0;
  let index = line.start;
  for (const part of segmenter.segment(value.slice(line.start, line.end))) {
    const cellWidth = stringWidth(part.segment);
    if (width + cellWidth > column) break;
    width += cellWidth;
    index += part.segment.length;
  }
  return index;
}

/** Cursor als visuelle Zeile/Spalte (in Zellen) samt Gesamtzahl der Zeilen. */
export function visualCursor(
  value: string,
  index: number,
  width: number,
): { row: number; col: number; rows: number } {
  const lines = visualLines(value, width);
  const row = visualRowAt(lines, index);
  const line = lines[row];
  const clamped = Math.max(line.start, Math.min(index, line.end));
  return { row, col: stringWidth(value.slice(line.start, clamped)), rows: lines.length };
}

/**
 * Cursor eine visuelle Zeile hoch (-1) oder runter (1). desiredCol hält die
 * Zielspalte über mehrere Tastendrücke (wie VS Code / Notepad); fehlt sie,
 * zählt die aktuelle Spalte. null, wenn keine Zeile in der Richtung existiert
 * – dann darf die Input-History übernehmen.
 */
export function visualVerticalTarget(
  value: string,
  index: number,
  direction: -1 | 1,
  width: number,
  desiredCol: number | null = null,
): { index: number; desiredCol: number } | null {
  const lines = visualLines(value, width);
  const row = visualRowAt(lines, index);
  const targetRow = row + direction;
  if (targetRow < 0 || targetRow >= lines.length) return null;
  const current = lines[row];
  const clamped = Math.max(current.start, Math.min(index, current.end));
  const column = desiredCol ?? stringWidth(value.slice(current.start, clamped));
  return { index: indexAtColumn(value, lines[targetRow], column), desiredCol: column };
}
