import { currentMention, matchMention } from "../agent/smartContext.js";

/** Alle Slash-Commands, die im Chat verfügbar sind. */
export const SLASH_COMMANDS = [
  "new",
  "btw",
  "models",
  "sessions",
  "setup",
  "rename",
  "commands",
  "connect",
  "soul",
  "memory",
  "context",
  "mcp",
  "queue",
  "steer",
  "subagent",
  "attach",
  "image",
  "audio",
  "speak",
  "video",
  "media",
  "remember",
  "stats",
  "sidebar",
  "check",
  "commit",
  "model",
  "clear",
  "copy",
  "undo",
  "update",
  "think",
  "nothink",
  "effort",
  "help",
  "exit",
  // Neuere Features – hinten angehängt, damit /co weiterhin /commands vervollständigt.
  "compact",
  "branch",
  "diff",
  "pr",
  "ship",
  "harnesses",
  "engine",
  "race",
  "tone",
  "init",
  "settings",
  "theme",
  "tab",
  "rewind",
  "plan",
  "build",
  "ollama",
  "select",
  "resume",
  "dual",
] as const;

export interface SlashCompletion {
  /** Der komplette Text, den Tab einsetzt. */
  completed: string;
  /** Der Rest, der als Ghost-Text angezeigt wird. */
  ghost: string;
  matches: string[];
}

/** Vervollständigt ein getipptes "/prefix" zum ersten passenden Command. */
export function slashCompletion(value: string): SlashCompletion | null {
  if (!value.startsWith("/") || value.includes(" ")) return null;
  const prefix = value.slice(1).toLowerCase();
  const matches = SLASH_COMMANDS.filter((command) => command.startsWith(prefix));
  if (matches.length === 0) return null;
  const completed = `/${matches[0]}`;
  return { completed, ghost: completed.slice(value.length), matches };
}

export interface MentionCompletion {
  completed: string;
  ghost: string;
  start: number;
  end: number;
  matches: string[];
}

/** Vervollständigt das @-Wort am Cursor mit dem ersten Repo-Treffer. */
export function mentionCompletion(
  value: string,
  cursor: number,
  files: readonly string[],
): MentionCompletion | null {
  const mention = currentMention(value, cursor);
  if (!mention || mention.token.length === 0) return null;
  const matches = matchMention(files, mention.token, 6);
  if (matches.length === 0) return null;
  const pick = matches[0];
  const completed = `${value.slice(0, mention.start)}@${pick}${value.slice(mention.end)}`;
  // Ghost nur, wenn er sich sauber an das Getippte anschließt.
  const ghost = pick.startsWith(mention.token) ? pick.slice(mention.token.length) : "";
  return { completed, ghost, start: mention.start, end: mention.end, matches };
}

export interface TurnFacts {
  wroteFiles: number;
  ranCommands: number;
  toolCalls: number;
  hadError: boolean;
}

/**
 * Kontextbezogener Vorschlag für die nächste Aktion – erscheint nach dem Turn
 * als Ghost-Text und wird mit Tab übernommen.
 */
export function suggestFollowUp(facts: TurnFacts): string {
  if (facts.wroteFiles > 0) return "Änderungen jetzt mit /check prüfen";
  if (facts.ranCommands > 0) return "Fasse das Ergebnis der Tests kurz zusammen";
  if (facts.hadError) return "Versuche es noch einmal mit einer klareren Anweisung";
  if (facts.toolCalls > 0) return "Erkläre mir die wichtigsten Stellen der gelesenen Dateien";
  return "Stelle eine Anschlussfrage oder starte mit /new einen neuen Chat";
}
