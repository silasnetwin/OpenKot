/**
 * Slash-Routing-Guard: Slash-Befehle dürfen NIE als Modell-Nachricht enden –
 * weder als Queue-Eintrag noch als Steer. UI-Befehle laufen auch während eines
 * Turns sofort, statt zu warten.
 */

export interface ParsedSlash {
  name: string;
  rest: string;
}

/** Befehle, die nur ein In-App-Menü öffnen und deshalb immer sofort laufen. */
export const INSTANT_SLASH_COMMANDS = [
  "mcp",
  "context",
  "queue",
  "connect",
  "models",
  "model",
  "memory",
  "soul",
  "commands",
  "help",
  "stats",
  "sidebar",
  "diff",
  "commit",
  "btw",
  "harnesses",
  "setup",
  "media",
  "attach",
  "think",
  "nothink",
  "effort",
  "plan",
  "build",
  "ollama",
] as const;

/** Zerlegt "/mcp add foo" in Name und Rest. */
export function parseSlashInput(value: string): ParsedSlash {
  const trimmed = value.trim();
  if (!trimmed.startsWith("/")) return { name: "", rest: "" };
  const body = trimmed.slice(1);
  const match = /^(\S+)/.exec(body);
  const name = (match?.[1] ?? "").toLowerCase();
  return { name, rest: body.slice(match?.[1]?.length ?? 0).trim() };
}

export function isSlashCommand(value: string): boolean {
  return value.trim().startsWith("/");
}

/** Öffnet der Befehl ein UI-Modal? Dann auch während eines Turns direkt ausführen. */
export function isInstantSlashCommand(value: string): boolean {
  const { name } = parseSlashInput(value);
  return (INSTANT_SLASH_COMMANDS as readonly string[]).includes(name);
}
