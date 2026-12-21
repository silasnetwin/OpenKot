import { createMCPClient, type MCPClient, type MCPTransport } from "@ai-sdk/mcp";
import { StdioMCPTransport } from "@ai-sdk/mcp/mcp-stdio";
import type { ToolSet } from "ai";
import {
  addServerToConfig,
  globalMcpConfigPath,
  loadMcpConfigs,
  normalizeServer,
  parseAddCommand,
  removeServerFromConfig,
  resolveSpawn,
  setServerEnabled,
  upsertServerInConfig,
  type McpConfigLoadResult,
  type McpServerConfig,
  type NormalizedMcpServer,
} from "./config.js";
import type { McpPreset } from "./presets.js";
import { sanitizeToolDefinition } from "./schema.js";

/**
 * Verbindet mehrere MCP-Server parallel (stdio/http/sse), hält ihre Tools
 * präfixiert im AI-SDK-Toolset und räumt Child-Prozesse beim Beenden auf.
 * Die eigentlichen Transporte kommen von @ai-sdk/mcp; der offizielle
 * @modelcontextprotocol/sdk ist als kompatible Dependency mit installiert.
 */

export type McpServerStatus = "connecting" | "connected" | "error" | "disabled";

export interface McpServerState {
  name: string;
  config: NormalizedMcpServer;
  status: McpServerStatus;
  error: string | null;
  /** Tool-Namen wie vom Server gemeldet (ohne Präfix). */
  tools: string[];
  /** Letzte stderr-Zeilen des Server-Prozesses (Crash-Diagnose im /mcp-Hub). */
  logs?: string[];
  attempts: number;
  connectedAt: number | null;
}

export interface McpSummary {
  configured: number;
  enabled: number;
  connected: number;
  failed: number;
  tools: number;
}

export interface McpApprovalRequest {
  server: string;
  tool: string;
  input: unknown;
}

export type McpApproval = "yes" | "no" | "always";

export interface ConfigureMcpInput {
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  autoApprove?: boolean;
}

export interface ConfigureMcpResult {
  ok: boolean;
  name: string;
  status: McpServerStatus | "missing";
  /** Präfixierte Toolnamen, die jetzt im Manager liegen (mcp_<server>_<tool>). */
  tools: string[];
  /** Toolnamen wie vom Server gemeldet. */
  rawTools: string[];
  path: string;
  message: string;
}

export interface MCPManagerOptions {
  cwd?: string;
  home?: string;
  /** Bestätigung im Chat; ohne Callback werden MCP-Tools abgelehnt. */
  approve?: (request: McpApprovalRequest) => Promise<McpApproval>;
  onChange?: () => void;
}

interface McpConnection {
  client: MCPClient;
  transport: MCPTransport;
  tools: ToolSet;
  /** Ungewrappte Tool-Definitionen nach präfixiertem Namen – für den Reconnect-Retry. */
  raw: Record<string, unknown>;
}

const MAX_TOOL_NAME = 64;
const RECONNECT_DELAYS_MS = [5_000, 15_000, 45_000];

/**
 * Fehlertexte, nach denen ein MCP-Aufruf einen Reconnect lohnt: geschlossener
 * Client, tote Pipe, abgerissene Verbindung oder ein Timeout.
 */
const RECOVERABLE_CALL_ERROR =
  /closed client|not connected|epipe|err_stream_destroyed|socket hang up|econnreset|etimedout|timeout|timed out|connection (?:closed|lost)/i;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Fehlertext inkl. cause-Kette (MCP-SDK verpackt die Ursache oft). */
