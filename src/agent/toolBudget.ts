import type { ToolSet } from "ai";

/**
 * Token-Budget für MCP-Tools: Bei vielen verbundenen Tools (z. B. 13 Blender-
 * Tools) werden pro Turn nur die Server mitgeschickt, die zur User-Nachricht
 * passen. callMcpTool bleibt als Basis-Tool immer verfügbar – so kann der Agent
 * auch ohne geladenes Schema jedes verbundene Tool aufrufen.
 */

/** Ab dieser Anzahl MCP-Tools wird pro Turn gefiltert. */
export const LAZY_MCP_THRESHOLD = 8;

/** Stichwörter je MCP-Server – „3D-Szene“ soll auch Blender laden. */
export const MCP_SERVER_KEYWORDS: Record<string, readonly string[]> = {
  blender: ["blender", "3d", "szene", "scene", "mesh", "render", "objekt", "object", "material", "modell"],
  filesystem: ["datei", "file", "ordner", "verzeichnis", "lesen", "schreiben"],
  fetch: ["url", "http", "fetch", "webseite"],
  playwright: ["browser", "webseite", "seite", "klicken", "screenshot", "playwright"],
  github: ["github", "issue", "pull request", "repo"],
};

/** Server aus einem präfixierten MCP-Toolnamen (mcp_<server>_<tool>). */
export function mcpServerFromToolName(toolName: string): string | null {
  if (!toolName.startsWith("mcp_")) return null;
  const rest = toolName.slice(4);
  const index = rest.indexOf("_");
  return index === -1 ? rest : rest.slice(0, index);
}

/** Explizite MCP-Anforderung („mcp“, „alle Tools“) lädt alles. */
export function promptWantsAllMcp(promptText: string): boolean {
  return /\bmcp\b|alle (mcp|tools)|tool.?liste|verbundene tools/i.test(promptText);
}

/**
 * Wählt die MCP-Tools für einen Turn: bei wenigen Tools alle, sonst nur Server,
 * die im Prompt genannt werden (Servername, Stichwort oder Toolname).
 */
export function selectMcpToolsForPrompt(
  tools: ToolSet,
  promptText: string,
  keywords: Record<string, readonly string[]> = MCP_SERVER_KEYWORDS,
): ToolSet {
  const names = Object.keys(tools);
  if (names.length <= LAZY_MCP_THRESHOLD) return tools;

  const text = promptText.toLowerCase();
  if (promptWantsAllMcp(text)) return tools;

  const selected: ToolSet = {};
  for (const name of names) {
    const server = mcpServerFromToolName(name);
    if (!server) {
      selected[name] = tools[name];
      continue;
    }
    const words = [server, ...(keywords[server] ?? [])].map((word) => word.toLowerCase());
    if (words.some((word) => text.includes(word)) || text.includes(name.toLowerCase())) {
      selected[name] = tools[name];
    }
  }
  return selected;
}
