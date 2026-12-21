import { resolveOnPath } from "../lib/proc.js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { configDir } from "../agent/config.js";
import { invalidateFileCache, readTextCached } from "../lib/fileCache.js";
import { isInsideGitRepo, repoRoot } from "../lib/git.js";
import { safeExists } from "../lib/safeFs.js";

/**
 * MCP-Konfiguration im Standard-`mcpServers`-Schema – kompatibel zu
 * Claude Desktop / Cursor / Blender-MCP. Global in ~/.openkot/mcp.json,
 * projektlokal in ./.openkot/mcp.json oder ./mcp.json.
 */

export type McpTransportKind = "stdio" | "http" | "sse";

/** Roh-Eintrag, genau wie er in mcp.json steht (alle Standardfelder erlaubt). */
export interface McpServerConfig {
  command?: string;
  args?: unknown[];
  env?: Record<string, unknown>;
  url?: string;
  headers?: Record<string, unknown>;
  /** Claude/Cursor: "stdio" | "http" | "sse" | "streamable-http". */
  type?: string;
  transport?: string;
  enabled?: boolean;
  disabled?: boolean;
  autoApprove?: boolean;
  cwd?: string;
  shell?: boolean;
}

export interface NormalizedMcpServer {
  name: string;
  transport: McpTransportKind;
  command?: string;
  args: string[];
  env: Record<string, string>;
  url?: string;
  headers: Record<string, string>;
  cwd?: string;
  shell?: boolean;
  enabled: boolean;
  autoApprove: boolean;
  /** Datei, in der dieser Server definiert ist. */
  source: string;
}

export interface McpConfigLoadResult {
  servers: NormalizedMcpServer[];
  sources: string[];
  errors: string[];
}

export interface McpConfigFile {
  mcpServers?: Record<string, McpServerConfig>;
  /** Manche Clients schreiben nur "servers". */
  servers?: Record<string, McpServerConfig>;
}

export function globalMcpConfigPath(home = homedir()): string {
  // Immer derselbe Ort wie die übrige Config: <home>/.openkot (Default: ~/.openkot).
  const dir = home === homedir() ? configDir() : join(home, ".openkot");
  return join(dir, "mcp.json");
}

/** Projektlokale Konfig-Dateien in Prioritätsreihenfolge (später gewinnt). */
export function projectMcpConfigPaths(cwd = process.cwd()): string[] {
  const dirs = [resolve(cwd)];
  if (isInsideGitRepo(cwd)) {
    const root = repoRoot(cwd);
    if (root && !dirs.some((dir) => dir.toLowerCase() === resolve(root).toLowerCase())) dirs.unshift(resolve(root));
  }
  const paths: string[] = [];
  for (const dir of dirs) {
    paths.push(join(dir, "mcp.json"));
    paths.push(join(dir, ".openkot", "mcp.json"));
  }
  return [...new Set(paths)];
}

/** Entfernt //- und Kommentare außerhalb von Strings (JSONC-tolerant). */
export function stripJsonComments(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    const next = text[index + 1];
    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === "/" && next === "/") {
      while (index < text.length && text[index] !== "\n") index++;
      out += "\n";
      continue;
    }
    if (char === "/" && next === "*") {
      index += 2;
      while (index < text.length && !(text[index] === "*" && text[index + 1] === "/")) index++;
      index++;
      continue;
    }
    out += char;
  }
  return out;
}

/** `${VAR}` in Config-Werten aus der Umgebung auflösen (für Tokens in Headers/Env). */
export function expandEnvValue(value: string, env: NodeJS.ProcessEnv = process.env): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => env[name] ?? "");
}

function stringMap(raw: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || value === null) continue;
    out[key] = expandEnvValue(String(value));
  }
  return out;
}

