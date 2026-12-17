import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { configDir, ollamaBaseURL, type CkConfig } from "../agent/config.js";
import { detectHarnesses } from "../agent/harness.js";
import { currentBranch, isInsideGitRepo } from "../lib/git.js";

export interface ServiceStatus {
  name: string;
  ok: boolean;
  detail?: string;
  /** muted = bewusst gedimmt (z. B. leerer CONTEXT.md), warn = goldener Hinweis. */
  tone?: "ok" | "warn" | "muted";
}

export function mcpConfigPath(): string {
  return join(configDir(), "mcp.json");
}

/** Liest konfigurierte MCP-Server aus ~/.config/openkot/mcp.json (mehrere Formate). */
export function readMcpServers(): string[] {
  const path = mcpConfigPath();
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    const map =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? ((parsed as Record<string, unknown>).mcpServers ??
          (parsed as Record<string, unknown>).servers ??
          parsed)
        : parsed;
    if (Array.isArray(map)) {
      return map
        .map((entry) => (typeof entry === "string" ? entry : (entry as { name?: unknown })?.name))
        .filter((name): name is string => typeof name === "string" && name.length > 0);
    }
    if (map && typeof map === "object") return Object.keys(map as Record<string, unknown>);
  } catch {
    // Kaputte Datei – lieber keine Server anzeigen als crashen.
  }
  return [];
}

async function checkOllama(config: CkConfig): Promise<ServiceStatus> {
  try {
    const response = await fetch(`${ollamaBaseURL(config)}/api/tags`, { signal: AbortSignal.timeout(700) });
    return response.ok
      ? { name: "Ollama", ok: true, detail: "Connected" }
      : { name: "Ollama", ok: false, detail: "offline" };
  } catch {
    return { name: "Ollama", ok: false, detail: "offline" };
  }
}

function binaryAvailable(command: string, args: string[] = ["--version"]): boolean {
  try {
    const result = spawnSync(command, args, { stdio: "ignore", windowsHide: true, timeout: 2000 });
    return result.status === 0;
  } catch {
    return false;
  }
}

/** Prüft alle Dienste für die Sidebar (Ollama, Git, Ripgrep, MCP) – parallel und schnell. */
export async function detectServices(config: CkConfig, cwd = process.cwd()): Promise<ServiceStatus[]> {
  const ollama = checkOllama(config);
  const inRepo = isInsideGitRepo(cwd);
  const services: ServiceStatus[] = [
    await ollama,
    inRepo
      ? { name: "Git", ok: true, detail: currentBranch(cwd) ?? "Repo" }
      : { name: "Git", ok: binaryAvailable("git"), detail: inRepo ? undefined : "kein Repo" },
    binaryAvailable("rg") ? { name: "Ripgrep", ok: true } : { name: "Ripgrep", ok: false, detail: "Fallback aktiv" },
  ];

  for (const server of readMcpServers()) {
    services.push({ name: `MCP ${server}`, ok: true, detail: "konfiguriert" });
  }
  // Installierte Abo-CLIs (opencode, claude, codex, muse) als Engine-Optionen.
  for (const harness of detectHarnesses()) {
    if (harness.installed) services.push({ name: harness.name, ok: true, detail: "CLI" });
  }
  return services;
}
