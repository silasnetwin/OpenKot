import { spawnSync, resolveOnPath } from "../lib/proc.js";
import { ollamaBaseURL, type CkConfig } from "../agent/config.js";
import { detectHarnesses } from "../agent/harness.js";
import { currentBranch, isInsideGitRepo } from "../lib/git.js";

export interface ServiceStatus {
  name: string;
  ok: boolean;
  detail?: string;
  /** muted = bewusst gedimmt (z. B. leerer CONTEXT.md), warn = goldener Hinweis. */
  tone?: "ok" | "warn" | "muted";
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

export { checkOllama };

/** spawnSync ist teuer – ein Binary-Check pro Prozess reicht. */
const binaryCache = new Map<string, boolean>();

function binaryAvailable(command: string, args: string[] = ["--version"]): boolean {
  const key = `${command} ${args.join(" ")}`;
  const cached = binaryCache.get(key);
  if (cached !== undefined) return cached;
  // PATH-Lookup zuerst – spart den Subprozess (und ein mögliches Fenster).
  let available = resolveOnPath(command) !== null;
  if (!available) {
    try {
      const result = spawnSync(command, args, { stdio: "ignore", windowsHide: true, timeout: 2000 });
      available = result.status === 0;
    } catch {
      available = false;
    }
  }
  binaryCache.set(key, available);
  return available;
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

  // MCP-Server verwaltet der MCPManager und meldet sie als eigene DIENSTE-Zeile.
  // Installierte Abo-CLIs (opencode, claude, codex, muse) als Engine-Optionen.
  for (const harness of detectHarnesses()) {
    if (harness.installed) services.push({ name: harness.name, ok: true, detail: "CLI" });
  }
  return services;
}
