import { spawn } from "cross-spawn";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { OPENCODE_BASE_URL } from "../agent/config.js";

/**
 * 1-Klick-Import der bestehenden OpenCode-Modelle: liest Provider, Endpoints
 * und Tokens aus der OpenCode-Config (opencode.json / service.json) und fragt
 * die verfügbaren Modelle über `opencode models` ab. Tokens verlassen dieses
 * Modul nie in Richtung UI – dort kommt nur ein Boolean an.
 */

export interface OpenCodeTokenSource {
  /** Pfad/Scope, aus dem der Token stammt (z. B. "service.password"). */
  scope: string;
  value: string;
}

export interface OpenCodeSources {
  /** Bearer-Token aus der OpenCode-Config (niemals im UI anzeigen). */
  token?: string;
  /** Woher der Token kommt – ohne den Wert selbst. */
  tokenScope?: string;
  /** OpenAI-kompatible Base-URL für OpenCode Zen. */
  baseURL: string;
  /** Provider-Namen, die in den Configs auftauchen (nur für Anzeige/Debug). */
  providers: string[];
  /** Gelesene Dateien (für die Statuszeile). */
  files: string[];
}

export interface OpenCodeModel {
  /** Modell-ID ohne Provider-Prefix, z. B. "subq-savant-1.4-free". */
  model: string;
  /** Hübscher Anzeigename. */
  label: string;
  /** Kostenlos über OpenCode Free/Zen? */
  free: boolean;
}

export interface ListOpenCodeModelsOptions {
  /** Erzwingt einen frischen `opencode models`-Lauf (Cache ignorieren). */
  force?: boolean;
  /** Cache-Lebensdauer in ms (Standard 60 s). */
  ttlMs?: number;
  /** Überschreibt den Befehl – für Tests. */
  command?: string;
  /** Überschreibt die Argumente – für Tests. */
  args?: string[];
}

// ── Config-Dateien lesen ───────────────────────────────────────────────

export function opencodeConfigDir(home = homedir()): string {
  return join(home, ".config", "opencode");
}

export function opencodeStateDir(home = homedir()): string {
  return join(home, ".local", "state", "opencode");
}

function readJson(path: string): unknown {
  try {
    if (!existsSync(path)) return undefined;
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    // Kaputte/teilweise geschriebene Configs dürfen den Hub nie crashen.
    return undefined;
  }
}

interface Extracted {
  tokens: OpenCodeTokenSource[];
  baseURLs: Array<{ scope: string; value: string }>;
  providers: string[];
}

/** Sammelt Tokens, Endpoints und Provider-Namen aus beliebig verschachteltem JSON. */
function walkConfig(node: unknown, scope: string[], out: Extracted): void {
  if (Array.isArray(node)) {
    for (const item of node) walkConfig(item, scope, out);
    return;
  }
  if (!node || typeof node !== "object") return;

  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    const lower = key.toLowerCase();
    if (typeof value === "string" && value.trim()) {
      const entry = value.trim();
      if (/^(apikey|api_key|token|password|secret|key)$/.test(lower)) {
        out.tokens.push({ scope: [...scope, key].join("."), value: entry });
      } else if (/^(baseurl|base_url|endpoint|apiurl|api_url)$/.test(lower)) {
        out.baseURLs.push({ scope: [...scope, key].join("."), value: entry });
      }
    }
    if (lower === "provider" || lower === "providers") {
      if (Array.isArray(value)) {
        for (const item of value) {
          const id = item && typeof item === "object" ? ((item as Record<string, unknown>).id ?? (item as Record<string, unknown>).name) : undefined;
          if (typeof id === "string") out.providers.push(id);
        }
      } else if (value && typeof value === "object") {
        out.providers.push(...Object.keys(value as Record<string, unknown>));
      }
    }
    if (value && typeof value === "object") walkConfig(value, [...scope, key], out);
  }
}

