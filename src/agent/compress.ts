import type { ModelMessage } from "ai";

/** Grobe Token-Schätzung: ~4 Zeichen pro Token über die serialisierten Nachrichten. */
export function estimateMessageTokens(messages: readonly ModelMessage[]): number {
  if (messages.length === 0) return 0;
  return Math.ceil(JSON.stringify(messages).length / 4);
}

export interface CompressionResult {
  /** Anzahl entfernter Nachrichten. */
  removed: number;
  /** Anzahl zusammengefasster Turns. */
  turns: number;
  before: number;
  after: number;
}

export interface CompressionOutcome {
  messages: ModelMessage[];
  result: CompressionResult | null;
}

const SUMMARY_PREFIX = "[Kontext komprimiert]";

/**
 * Kürzt die ältesten kompletten Turn-Gruppen, wenn der Verlauf über threshold
 * (Standard 80 %) des Kontextfensters liegt – bis wieder target (55 %) frei ist.
 *
 * Turn-Gruppen beginnen bei jeder User-Nachricht, damit Tool-Calls und ihre
 * Ergebnisse nie auseinandergerissen werden.
 */
export function compressMessages(
  messages: readonly ModelMessage[],
  maxContextTokens: number,
  threshold = 0.8,
  target = 0.55,
): CompressionOutcome {
  const before = estimateMessageTokens(messages);
  if (maxContextTokens <= 0 || before < maxContextTokens * threshold) {
    return { messages: [...messages], result: null };
  }

  // Start-Indizes aller Turn-Gruppen (jede User-Nachricht beginnt eine).
  const groupStarts: number[] = [];
  messages.forEach((message, index) => {
    if (message.role === "user") groupStarts.push(index);
  });
  if (groupStarts.length <= 1) return { messages: [...messages], result: null };

  const budget = maxContextTokens * target;
  let keepFrom = groupStarts[groupStarts.length - 1]; // mindestens die letzte Gruppe bleibt
  for (let group = groupStarts.length - 1; group >= 0; group--) {
    const candidate = groupStarts[group];
    const kept = messages.slice(candidate);
    if (estimateMessageTokens(kept) > budget && group < groupStarts.length - 1) break;
    keepFrom = candidate;
  }

  const removedMessages = messages.slice(0, keepFrom);
  if (removedMessages.length === 0) return { messages: [...messages], result: null };

  const removedTurns = Math.max(1, groupStarts.filter((start) => start < keepFrom).length);
  const summary: ModelMessage = {
    role: "user",
    content: `${SUMMARY_PREFIX} ${removedTurns} ältere${removedTurns === 1 ? "r" : ""} Turn${removedTurns === 1 ? "" : "s"} wurde${removedTurns === 1 ? "" : "n"} zusammengefasst: ${removedMessages.length} Nachrichten entfernt, um Platz im Kontextfenster zu schaffen. Frag bei Bedarf nach Details.`,
  };
  const next = [summary, ...messages.slice(keepFrom)];
  const after = estimateMessageTokens(next);

  return {
    messages: next,
    result: { removed: removedMessages.length, turns: removedTurns, before, after },
  };
}
