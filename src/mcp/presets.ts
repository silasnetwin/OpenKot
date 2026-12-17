import type { McpServerConfig } from "./config.js";

/** 1-Klick-Presets fürs MCP-Hub-Modal – Standard-Schema, direkt speicherbar. */
export interface McpPreset {
  id: string;
  /** Vorgeschlagener Server-Name in der Config. */
  name: string;
  label: string;
  description: string;
  config: McpServerConfig;
}

export const MCP_PRESETS: readonly McpPreset[] = [
  {
    id: "blender",
    name: "blender",
    label: "Blender",
    description: "Blender-Steuerung über uvx blender-mcp",
    config: { command: "uvx", args: ["blender-mcp"], enabled: true, autoApprove: false },
  },
  {
    id: "filesystem",
    name: "filesystem",
    label: "Filesystem",
    description: "Dateien im Projekt lesen und schreiben",
    config: {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
      enabled: true,
      autoApprove: false,
    },
  },
  {
    id: "fetch",
    name: "fetch",
    label: "Fetch / Web",
    description: "Webseiten abrufen und durchsuchen",
    config: { command: "uvx", args: ["mcp-server-fetch"], enabled: true, autoApprove: false },
  },
  {
    id: "playwright",
    name: "playwright",
    label: "Playwright",
    description: "Browser steuern und Seiten testen",
    config: {
      command: "npx",
      args: ["-y", "@playwright/mcp@latest"],
      enabled: true,
      autoApprove: false,
    },
  },
  {
    id: "github",
    name: "github",
    label: "GitHub (remote)",
    description: "GitHub-MCP über HTTP – braucht GITHUB_PERSONAL_ACCESS_TOKEN",
    config: {
      url: "https://api.githubcopilot.com/mcp/",
      headers: { Authorization: "Bearer ${GITHUB_PERSONAL_ACCESS_TOKEN}" },
      enabled: true,
      autoApprove: false,
    },
  },
  {
    id: "custom",
    name: "custom",
    label: "Custom Server",
    description: "Eigener Command oder URL – direkt im Modal eingeben",
    config: { enabled: true },
  },
];

export function findPreset(id: string): McpPreset | undefined {
  return MCP_PRESETS.find((preset) => preset.id === id);
}