function errorChainText(error: unknown, depth = 0): string {
  if (error === null || error === undefined || depth > 4) return "";
  if (typeof error === "string") return error;
  if (error instanceof Error) {
    const cause = (error as { cause?: unknown }).cause;
    return [error.message, errorChainText(cause, depth + 1)].filter(Boolean).join(" ");
  }
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/** Lohnt ein automatischer Reconnect (Client geschlossen, Pipe tot, Timeout)? */
export function isRecoverableMcpError(error: unknown): boolean {
  return RECOVERABLE_CALL_ERROR.test(errorChainText(error));
}

/** Fehlertext plus letzte stderr-Zeile – so sieht man sofort, warum ein Server crasht. */
function withLogs(message: string, logs: readonly string[] | undefined): string {
  const last = logs?.at(-1)?.trim();
  if (!last || message.includes(last)) return message;
  return `${message} · ${last}`;
}

/** Toolnamen dürfen nur [a-zA-Z0-9_-] enthalten und max. 64 Zeichen lang sein. */
export function sanitizeToolName(name: string): string {
  const clean = name
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return clean || "tool";
}

/** Muss ein MCP-Tool vor dem Aufruf bestätigt werden? */
export function needsMcpApproval(options: { autoApprove?: boolean; serverApproved?: boolean }): boolean {
  return !options.autoApprove && !options.serverApproved;
}

/** System-Prompt-Überblick über verbundene MCP-Server und ihre Tools. */
export function formatMcpPromptBlock(
  servers: readonly Pick<McpServerState, "name" | "status" | "tools" | "config">[],
): string {
  const connected = servers.filter((server) => server.status === "connected");
  if (connected.length === 0) return "";
  const lines = connected.map((server) => {
    const tools = server.tools.slice(0, 8).join(", ") || "keine Tools";
    const more = server.tools.length > 8 ? ` +${server.tools.length - 8}` : "";
    return `- ${server.name} (${server.config.transport}): ${tools}${more}`;
  });
  return `\n\n<mcp-server>\nMCP-Server (Tools: mcp_<server>_<tool>):\n${lines.join("\n")}\n</mcp-server>`;
}

/**
 * Immer präsente MCP-Sektion im System-Prompt: Das Modell weiß, dass es ein
 * echtes MCP-Subsystem besitzt, wo die Config liegt und wie es Server selbst
 * einrichtet – auch wenn gerade kein Server verbunden ist.
 */
export function mcpCapabilitiesPrompt(
  servers: readonly Pick<McpServerState, "name" | "status" | "tools" | "config">[],
): string {
  const connected = servers.filter((server) => server.status === "connected");
  const lines =
    connected.length > 0
      ? connected.map((server) => {
          const tools = server.tools.slice(0, 8).join(", ") || "keine Tools";
          const more = server.tools.length > 8 ? ` +${server.tools.length - 8}` : "";
          return `- ${server.name} (${server.config.transport}): ${tools}${more}`;
        })
      : ["- Aktuell keine verbundenen MCP-Server."];
  return `\n\n<mcp-tools>
MCP-Subsystem (Config: ~/.openkot/mcp.json, projektlokal: ./.openkot/mcp.json oder ./mcp.json):
- Server einrichten: configureMcpServer({name, command, args}); Tools aufrufen: callMcpTool({name, input}) – auch frisch verbundene.
- Rate keine Befehle: wenn unklar, frag kurz nach. Destruktive Aktionen nie ohne Rückfrage.
Verbundene Server:
${lines.join("\n")}
</mcp-tools>`;
}

/** Kollisionsfreier Name: mcp_<server>_<tool>. */
export function prefixedToolName(server: string, tool: string, existing: readonly string[] = []): string {
  const base = `mcp_${sanitizeToolName(server)}_${sanitizeToolName(tool)}`.slice(0, MAX_TOOL_NAME);
  if (!existing.includes(base)) return base;
  let index = 2;
  while (existing.includes(`${base.slice(0, MAX_TOOL_NAME - 3)}_${index}`)) index++;
  return `${base.slice(0, MAX_TOOL_NAME - 3)}_${index}`;
}

export class MCPManager {
  private readonly options: MCPManagerOptions;
  private servers = new Map<string, McpServerState>();
  private connections = new Map<string, McpConnection>();
  private pending = new Map<string, Promise<void>>();
  private approvedServers = new Set<string>();
  private reconnectTimers = new Map<string, NodeJS.Timeout>();
  /** Laufende Selbstheilungs-Versuche je Server (parallele Aufrufe teilen sich einen). */
  private healing = new Map<string, Promise<boolean>>();
  private toolset: ToolSet = {};
  private closed = false;
  /** Erhöht sich bei reload/close – alte Verbindungsversuche werden verworfen. */
  private generation = 0;
  private lastLoad: McpConfigLoadResult = { servers: [], sources: [], errors: [] };

  constructor(options: MCPManagerOptions = {}) {
    this.options = options;
  }

  /** Liest alle Configs und baut die Server-Zustände neu auf (verbindet nicht). */
  load(): McpConfigLoadResult {
    this.lastLoad = loadMcpConfigs(this.options.cwd, this.options.home);
    const next = new Map<string, McpServerState>();
    for (const config of this.lastLoad.servers) {
      const previous = this.servers.get(config.name);
      next.set(config.name, {
        name: config.name,
        config,
        status: config.enabled ? (previous?.status === "connected" ? "connected" : "connecting") : "disabled",
        error: null,
        tools: previous?.tools ?? [],
        attempts: 0,
        connectedAt: previous?.connectedAt ?? null,
      });
    }
    this.servers = next;
    return this.lastLoad;
  }

  get sources(): string[] {
    return this.lastLoad.sources;
  }

  get errors(): string[] {
    return this.lastLoad.errors;
  }

  /** Verbindet alle aktivierten Server parallel – blockiert nie den Start. */
  startAll(): void {
    for (const state of this.servers.values()) {
      if (state.config.enabled) void this.connect(state.name);
    }
  }

  /** TUI-Start: Configs laden und alle Server im Hintergrund verbinden. */
  async init(): Promise<McpConfigLoadResult> {
    const loaded = this.load();
    this.startAll();
    return loaded;
  }

  connect(name: string): Promise<void> {
    const existing = this.pending.get(name);
    if (existing) return existing;
    const promise = this.doConnect(name).finally(() => this.pending.delete(name));
    this.pending.set(name, promise);
    return promise;
  }

  private createTransport(
    config: NormalizedMcpServer,
    onStderr?: (chunk: string) => void,
  ): MCPTransport | Parameters<typeof createMCPClient>[0]["transport"] {
    if (config.transport === "stdio") {
      // Windows: npx/uvx sind .cmd-Shims – bevorzugt auf das Node-Skript auflösen.
      const resolved = resolveSpawn(config.command ?? "node", config.args);
      // StdioMCPTransport nutzt cross-spawn: PATH und Env werden korrekt vererbt.
      return new StdioMCPTransport({
        command: resolved.command,
        args: resolved.args,
        env: Object.keys(config.env).length > 0 ? config.env : undefined,
        cwd: config.cwd ?? this.options.cwd,
        shell: config.shell,
        // stderr als Pipe: wird in doConnect an den Ringpuffer gehängt.
        stderr: "pipe",
      });
    }
    return {
      type: config.transport,
      url: config.url ?? "",
      headers: Object.keys(config.headers).length > 0 ? config.headers : undefined,
    };
  }

  private async doConnect(name: string): Promise<void> {
    const state = this.servers.get(name);
    if (!state || !state.config.enabled || this.closed) return;
    const generation = this.generation;

    // Alte Verbindung desselben Servers zuerst schließen.
    await this.closeConnection(name);
    if (generation !== this.generation) return;
    state.status = "connecting";
    state.error = null;
    state.logs = [];
    this.emit();

    // stderr des Child-Prozesses als Ringpuffer fürs /mcp-Modal mitschneiden.
    let stderrBuffer = "";
    const collectStderr = (chunk: string): void => {
      stderrBuffer = (stderrBuffer + chunk).slice(-4000);
      state.logs = stderrBuffer.split(/\r?\n/).filter((line) => line.trim()).slice(-12);
    };

    let client: MCPClient | null = null;
    let transport: MCPTransport | null = null;
    try {
      const created = this.createTransport(state.config, collectStderr);
      transport = created instanceof Object && "start" in created ? (created as MCPTransport) : null;
      client = await createMCPClient({
        transport: created,
        clientName: "openKot",
        initializationOptions: { timeout: 20_000 },
        onUncaughtError: (error) => {
          const current = this.servers.get(name);
          if (!current) return;
          current.status = "error";
          current.error = withLogs(errorText(error), current.logs);
          this.emit();
        },
      });
      // stderr des Child-Prozesses mitschneiden (Crash-Diagnose im /mcp-Hub).
      if (transport) {
        const child = (transport as unknown as { process?: import("node:child_process").ChildProcess }).process;
        child?.stderr?.on("data", (chunk: Buffer | string) => collectStderr(String(chunk)));
      }
      const rawTools = await client.tools();
      // Während des Verbindens wurde neu geladen/geschlossen: Ergebnis verwerfen.
      if (generation !== this.generation || this.closed) {
        await client.close().catch(() => {});
        return;
      }
      const prefixedTools: ToolSet = {};
      const rawToolsByName: Record<string, unknown> = {};
      const names: string[] = [];
      for (const [toolName, definition] of Object.entries(rawTools)) {
        names.push(toolName);
        // Schema vor dem AI SDK bereinigen: propertyNames/$schema raus.
        const clean = sanitizeToolDefinition(definition);
        const prefixed = prefixedToolName(name, toolName, Object.keys(prefixedTools));
        // Roh-Version behalten: der Reconnect-Retry ruft sie direkt auf.
        rawToolsByName[prefixed] = clean;
        prefixedTools[prefixed] = this.wrapTool(name, toolName, prefixed, clean);
      }
      this.connections.set(name, {
        client,
        transport: transport ?? ({} as MCPTransport),
        tools: prefixedTools,
        raw: rawToolsByName,
      });
      state.status = "connected";
      state.tools = names;
      state.error = null;
      state.attempts = 0;
      state.connectedAt = Date.now();
      this.cancelReconnect(name);
      this.rebuildToolset();
    } catch (error) {
      try {
        if (client) await client.close();
        else if (transport) await transport.close();
      } catch {
        // Beim Aufräumen nach einem Fehler ist alles Weitere egal.
      }
      if (generation !== this.generation || this.closed) return;
      state.status = "error";
      state.error = withLogs(errorText(error), state.logs);
      state.tools = [];
      this.connections.delete(name);
      this.rebuildToolset();
      this.scheduleReconnect(name);
    } finally {
      this.emit();
    }
  }

  /**
   * Kurze Bestätigung vor externen MCP-Tool-Calls (oder autoApprove) und
   * Selbstheilung: Ist der Client geschlossen oder die Pipe tot, wird der
   * Server neu verbunden und der Aufruf genau einmal wiederholt.
   */
  private wrapTool(server: string, toolName: string, prefixedName: string, definition: object): ToolSet[string] {
    const wrapped = {
      ...definition,
      execute: async (input: unknown, options: unknown): Promise<unknown> => {
        const state = this.servers.get(server);
        const approved = !needsMcpApproval({
          autoApprove: state?.config.autoApprove,
          serverApproved: this.approvedServers.has(server),
        });
        if (!approved) {
          const choice = this.options.approve
            ? await this.options.approve({ server, tool: toolName, input })
            : "no";
          if (choice === "no") throw new Error(`MCP-Tool ${server}/${toolName} wurde nicht bestätigt.`);
          if (choice === "always") this.approvedServers.add(server);
        }
        const call = async (): Promise<unknown> => {
          const raw = this.connections.get(server)?.raw[prefixedName] as
            | { execute?: (value: unknown, opts: unknown) => Promise<unknown> }
            | undefined;
          if (!raw?.execute) throw new Error(`MCP-Server ${server} ist nicht verbunden.`);
          return raw.execute(input, options);
        };
        try {
          return await call();
        } catch (error) {
          // Unsichtbare Reparatur: neu verbinden und genau einmal wiederholen.
          if (!isRecoverableMcpError(error) || !(await this.heal(server))) throw error;
          return call();
        }
      },
    };
    return wrapped as unknown as ToolSet[string];
  }

  /**
   * Verbindung eines Servers sauber neu aufbauen (aus der bestehenden
   * mcp.json-Konfiguration, inkl. Tool-Sync). Parallele Aufrufe teilen sich
   * einen Versuch; true = Server ist wieder verbunden.
   */
  private heal(server: string): Promise<boolean> {
    const running = this.healing.get(server);
    if (running) return running;
    const state = this.servers.get(server);
    if (!state || !state.config.enabled || this.closed) return Promise.resolve(false);
    const attempt = (async () => {
      await this.closeConnection(server);
      await this.connect(server);
      return this.servers.get(server)?.status === "connected";
    })()
      .catch(() => false)
      .finally(() => this.healing.delete(server));
    this.healing.set(server, attempt);
    return attempt;
  }

  private rebuildToolset(): void {
    const merged: ToolSet = {};
    for (const connection of this.connections.values()) Object.assign(merged, connection.tools);
    this.toolset = merged;
  }

  /** Alle MCP-Tools präfixiert – direkt in den AI-SDK-Request mergen. */
  getTools(): ToolSet {
    return this.toolset;
  }

  getStates(): McpServerState[] {
    return [...this.servers.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  getState(name: string): McpServerState | undefined {
    return this.servers.get(name);
  }

  summary(): McpSummary {
    const all = this.getStates();
    return {
      configured: all.length,
      enabled: all.filter((state) => state.config.enabled).length,
      connected: all.filter((state) => state.status === "connected").length,
      failed: all.filter((state) => state.config.enabled && state.status === "error").length,
      tools: all.filter((state) => state.status === "connected").reduce((sum, state) => sum + state.tools.length, 0),
    };
  }

  /** System-Prompt-Block: MCP-Fähigkeiten, Config-Pfade und verbundene Server. */
  promptBlock(): string {
    return mcpCapabilitiesPrompt(this.getStates());
  }

  /** Zeilen für /mcp list und die klassische Ansicht. */
  describeStates(): string[] {
    const states = this.getStates();
    if (states.length === 0) return ["Keine MCP-Server konfiguriert – /mcp öffnet den Hub."];
    return states.map((state) => {
      const status =
        state.status === "connected"
          ? `verbunden · ${state.tools.length} Tools`
          : state.status === "disabled"
            ? "deaktiviert"
            : state.status === "error"
              ? `fehler: ${state.error ?? "unbekannt"}`
              : "verbinde …";
      const target = state.config.transport === "stdio" ? [state.config.command, ...state.config.args].join(" ") : state.config.url;
      return `${state.name}  [${state.config.transport}]  ${status}  ${target ?? ""}`.trim();
    });
  }

  private emit(): void {
    this.options.onChange?.();
  }

  private cancelReconnect(name: string): void {
    const timer = this.reconnectTimers.get(name);
    if (timer) clearTimeout(timer);
    this.reconnectTimers.delete(name);
  }

  /** Exponentielles Backoff (max. 3 Versuche) – Blender darf später dazukommen. */
  private scheduleReconnect(name: string): void {
    const state = this.servers.get(name);
    if (!state || !state.config.enabled || this.closed || this.reconnectTimers.has(name)) return;
    if (state.attempts >= RECONNECT_DELAYS_MS.length) return;
    const delay = RECONNECT_DELAYS_MS[state.attempts] ?? RECONNECT_DELAYS_MS.at(-1) ?? 45_000;
    state.attempts++;
    const timer = setTimeout(() => {
      this.reconnectTimers.delete(name);
      void this.reconnect(name, false);
    }, delay);
    timer.unref?.();
    this.reconnectTimers.set(name, timer);
  }

  /** Manueller Reconnect (UI) setzt das Backoff-Budget zurück, der Timer nicht. */
  async reconnect(name: string, resetAttempts = true): Promise<void> {
    const state = this.servers.get(name);
    if (!state) return;
    if (resetAttempts) state.attempts = 0;
    await this.closeConnection(name);
    await this.connect(name);
  }

  async setEnabled(name: string, enabled: boolean): Promise<boolean> {
    const state = this.servers.get(name);
    if (!state) return false;
    if (!setServerEnabled(state.config.source, name, enabled)) return false;
    state.config.enabled = enabled;
    if (enabled) {
      await this.connect(name);
    } else {
      await this.closeConnection(name);
      state.status = "disabled";
      state.tools = [];
      this.rebuildToolset();
      this.emit();
    }
    return true;
  }

  /**
   * Trägt einen Server in mcp.json ein, verbindet ihn sofort und liefert die
   * neuen Tools zurück. Bestehende Verbindungen anderer Server bleiben heil –
   * nur der gleichnamige Server wird neu aufgebaut.
   */
  async configureServer(
    input: ConfigureMcpInput,
    path = globalMcpConfigPath(this.options.home),
  ): Promise<ConfigureMcpResult> {
    const name = input.name.trim();
    const command = input.command.trim();
    const empty: ConfigureMcpResult = {
      ok: false,
      name,
      status: "missing",
      tools: [],
      rawTools: [],
      path,
      message: "",
    };
    if (!name || !command) return { ...empty, message: "name und command dürfen nicht leer sein." };

    // Bestehende Server schützen: nie mit einem erfundenen Befehl überschreiben,
    // nur weil ein Tool-Call kurz getrennt war. Erst neu verbinden, dann melden.
    this.load();
    const existing = this.servers.get(name);
    if (existing) {
      if (existing.status !== "connected") await this.reconnect(name).catch(() => undefined);
      const state = this.servers.get(name);
      const prefix = `mcp_${sanitizeToolName(name)}_`;
      const connected = state?.status === "connected";
      return {
        ok: connected,
        name,
        status: state?.status ?? "missing",
        tools: Object.keys(this.getTools()).filter((toolName) => toolName.startsWith(prefix)),
        rawTools: state?.tools ?? [],
        path: existing.config.source,
        message: connected
          ? `${name} ist bereits eingerichtet – bestehende Konfiguration unverändert, Verbindung erneuert.`
          : `${name} ist bereits eingerichtet – Reconnect fehlgeschlagen: ${state?.error ?? "unbekannt"}.`,
      };
    }

    const config: McpServerConfig = {
      command,
      args: input.args ?? [],
      enabled: true,
      autoApprove: input.autoApprove === true,
    };
    if (input.env && Object.keys(input.env).length > 0) config.env = input.env;
    if (!upsertServerInConfig(path, name, config)) {
      return { ...empty, message: `Konnte ${path} nicht schreiben.` };
    }

    // Config neu einlesen, ohne andere Verbindungen zu kappen – dann gezielt
    // diesen einen Server (neu) verbinden.
    this.load();
    await this.connect(name);
    const state = this.servers.get(name);
    if (!state || state.status !== "connected") {
      return {
        ...empty,
        status: state?.status ?? "missing",
        message: state?.error ?? "Verbindung fehlgeschlagen.",
      };
    }
    const prefix = `mcp_${sanitizeToolName(name)}_`;
    const tools = Object.keys(this.getTools()).filter((toolName) => toolName.startsWith(prefix));
    return {
      ok: true,
      name,
      status: state.status,
      tools,
      rawTools: state.tools,
      path,
      message: `${name} verbunden.`,
    };
  }

  /** Fügt ein Preset in die globale mcp.json ein (Name wird bei Kollision nummeriert). */
  async addPreset(preset: McpPreset, path = globalMcpConfigPath(this.options.home)): Promise<string | null> {
    const base = preset.config.command || preset.config.url ? preset.config : { enabled: true };
    let name = preset.name;
    let index = 2;
    while (this.servers.has(name)) name = `${preset.name}-${index++}`;
    if (!addServerToConfig(path, name, base as McpServerConfig)) return null;
    await this.reload();
    return name;
  }

  /** `/mcp add` / Custom-Form: Name + Command-Zeile oder URL. */
  async addCustom(input: string, path = globalMcpConfigPath(this.options.home)): Promise<string | null> {
    const parsed = parseAddCommand(input);
    if (!parsed) return null;
    let name = parsed.name;
    let index = 2;
    while (this.servers.has(name)) name = `${parsed.name}-${index++}`;
    if (!addServerToConfig(path, name, parsed.config)) return null;
    await this.reload();
    return name;
  }

  async removeServer(name: string): Promise<boolean> {
    const state = this.servers.get(name);
    if (!state) return false;
    if (!removeServerFromConfig(state.config.source, name)) return false;
    await this.reload();
    return true;
  }

  /** Tab-Wechsel: projektlokale Configs des neuen cwd laden und neu verbinden. */
  async setCwd(cwd: string): Promise<void> {
    if (this.options.cwd === cwd) return;
    this.options.cwd = cwd;
    await this.reload();
  }

  /** Config neu einlesen und alle aktivierten Server frisch verbinden. */
  async reload(): Promise<void> {
    this.generation++;
    await this.closeConnections();
    this.servers.clear();
    this.load();
    this.startAll();
    this.emit();
  }

  private async closeConnection(name: string): Promise<void> {
    this.cancelReconnect(name);
    const connection = this.connections.get(name);
    if (!connection) return;
    this.connections.delete(name);
    try {
      await connection.client.close();
    } catch {
      // Server war schon weg – egal.
    }
    this.rebuildToolset();
  }

  private async closeConnections(): Promise<void> {
    const names = [...this.connections.keys()];
    await Promise.allSettled(names.map((name) => this.closeConnection(name)));
  }

  /** Sauberes Beenden: alle Verbindungen und Child-Prozesse schließen. */
  async closeAll(): Promise<void> {
    this.closed = true;
    this.generation++;
    for (const timer of this.reconnectTimers.values()) clearTimeout(timer);
    this.reconnectTimers.clear();
    await this.closeConnections();
    this.toolset = {};
  }

  /** Synchroner Notfall-Cleanup für process "exit" – killt Child-Prozesse direkt. */
  closeAllSync(): void {
    this.closed = true;
    this.generation++;
    for (const timer of this.reconnectTimers.values()) clearTimeout(timer);
    this.reconnectTimers.clear();
    for (const connection of this.connections.values()) {
      void connection.client.close().catch(() => {});
      const child = (connection.transport as unknown as { process?: { kill?: (signal?: NodeJS.Signals) => boolean } })
        .process;
      try {
        child?.kill?.();
      } catch {
        // Beim harten Exit ist der Prozess vielleicht schon tot.
      }
    }
    this.connections.clear();
    this.toolset = {};
  }

  /**
   * Hängt Cleanup an SIGINT/SIGTERM/SIGHUP und exit. Die Handler beenden den
   * Prozess nicht selbst – die bestehenden Terminal-Guards tun das.
   */
  installProcessCleanup(): () => void {
    const onExit = (): void => this.closeAllSync();
    const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
    const onSignal = (): void => this.closeAllSync();
    process.once("exit", onExit);
    for (const signal of signals) process.once(signal, onSignal);
    return () => {
      process.removeListener("exit", onExit);
      for (const signal of signals) process.removeListener(signal, onSignal);
    };
  }
}

/** Normalisiert eine einzelne Server-Definition (für Tests/Config-Anzeige). */
export function normalizeMcpServer(name: string, raw: McpServerConfig, source = "mcp.json"): NormalizedMcpServer {
  return normalizeServer(name, raw, source);
}
