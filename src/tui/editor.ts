/**
 * Testbare Bausteine für den mehrzeiligen Prompt-Editor:
 * Wortgrenzen, Zeilengrenzen und vertikale Cursor-Bewegung.
 */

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
