import { confirm as clackConfirm, isCancel, select } from "@clack/prompts";
import type { ConfirmChoice } from "../agent/tools.js";

/** Einfache Ja/Nein-Bestätigung. Ohne TTY gilt der Default. */
export async function confirm(question: string, defaultValue = false): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return defaultValue;
  const answer = await clackConfirm({ message: question, initialValue: defaultValue });
  if (isCancel(answer)) return false;
  return answer;
}

/**
 * Tool-Bestätigung: Ja / Nein – optional plus "Alle in dieser Session erlauben".
 * Ohne TTY wird immer abgelehnt (sicher für Skripte).
 */
export async function confirmTool(
  message: string,
  options: { allowAlways?: boolean } = {},
): Promise<ConfirmChoice> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return "no";

  if (options.allowAlways) {
    const answer = await select({
      message,
      options: [
        { value: "yes", label: "Ja" },
        { value: "no", label: "Nein" },
        { value: "always", label: "Alle in dieser Session erlauben" },
      ],
    });
    if (isCancel(answer)) return "no";
    return answer as ConfirmChoice;
  }

  const answer = await clackConfirm({ message, initialValue: false });
  if (isCancel(answer)) return "no";
  return answer ? "yes" : "no";
}