/** Liest ein JSONC-Objekt mit mcpServers/servers und liefert die Roh-Server. */
export function parseMcpConfig(text: string): { servers: Record<string, McpServerConfig>; error?: string } {
  try {
    const parsed = JSON.parse(stripJsonComments(text)) as McpConfigFile;
    const servers = parsed.mcpServers ?? parsed.servers ?? {};
    if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
      return { servers: {}, error: "mcpServers muss ein Objekt sein" };
    }
    return { servers };
  } catch (error) {
    return { servers: {}, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Standard-Clients nutzen "type", andere "transport" – beides wird verstanden. */
export function transportOf(raw: McpServerConfig): McpTransportKind {
  const declared = (raw.transport ?? raw.type ?? "").toLowerCase();
  if (declared === "stdio") return "stdio";
  if (declared === "sse") return "sse";
  if (declared === "http" || declared === "streamable-http" || declared === "streamablehttp") return "http";
  if (raw.url) return "http";
  return "stdio";
}

/** Normalisiert einen Roh-Eintrag: Defaults, Env-Expansion, saubere Typen. */
export function normalizeServer(name: string, raw: McpServerConfig, source: string): NormalizedMcpServer {
  const transport = transportOf(raw);
  const args = Array.isArray(raw.args) ? raw.args.map((arg) => expandEnvValue(String(arg))) : [];
  return {
    name,
    transport,
    command: typeof raw.command === "string" ? expandEnvValue(raw.command.trim()) : undefined,
    args,
    env: stringMap(raw.env),
    url: typeof raw.url === "string" ? expandEnvValue(raw.url.trim()) : undefined,
    headers: stringMap(raw.headers),
    cwd: typeof raw.cwd === "string" ? expandEnvValue(raw.cwd) : undefined,
    shell: raw.shell === true,
    enabled: raw.enabled ?? (raw.disabled === true ? false : true),
    autoApprove: raw.autoApprove === true,
    source,
  };
}

function readConfigFile(path: string): { servers: Record<string, McpServerConfig>; error?: string } {
  const raw = readTextCached(path);
  if (raw === null) return { servers: {}, error: `nicht lesbar: ${path}` };
  return parseMcpConfig(raw);
}

/**
 * Lädt globale + projektlokale Configs. Spätere Dateien überschreiben
 * gleichnamige Server; kaputte Dateien landen als Fehler, blockieren nichts.
 */
export function loadMcpConfigs(cwd = process.cwd(), home = homedir()): McpConfigLoadResult {
  const sources: string[] = [];
  const errors: string[] = [];
  const byName = new Map<string, NormalizedMcpServer>();
  const paths = [globalMcpConfigPath(home), ...projectMcpConfigPaths(cwd)];
  for (const path of paths) {
    if (!safeExists(path)) continue;
    sources.push(path);
    const { servers, error } = readConfigFile(path);
    if (error) errors.push(`${path}: ${error}`);
    for (const [name, raw] of Object.entries(servers)) {
      if (!raw || typeof raw !== "object") continue;
      byName.set(name, normalizeServer(name, raw, path));
    }
  }
  return { servers: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)), sources, errors };
}