/** Normalisiert eine Base-URL: opencode.ai ohne Pfad wird zum Zen-Endpoint. */
export function normalizeOpenCodeBaseURL(raw: string | undefined): string {
  const value = raw?.trim();
  if (!value || !/^https?:\/\//i.test(value)) return OPENCODE_BASE_URL;
  const trimmed = value.replace(/\/+$/, "");
  try {
    const url = new URL(trimmed);
    if (/(^|\.)opencode\.ai$/i.test(url.hostname) && (url.pathname === "" || url.pathname === "/")) {
      return OPENCODE_BASE_URL;
    }
  } catch {
    return OPENCODE_BASE_URL;
  }
  return trimmed;
}

/**
 * Fügt die Inhalte der OpenCode-Dateien zusammen: bevorzugt ein
 * OpenCode-spezifischer Token, sonst der Service-Token, sonst Env, sonst der
 * erste gefundene Token. Endpoints mit opencode.ai gewinnen.
 */
export function parseOpenCodeSources(input: {
  opencode?: unknown;
  service?: unknown;
  stateService?: unknown;
  env?: Record<string, string | undefined>;
}): OpenCodeSources {
  const out: Extracted = { tokens: [], baseURLs: [], providers: [] };
  walkConfig(input.opencode, [], out);
  walkConfig(input.service, [], out);
  walkConfig(input.stateService, [], out);

  const env = input.env ?? {};
  const isOpencode = (scope: string): boolean => scope.toLowerCase().includes("opencode");
  const opencodeToken = out.tokens.find((token) => isOpencode(token.scope));
  const serviceToken = out.tokens.find((token) => /(^|\.)(password|token|secret)$/i.test(token.scope));
  const envToken = env.OPENCODE_API_KEY ?? env.CK_API_KEY;
  const envSource = envToken ? { scope: "env.OPENCODE_API_KEY", value: envToken } : undefined;
  const chosen = opencodeToken ?? serviceToken ?? envSource ?? out.tokens[0];

  const zenURL = out.baseURLs.find((entry) => /opencode\.ai/i.test(entry.value));
  const scopedURL = out.baseURLs.find((entry) => isOpencode(entry.scope));
  const baseURL = normalizeOpenCodeBaseURL(zenURL?.value ?? scopedURL?.value);

  return {
    token: chosen?.value,
    tokenScope: chosen?.scope,
    baseURL,
    providers: [...new Set(out.providers)],
    files: [],
  };
}

/** Liest die echten OpenCode-Dateien von der Platte (plus Env-Fallback). */
export function readOpenCodeSources(home = homedir(), env: Record<string, string | undefined> = process.env): OpenCodeSources {
  const configDir = opencodeConfigDir(home);
  const stateDir = opencodeStateDir(home);
  const paths = {
    opencode: join(configDir, "opencode.json"),
    service: join(configDir, "service.json"),
    stateService: join(stateDir, "service.json"),
  };
  const sources = parseOpenCodeSources({
    opencode: readJson(paths.opencode),
    service: readJson(paths.service),
    stateService: readJson(paths.stateService),
    env,
  });
  sources.files = Object.values(paths).filter((path) => existsSync(path));
  return sources;
}

// ── Modelle über die OpenCode-CLI ──────────────────────────────────────

export function parseOpenCodeModelsOutput(output: string): Array<{ provider: string; model: string }> {
  const seen = new Set<string>();
  const models: Array<{ provider: string; model: string }> = [];
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([A-Za-z0-9_.-]+)\/(.+)$/.exec(line);
    if (!match) continue;
    const key = `${match[1]}/${match[2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    models.push({ provider: match[1], model: match[2] });
  }
  return models;
}

const FREE_WITHOUT_SUFFIX = new Set(["big-pickle"]);

export function isFreeOpenCodeModel(model: string): boolean {
  return /-free$/i.test(model) || FREE_WITHOUT_SUFFIX.has(model);
}

const PRETTY_WORDS: Record<string, string> = {
  subq: "SubQ",
  glm: "GLM",
  hy4: "HY4",
  mimo: "MiMo",
  deepseek: "DeepSeek",
  nemotron: "Nemotron",
};

/** "subq-savant-1.4-free" → "SubQ Savant 1.4". */
export function prettyModelName(model: string): string {
  const base = model.replace(/-free$/i, "");
  return base
    .split("-")
    .filter(Boolean)
    .map((part) => PRETTY_WORDS[part.toLowerCase()] ?? part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/** OpenCode-Modelle aus der CLI-Ausgabe: Free zuerst, Reihenfolge sonst stabil. */
export function openCodeModelEntries(output: string): OpenCodeModel[] {
  return parseOpenCodeModelsOutput(output)
    .filter((entry) => entry.provider === "opencode")
    .map((entry) => ({ model: entry.model, label: prettyModelName(entry.model), free: isFreeOpenCodeModel(entry.model) }))
    .sort((a, b) => Number(b.free) - Number(a.free));
}

interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
  error: Error | null;
}

function runCommand(command: string, args: string[], timeoutMs = 10_000): Promise<CommandResult> {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result: CommandResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise(result);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish({ code: null, stdout, stderr, error: new Error("opencode models: Timeout") });
    }, timeoutMs);
    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdout += String(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr += String(chunk);
    });
    child.on("error", (error: Error) => finish({ code: null, stdout, stderr, error }));
    child.on("close", (code: number | null) => finish({ code, stdout, stderr, error: null }));
  });
}

let modelsCache: { at: number; entries: OpenCodeModel[] | null } | null = null;
let modelsInFlight: Promise<OpenCodeModel[] | null> | null = null;

/**
 * Alle OpenCode-Modelle über `opencode models` – asynchron und gecacht.
 * null bedeutet: die CLI ist nicht verfügbar (nicht installiert/Timeout).
 */
export function listOpenCodeModels(options: ListOpenCodeModelsOptions = {}): Promise<OpenCodeModel[] | null> {
  const ttlMs = options.ttlMs ?? 60_000;
  if (!options.force && modelsCache && Date.now() - modelsCache.at < ttlMs) {
    return Promise.resolve(modelsCache.entries);
  }
  if (modelsInFlight) return modelsInFlight;

  const command = options.command ?? "opencode";
  const args = options.args ?? ["models"];
  modelsInFlight = runCommand(command, args)
    .then((result) => {
      const entries = result.code === 0 ? openCodeModelEntries(result.stdout) : null;
      modelsCache = { at: Date.now(), entries };
      return entries;
    })
    .finally(() => {
      modelsInFlight = null;
    });
  return modelsInFlight;
}

/** Nur für Tests: den Modell-Cache zurücksetzen. */
export function resetOpenCodeModelsCache(): void {
  modelsCache = null;
  modelsInFlight = null;
}
