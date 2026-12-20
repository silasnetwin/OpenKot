/**
 * Schwere Markdown-/Syntax-Darstellung rund um marked und cli-highlight.
 * Wird erst nach dem ersten Frame geladen (warmRenderer in render.ts) – der
 * Start der TUI und einfache Textausgaben zahlen diese Import-Kosten nie.
 */

import { highlight } from "cli-highlight";
import { Marked } from "marked";
import { markedTerminal } from "marked-terminal";

// marked-terminal rendert fertige Zeilen als echten Markdown-Style
// (Überschriften, Listen, Zitate, inline-Code …).
const marked = new Marked().use(markedTerminal({ reflowText: false }));

/** Eine Markdown-Zeile als gestylter Terminal-Text. */
export function renderMarkdownLine(line: string): string {
  if (!line.trim()) return "";
  try {
    return String(marked.parse(line)).replace(/\n+$/, "");
  } catch {
    return line;
  }
}

/** Codeblock mit Syntax-Hervorhebung – fließend ohne Sprache als Fallback. */
export function highlightCodeBlock(code: string, language: string): string {
  try {
    return language ? highlight(code, { language, ignoreIllegals: true }) : highlight(code, { ignoreIllegals: true });
  } catch {
    try {
      return highlight(code, { ignoreIllegals: true });
    } catch {
      return code;
    }
  }
}