/** Legt beim ersten Start eine leere Standard-mcp.json an. */
export function ensureDefaultMcpConfig(home = homedir()): string {
  const path = globalMcpConfigPath(home);
  if (!safeExists(path)) {
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, `${JSON.stringify({ mcpServers: {} }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
      invalidateFileCache(path);
    } catch {
      // Keine Schreibrechte – dann eben ohne Standard-Datei.
    }
  }
  return path;
}

/** Schreibt mcpServers zurück in eine Datei (Kommentare gehen dabei verloren). */
export function writeMcpServers(path: string, servers: Record<string, McpServerConfig>): boolean {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    invalidateFileCache(path);
    return true;
  } catch {
    return false;
  }
}

function readRawServers(path: string): Record<string, McpServerConfig> {
  const raw = readTextCached(path);
  if (raw === null) return {};
  return parseMcpConfig(raw).servers;
}

/** Fügt einen Server hinzu (überschreibt keinen bestehenden Namen). */
export function addServerToConfig(path: string, name: string, config: McpServerConfig): boolean {
  const servers = readRawServers(path);
  if (servers[name]) return false;
  servers[name] = config;
  return writeMcpServers(path, servers);
}

export function removeServerFromConfig(path: string, name: string): boolean {
  const servers = readRawServers(path);
  if (!servers[name]) return false;
  delete servers[name];
  return writeMcpServers(path, servers);
}

/**
 * Legt einen Server an oder aktualisiert ihn – bestehende Felder bleiben,
 * außer der Transport wechselt (command ↔ url), dann werden die alten geräumt.
 */
export function upsertServerInConfig(path: string, name: string, config: McpServerConfig): boolean {
  const servers = readRawServers(path);
  const next: McpServerConfig = { ...(servers[name] ?? {}), ...config };
  if (config.command) {
    delete next.url;
    delete next.headers;
    delete next.type;
    delete next.transport;
  }
  if (config.url) {
    delete next.command;
    delete next.args;
    delete next.env;
  }
  servers[name] = next;
  return writeMcpServers(path, servers);
}

function binaryOnPath(command: string): boolean {
  // Direkt über PATH/PATHEXT suchen – kein where/which-Subprozess (Fenster!).
  return resolveOnPath(command) !== null;
}

/**
 * Windows-Realität: `npx`, `uvx` & Co. sind .cmd-Shims – Node kann sie ohne
 * Endung nicht direkt spawnen (ENOENT). Hier wird der erste echte Treffer
 * (.exe vor .cmd/.bat) aufgelöst, damit MCP-stdio-Server zuverlässig starten.
 */
const spawnCommandCache = new Map<string, string>();

export function resolveSpawnCommand(
  command: string,
  options: {
    platform?: NodeJS.Platform;
    onPath?: (name: string) => string[];
  } = {},
): string {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") return command;
  // Explizite Pfade (C:\…\uvx.exe) bleiben unangetastet.
  if (/[\\/]/.test(command)) return command;
  const cached = spawnCommandCache.get(command);
  if (cached) return cached;

  const finder =
    options.onPath ??
    ((name: string): string[] => {
      const found = resolveOnPath(name);
      return found ? [found] : [];
    });
  const candidates = finder(command);
  const extension = (path: string): string => (path.match(/\.(exe|cmd|bat|com)$/i)?.[1] ?? "").toLowerCase();
  const resolved =
    candidates.find((path) => extension(path) === "exe") ??
    candidates.find((path) => extension(path) === "cmd") ??
    candidates.find((path) => extension(path) === "bat") ??
    candidates.find((path) => extension(path) === "com") ??
    command;
  spawnCommandCache.set(command, resolved);
  return resolved;
}

/** Nur für Tests: gecachte Command-Resolution zurücksetzen. */
export function resetSpawnCommandCache(): void {
  spawnCommandCache.clear();
}

/**
 * Wie resolveSpawnCommand, liefert aber Command + Args: .cmd/.bat-Shims werden
 * auf ihr Node-Skript aufgelöst (`node <cli.js> …`), damit unter Windows kein
 * cmd.exe-Fenster nötig ist. Bleibt es ein Shim, übernimmt das SDK das Wrapping.
 */
export function resolveSpawn(
  command: string,
  args: readonly string[] = [],
  options: {
    platform?: NodeJS.Platform;
    onPath?: (name: string) => string[];
    exists?: (path: string) => boolean;
    read?: (path: string) => string;
  } = {},
): { command: string; args: string[] } {
  const platform = options.platform ?? process.platform;
  const resolved = resolveSpawnCommand(command, options);
  if (platform !== "win32" || !/\.(cmd|bat)$/i.test(resolved)) return { command: resolved, args: [...args] };
  const exists = options.exists ?? safeExists;
  const read = options.read ?? ((path: string) => readFileSync(path, "utf8"));
  try {
    const content = read(resolved);
    const dir = dirname(resolved);
    // npx.cmd & Co. rufen "%dp0%\…\cli.js" bzw. "%~dp0%\…\cli.js" auf.
    const match = /"?%(?:~)?dp0%?[\\/]([^"\r\n]+?\.(?:c|m)?js)"?/i.exec(content);
    if (match) {
      const script = join(dir, match[1]);
      if (exists(script)) return { command: process.execPath, args: [script, ...args] };
    }
  } catch {
    // Shim nicht lesbar – dann bleibt es beim .cmd (SDK nutzt cmd.exe).
  }
  return { command: resolved, args: [...args] };
}

/**
 * Findet `uvx` – erst im PATH, dann an den üblichen Installationsorten
 * (Windows: %USERPROFILE%\.local\bin, %LOCALAPPDATA%\Programs\uv).
 */
export function findUvxBinary(
  options: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    exists?: (path: string) => boolean;
    onPath?: boolean;
  } = {},
): string | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const exists = options.exists ?? safeExists;
  const onPath = options.onPath ?? binaryOnPath("uvx");
  if (onPath) return "uvx";

  const candidates: string[] = [];
  if (platform === "win32") {
    if (env.USERPROFILE) candidates.push(join(env.USERPROFILE, ".local", "bin", "uvx.exe"));
    if (env.LOCALAPPDATA) candidates.push(join(env.LOCALAPPDATA, "Programs", "uv", "uvx.exe"));
  } else {
    const home = env.HOME ?? homedir();
    candidates.push(join(home, ".local", "bin", "uvx"), "/opt/homebrew/bin/uvx", "/usr/local/bin/uvx");
  }
  for (const candidate of candidates) {
    try {
      if (exists(candidate)) return candidate;
    } catch {
      // Gesperrter Ordner (EACCES/EPERM): nächsten Kandidaten prüfen.
    }
  }
  return null;
}

export function setServerEnabled(path: string, name: string, enabled: boolean): boolean {
  const servers = readRawServers(path);
  const entry = servers[name];
  if (!entry) return false;
  entry.enabled = enabled;
  delete entry.disabled;
  return writeMcpServers(path, servers);
}

/**
 * `/mcp add <name> <command> [args...]` – splittet respektvoll Anführungszeichen.
 * Beginnt der Rest mit http(s), wird daraus ein HTTP-Server.
 */
export function parseAddCommand(input: string): { name: string; config: McpServerConfig } | null {
  const tokens: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (const char of input.trim()) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) tokens.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current) tokens.push(current);
  const [name, command, ...args] = tokens;
  if (!name || !command) return null;
  if (/^https?:\/\//i.test(command)) return { name, config: { url: command, enabled: true } };
  return { name, config: { command, args, enabled: true } };
}
