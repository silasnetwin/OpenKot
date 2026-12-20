/**
 * Erkennt Rückfragen, die ein Modell als normalen Text formuliert hat
 * (nummerierte Fragen mit Aufzählungs-Optionen), statt `askUser` aufzurufen.
 * Rein und ohne Terminal-Bezug – direkt testbar.
 */

export interface ParsedQuestion {
  question: string;
  options: Array<{ label: string; description?: string }>;
}

/** `1. Frage?` bzw. `1) Frage` */
const QUESTION_LINE = /^\s*(\d{1,2})[.)]\s+(.+?)\s*$/;
/** `* Option` / `- Option` / `• Option` */
const OPTION_LINE = /^\s*[*\-•+]\s+(.+?)\s*$/;
/** Überschrift über den Optionen (`Optionen:`, `Antworten:`, `Auswahl:` …) */
const OPTION_HEADER = /^\s*(optionen|antworten|m(?:ö|o)glichkeiten|auswahl)\s*:?\s*$/i;
/** Generische Option, die die Karte selbst als „Sonstiges" anbietet. */
const GENERIC_OPTION =
  /^(dein(e)?\s+eigene[rn]?\s+(vorschlag|idee|antwort)|eigene?[rn]?\s+(antwort|vorschlag)|sonstiges|custom|other|etwas anderes)\b/i;
/** Fließtext-Satz nach der Frage, der keine Option ist. */
const MAX_OPTIONS = 4;
const MAX_QUESTIONS = 4;

/** Entfernt Markdown-Betonung (**fett**, *kursiv*, `code`) aus Text. */
export function cleanMarkdownText(raw: string): string {
  return raw
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/(^|[\s(])\*(?!\s)(.+?)\*(?=$|[\s).,;:!?])/g, "$1$2")
    .replace(/(^|[\s(])_(?!\s)(.+?)_(?=$|[\s).,;:!?])/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .trim();
}

/** Entfernt Anführungszeichen, Markdown-Betonung, Spiegelstriche und Leerraum um ein Label. */
function cleanLabel(raw: string): string {
  return cleanMarkdownText(raw)
    .replace(/^["'„‚«»]+/, "")
    .replace(/["'“’«».,;:]+$/, "")
    .replace(/\s+\(.*\)$/, "")
    .trim();
}

/**
 * Parst 1–4 Fragen mit je 2–4 Optionen aus einer Modell-Antwort.
 * askedForQuestions lockert die Frage-Erkennung (der Nutzer hat darum gebeten).
 * null = keine strukturierten Rückfragen gefunden.
 */
export function extractQuestionsFromAssistantText(
  text: string,
  askedForQuestions = false,
): ParsedQuestion[] | null {
  if (!text) return null;
  // Einleitung vor der ersten nummerierten Zeile: „Hier sind meine Fragen:".
  const firstNumbered = text.search(/^\s*\d{1,2}[.)]\s+/m);
  const intro = firstNumbered >= 0 ? text.slice(0, firstNumbered) : "";
  const introAsks = /frag|rückfrage/i.test(intro);
  const questions: ParsedQuestion[] = [];
  let current: ParsedQuestion | null = null;

  for (const line of text.split(/\r?\n/)) {
    const questionMatch = QUESTION_LINE.exec(line);
    if (
      questionMatch &&
      (askedForQuestions || introAsks || questionMatch[2].includes("?") || /:$/.test(questionMatch[2]))
    ) {
      if (current) questions.push(current);
      current = { question: cleanMarkdownText(questionMatch[2]).replace(/:\s*$/, ""), options: [] };
      continue;
    }
    if (!current) continue;
    if (OPTION_HEADER.test(line)) continue;
    const optionMatch = OPTION_LINE.exec(line);
    if (!optionMatch) continue;
    const label = cleanLabel(optionMatch[1]);
    if (!label || GENERIC_OPTION.test(label)) continue;
    current.options.push({ label });
  }
  if (current) questions.push(current);

  // Nur echte Rückfragen: mindestens eine Option je Frage, sonst ist es Prosa.
  const usable = questions
    .map((question) => ({ question: question.question, options: question.options.slice(0, MAX_OPTIONS) }))
    .filter((question) => question.options.length >= 2)
    .slice(0, MAX_QUESTIONS);
  return usable.length > 0 ? usable : null;
}

/** Hat der Text einen Tool-Call? (Nur dann ist der Interceptor nicht nötig.) */
export function hasToolCall(messages: readonly { role: string; content: unknown }[]): boolean {
  for (const message of messages) {
    if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part && typeof part === "object" && (part as { type?: string }).type === "tool-call") return true;
    }
  }
  return false;
}
