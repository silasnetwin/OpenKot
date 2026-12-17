import { spawn } from "cross-spawn";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { gitOutput, isInsideGitRepo, listRepoFiles } from "../lib/git.js";
import { accent, bold, fail, hint, startSpinner } from "../lib/ui.js";
import { addMemory, removeMemory } from "./context.js";
import { resolveContextLocation, sectionTitle, updateContextFile } from "./contextFile.js";
import { renderDiff } from "./diff.js";

export type ConfirmChoice = "yes" | "no" | "always";

export interface ToolRuntime {
  cwd: string;
  /** Home-Verzeichnis für MEMORY.md (Tests setzen hier ein Temp-Verzeichnis). */
  home?: string;
  /** Fragt den Nutzer; allowAlways bietet zusätzlich "Alle in dieser Session" an. */
  confirm(message: string, options?: { allowAlways?: boolean }): Promise<ConfirmChoice>;
  /** Ausgabe, die der Nutzer sehen soll (Diff, Status …). */
  notify(message: string): void;
  /** Wird nach jedem erfolgreichen Schreiben gerufen (für Undo). */
  onFileWrite?(path: string, before: string | null): void;
  /** Nach einem updateContext – setzt den Auto-Sync-Anker des Tabs zurück. */
  onContextUpdate?(): void;
  /** Startet einen isolierten Sub-Agenten (nur Voll-TUI) und liefert das Endergebnis. */
  runSubAgent?(input: { role: string; task: string; model?: string }): Promise<string>;
  /** Richtet einen MCP-Server ein und verbindet ihn sofort (nur Voll-TUI). */
  configureMcpServer?(input: {
    name: string;
    command: string;
    args: string[];
    env?: Record<string, string>;
    autoApprove: boolean;
  }): Promise<string>;
  /** Ruft ein verbundenes MCP-Tool zur Laufzeit auf – auch frisch verbundene. */
  callMcpTool?(name: string, input: Record<string, unknown>): Promise<string>;
  /** Erzeugt ein Bild (optional mit Referenzbild) und speichert es lokal. */
  generateImage?(input: { prompt: string; inputImagePath?: string }): Promise<string>;
  /** Erzeugt Sprache/Audio aus Text und speichert sie lokal. */
  generateAudio?(input: { text: string; voice?: string }): Promise<string>;
  /** Erzeugt einen kurzen Videoclip (optional aus einem Startbild). */
  generateVideo?(input: { prompt: string; imagePath?: string }): Promise<string>;
}

export type ToolProfile = "review" | "full";

const MAX_READ_BYTES = 400_000;
const MAX_READ_LINES = 2000;
const MAX_SEARCH_RESULTS = 120;
const MAX_GIT_OUTPUT = 80_000;
const MAX_COMMAND_OUTPUT = 12_000;

const IGNORED_DIRS = [".git", "node_modules", ".tools", "bin", "obj", "dist", "build"];

/** Löst Pfade auf: relativ zum cwd, absolute Pfade bleiben, `~` wird zum Home. */
function resolveInCwd(cwd: string, path: string): string {
  let raw = path.trim();
  if (raw === "~") raw = homedir();
  else if (raw.startsWith("~/") || raw.startsWith("~\\")) raw = resolve(homedir(), raw.slice(2));
  return isAbsolute(raw) ? raw : resolve(cwd, raw);
}

function displayPath(cwd: string, abs: string): string {
  const rel = relative(cwd, abs);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : abs;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isBinary(filePath: string): boolean {
  try {
    const buffer = readFileSync(filePath);
    return buffer.subarray(0, 8000).includes(0);
  } catch {
    return true;
  }
}

function cap(text: string, max: number, label = "gekürzt"): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${label}: ${text.length - max} Zeichen fehlen)` : text;
}

interface PathResolution {
  path?: string;
  message?: string;
}

/**
 * Findet unvollständige Pfade automatisch: existiert der Pfad nicht direkt,
 * wird er gegen git ls-files abgeglichen (exakter Suffix, sonst Teilstring).
 */
function resolveExistingPath(cwd: string, requested: string): PathResolution {
  const direct = resolveInCwd(cwd, requested);
  if (existsSync(direct)) return { path: direct };

  const normalized = requested.replace(/\\/g, "/").replace(/^\.\//, "");
  const files = listRepoFiles(cwd);
  if (files.length === 0) return { message: `gibt's nicht: ${requested}` };

  const exact = files.filter((file) => file === normalized || file.endsWith(`/${normalized}`));
  const matches = exact.length > 0 ? exact : files.filter((file) => file.includes(normalized));

  if (matches.length === 1) return { path: resolveInCwd(cwd, matches[0]) };
  if (matches.length > 1) {
    const shown = matches.slice(0, 10).join(", ");
    return {
      message: `mehrdeutig: ${requested} könnte ${shown}${matches.length > 10 ? " …" : ""} sein – gib mehr vom Pfad an`,
    };
  }
  return { message: `gibt's nicht: ${requested}` };
}

/** Glob → RegExp, gut genug für `*.ts`, `src/**` usw. */
function globToRegex(glob: string): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") {
          i++;
          out += "(?:.*/)?";
        } else {
          out += ".*";
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += ".";
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${out}$`, "i");
}

function walkFiles(root: string, cwd: string, depth = 0): string[] {
  if (depth > 8) return [];
  const out: string[] = [];
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (IGNORED_DIRS.includes(entry.name)) continue;
    const abs = resolve(root, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(abs, cwd, depth + 1));
    else if (entry.isFile()) out.push(relative(cwd, abs));
  }
  return out;
}

function isIgnoredPath(file: string): boolean {
  return file.split(/[\\/]/).some((part) => IGNORED_DIRS.includes(part));
}

function makeReadFileTool(runtime: ToolRuntime) {
  return tool({
    description:
      "Liest eine Textdatei (oder listet ein Verzeichnis). Unvollständige Pfade werden automatisch per git ls-files gefunden. Zeilennummern am Anfang sind nur Orientierung.",
    inputSchema: z.object({
      path: z.string().describe("Pfad – relativ zum Arbeitsverzeichnis, darf unvollständig sein"),
      offset: z.number().int().min(1).optional().describe("Erste Zeile (1-basiert)"),
      limit: z.number().int().min(1).max(MAX_READ_LINES).optional().describe("Maximale Anzahl Zeilen"),
    }),
    execute: async ({ path, offset = 1, limit = MAX_READ_LINES }) => {
      const resolution = resolveExistingPath(runtime.cwd, path);
      if (!resolution.path) return `Fehler: ${resolution.message}`;
      const abs = resolution.path;

      const stat = statSync(abs);
      if (stat.isDirectory()) {
        const entries = readdirSync(abs, { withFileTypes: true })
          .slice(0, 200)
          .map((entry) => `${entry.isDirectory() ? "d" : "-"} ${entry.name}`);
        return `Verzeichnis ${displayPath(runtime.cwd, abs)}:\n${entries.join("\n") || "(leer)"}`;
      }
      if (stat.size > MAX_READ_BYTES) {
        return `Fehler: ${path} ist zu groß (${stat.size} Bytes). Nutze searchCode, um gezielt Stellen zu finden.`;
      }
      if (isBinary(abs)) return `Fehler: ${path} sieht binär aus – den Inhalt kann ich nicht sinnvoll zeigen.`;

      const lines = readFileSync(abs, "utf8").split(/\r?\n/);
      const slice = lines.slice(offset - 1, offset - 1 + limit);
      if (slice.length === 0) return `Hinweis: ${path} hat nur ${lines.length} Zeilen.`;
      const numbered = slice.map((line, i) => `${String(offset + i).padStart(5)}  ${line}`).join("\n");
      const rest = lines.length - (offset - 1 + slice.length);
      const note = rest > 0 ? `\n… (${rest} weitere Zeilen – mit offset/limit weiterlesen)` : "";
      return `${numbered}${note}`;
    },
  });
}

function makeWriteFileTool(runtime: ToolRuntime) {
  let alwaysApprove = false;

  return tool({
    description:
      "Erstellt, schreibt oder editiert eine Datei – fehlende Unterordner werden automatisch angelegt. Zeigt vorher einen farbigen Unified-Diff und speichert erst nach Bestätigung (Ja / Nein / Alle in dieser Session). content ist immer der komplette neue Dateiinhalt.",
    inputSchema: z.object({
      path: z.string().describe("Pfad – relativ zum Arbeitsverzeichnis, absolut oder mit ~/…"),
      content: z.string().describe("Kompletter neuer Dateiinhalt"),
    }),
    execute: async ({ path, content }) => {
      let abs = resolveInCwd(runtime.cwd, path);
      if (!existsSync(abs)) {
        // Vielleicht war der Pfad unvollständig gemeint – aber niemals raten, wenn es mehrdeutig ist.
        const resolution = resolveExistingPath(runtime.cwd, path);
        if (resolution.path) abs = resolution.path;
        else if (resolution.message?.startsWith("mehrdeutig")) return `Fehler: ${resolution.message}`;
      }

      const exists = existsSync(abs) && statSync(abs).isFile();
      const before = exists ? readFileSync(abs, "utf8") : null;
      if (before === content) return `Keine Änderung: ${path} hat bereits diesen Inhalt.`;

      runtime.notify(renderDiff(displayPath(runtime.cwd, abs), before, content));
      if (!alwaysApprove) {
        const choice = await runtime.confirm(
          `Änderung an ${displayPath(runtime.cwd, abs)} speichern?`,
          { allowAlways: true },
        );
        if (choice === "no") return "Abgelehnt: Der Nutzer hat das Speichern nicht bestätigt.";
        if (choice === "always") alwaysApprove = true;
      }

      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content, "utf8");
      runtime.onFileWrite?.(abs, before);
      runtime.notify(`${accent("  ✓")} gespeichert: ${displayPath(runtime.cwd, abs)}`);
      return `Gespeichert: ${displayPath(runtime.cwd, abs)} (${content.split(/\r?\n/).length} Zeilen).`;
    },
  });
}

function makeDeleteFileTool(runtime: ToolRuntime) {
  let alwaysApprove = false;

  return tool({
    description:
      "Löscht eine Datei. Zeigt vorher eine farbige Warn-Vorschau und fragt interaktiv (Ja / Nein). Für Ordner nicht geeignet.",
    inputSchema: z.object({
      path: z.string().describe("Pfad zur Datei – relativ zum Arbeitsverzeichnis, absolut oder mit ~/…"),
    }),
    execute: async ({ path }) => {
      const resolution = resolveExistingPath(runtime.cwd, path);
      if (!resolution.path) return `Fehler: ${resolution.message}`;
      const abs = resolution.path;

      let stat;
      try {
        stat = statSync(abs);
      } catch (error) {
        return `Fehler: ${errorText(error)}`;
      }
      if (stat.isDirectory()) {
        return "Fehler: das ist ein Ordner. Dateien einzeln löschen (oder der Nutzer entscheidet über einen Shell-Befehl).";
      }

      let before = "";
      try {
        before = readFileSync(abs, "utf8");
      } catch {
        // Binär oder gesperrt: Vorschau ohne Inhalt, Löschen bleibt möglich.
      }

      runtime.notify(
        `${fail("  ⚠ LÖSCHEN:")} ${bold(displayPath(runtime.cwd, abs))} ${hint(
          `(${stat.size} Bytes${before ? ` · ${before.split(/\r?\n/).length} Zeilen` : ""})`,
        )}`,
      );
      if (!alwaysApprove) {
        const choice = await runtime.confirm(`Datei ${displayPath(runtime.cwd, abs)} wirklich löschen?`, {
          allowAlways: true,
        });
        if (choice === "no") return "Abgelehnt: Die Datei wurde nicht gelöscht.";
        if (choice === "always") alwaysApprove = true;
      }

      try {
        // Inhalt für /undo journalisieren, bevor die Datei verschwindet.
        runtime.onFileWrite?.(abs, before);
        unlinkSync(abs);
      } catch (error) {
        return `Fehler beim Löschen: ${errorText(error)}`;
      }
      runtime.notify(`${accent("  ✓")} gelöscht: ${displayPath(runtime.cwd, abs)}`);
      return `Gelöscht: ${displayPath(runtime.cwd, abs)}.`;
    },
  });
}

function makeRememberTool(runtime: ToolRuntime) {
  const label = (scope: "global" | "project"): string => (scope === "global" ? "global" : "projekt");
  return tool({
    description:
      "Merkt sich einen Fakt dauerhaft in MEMORY.md (scope global = persönlich, project = Repo) oder entfernt ihn wieder. Sofort aufrufen, wenn der User 'merk dir …', 'vergiss nicht …' oder ähnlich sagt.",
    inputSchema: z.object({
      fact: z.string().min(1).describe("Der zu merkende Fakt – kurz, eigenständig, ohne 'merk dir'"),
      scope: z.enum(["global", "project"]).default("global").describe("global = persönlich/Stil, project = Repo-Wissen"),
      action: z.enum(["add", "remove"]).default("add").describe("add merkt, remove vergisst"),
    }),
    execute: async ({ fact, scope, action }) => {
      if (action === "remove") {
        const result = removeMemory(fact, scope, runtime.cwd, runtime.home);
        runtime.notify(
          result.removed ? `${accent("✓")} Vergessen (${label(scope)}): ${fact}` : hint(`Nicht im Gedächtnis: ${fact}`),
        );
        return result.removed
          ? `Vergessen (${label(scope)}): ${fact}`
          : `Nicht im Gedächtnis gefunden (${label(scope)}): ${fact}`;
      }
      const result = addMemory(fact, scope, runtime.cwd, runtime.home);
      if (!result.ok) return `Fehler: MEMORY.md konnte nicht geschrieben werden (${result.path || "unbekannter Pfad"}).`;
      runtime.notify(`${accent("✓")} Gemerkt (${label(scope)}): ${fact}`);
      return `Gemerkt (${label(scope)}): ${fact} → ${result.path}`;
    },
  });
}

function makeUpdateContextTool(runtime: ToolRuntime) {
  return tool({
    description:
      "Aktualisiert CONTEXT.md – das Handoff für den nächsten Chat: Sektion ergänzen/ersetzen (focus, done, decisions, next, files) oder kompletten Inhalt übernehmen. Nach abgeschlossenen Änderungen und auf „speicher den Stand“ sofort aufrufen. Append ist Standard und löscht nichts Bestehendes.",
    inputSchema: z.object({
      section: z
        .enum(["focus", "done", "decisions", "next", "files"])
        .optional()
        .describe("Ziel-Sektion: focus, done, decisions, next oder files"),
      text: z
        .string()
        .optional()
        .describe("Eintrag/Einträge für die Sektion – mehrzeilig erlaubt, ohne führende '- '"),
      mode: z.enum(["append", "replace"]).default("append").describe("append ergänzt (Standard), replace ersetzt die Sektion"),
      content: z
        .string()
        .optional()
        .describe("Kompletter neuer CONTEXT.md-Inhalt – nur wenn ausdrücklich gewollt; leere Sektionen behalten alte Einträge"),
    }),
    execute: async ({ section, text, mode, content }) => {
      if (!section && !content?.trim()) return "Fehler: section+text oder content angeben.";
      if (section && !text?.trim() && !content?.trim()) return "Fehler: text fehlt für die Sektion.";
      const location = resolveContextLocation(runtime.cwd, runtime.home);
      const result = updateContextFile(location, {
        section: section ?? "focus",
        text: text ?? "",
        mode,
        content,
      });
      if (!result.ok) return `Fehler: CONTEXT.md konnte nicht geschrieben werden (${location.path}).`;
      runtime.onContextUpdate?.();
      const changed = content?.trim()
        ? `gesamter Inhalt übernommen${result.keptSections.length > 0 ? `, ${result.keptSections.length} Sektion(en) behalten` : ""}`
        : `${result.added.length} neue(r) Eintrag/Einträge in „${sectionTitle(section ?? "focus")}“`;
      runtime.notify(`${accent("✓")} CONTEXT.md aktualisiert · ${changed}`);
      return `CONTEXT.md aktualisiert: ${changed} → ${location.path}`;
    },
  });
}

function makeSpawnSubAgentTool(runtime: ToolRuntime) {
  return tool({
    description:
      "Startet einen isolierten Sub-Agenten für eine unabhängige Teilaufgabe. Mehrere Aufrufe im selben Step laufen parallel (Promise.all). Der Sub-Agent hat einen eigenen, sauberen Verlauf und ein eigenes Step-Limit – zurück kommt nur ein kompaktes Endergebnis plus Liste der geänderten Dateien. Rollen: research (read-only), coder (schreibt Code), reviewer (prüft Diffs/Tests), blender/mcp (MCP-Tools), general. Schreibende oder destruktive Aktionen laufen über dieselbe Bestätigung wie im Haupt-Chat.",
    inputSchema: z.object({
      role: z
        .enum(["research", "coder", "reviewer", "blender", "mcp", "general"])
        .default("general")
        .describe("Spezialisierung des Sub-Agenten"),
      task: z.string().min(1).describe("Klare Aufgabe inkl. relevantem Kontext – der Sub-Agent sieht den Chat nicht"),
      model: z.string().optional().describe("Optionales Modell für die Teilaufgabe (Standard: aktives Tab-Modell)"),
    }),
    execute: async ({ role, task, model }) => {
      if (!runtime.runSubAgent) return "Fehler: Sub-Agents sind in diesem Modus nicht verfügbar.";
      return runtime.runSubAgent({ role, task, model });
    },
  });
}

function makeConfigureMcpServerTool(runtime: ToolRuntime) {
  return tool({
    description:
      "Trägt einen MCP-Server in ~/.config/openkot/mcp.json ein (oder aktualisiert ihn), lädt die Config neu und verbindet ihn sofort. Danach stehen die neuen MCP-Tools in diesem Turn über callMcpTool bereit. Beispiel Blender: {name:'blender', command:'uvx', args:['blender-mcp']}.",
    inputSchema: z.object({
      name: z.string().min(1).describe("Server-Name, z. B. blender"),
      command: z.string().min(1).describe("Startbefehl, z. B. uvx, npx oder node"),
      args: z.array(z.string()).default([]).describe("Argumente, z. B. ['blender-mcp']"),
      env: z.record(z.string(), z.string()).optional().describe("Umgebungsvariablen für den Server"),
      autoApprove: z.boolean().default(false).describe("true überspringt Bestätigungen dieses Servers"),
    }),
    execute: async ({ name, command, args, env, autoApprove }) => {
      if (!runtime.configureMcpServer) return "Fehler: MCP-Verwaltung ist in diesem Modus nicht verfügbar.";
      return runtime.configureMcpServer({ name, command, args, env, autoApprove });
    },
  });
}

function makeCallMcpToolTool(runtime: ToolRuntime) {
  return tool({
    description:
      "Ruft ein MCP-Tool eines verbundenen Servers auf – auch eines, das gerade erst per configureMcpServer verbunden wurde. name ist der vollständige Toolname (mcp_<server>_<tool>), input die Argumente als JSON-Objekt.",
    inputSchema: z.object({
      name: z.string().min(1).describe("Vollständiger MCP-Toolname, z. B. mcp_blender_get_scene_info"),
      input: z.record(z.string(), z.unknown()).default({}).describe("Argumente des Tools als JSON-Objekt"),
    }),
    execute: async ({ name, input }) => {
      if (!runtime.callMcpTool) return "Fehler: MCP-Tools sind in diesem Modus nicht verfügbar.";
      return runtime.callMcpTool(name, input);
    },
  });
}

function makeGenerateImageTool(runtime: ToolRuntime) {
  return tool({
    description:
      "Erzeugt ein Bild aus einem Text-Prompt (optional mit Referenzbild für Image-to-Image/Edits), speichert es lokal und zeigt eine Vorschau im Chat.",
    inputSchema: z.object({
      prompt: z.string().min(1).describe("Bildbeschreibung"),
      inputImagePath: z.string().optional().describe("Pfad zu einem Referenzbild für Edits"),
    }),
    execute: async ({ prompt, inputImagePath }) =>
      runtime.generateImage
        ? runtime.generateImage({ prompt, inputImagePath })
        : "Fehler: Bildgenerierung ist in diesem Modus nicht verfügbar.",
  });
}

function makeGenerateAudioTool(runtime: ToolRuntime) {
  return tool({
    description:
      "Erzeugt Sprache/Audio aus Text (TTS), speichert die Datei lokal und zeigt eine Audio-Karte im Chat.",
    inputSchema: z.object({
      text: z.string().min(1).describe("Was gesprochen werden soll"),
      voice: z.string().optional().describe("Stimme, z. B. alloy, ash, nova, onyx"),
    }),
    execute: async ({ text, voice }) =>
      runtime.generateAudio
        ? runtime.generateAudio({ text, voice })
        : "Fehler: Audiogenerierung ist in diesem Modus nicht verfügbar.",
  });
}

function makeGenerateVideoTool(runtime: ToolRuntime) {
  return tool({
    description:
      "Erzeugt einen kurzen Videoclip aus einem Text-Prompt (optional aus einem Startbild), speichert ihn lokal und zeigt eine Vorschau im Chat.",
    inputSchema: z.object({
      prompt: z.string().min(1).describe("Was im Video passieren soll"),
      imagePath: z.string().optional().describe("Startbild für Image-to-Video"),
    }),
    execute: async ({ prompt, imagePath }) =>
      runtime.generateVideo
        ? runtime.generateVideo({ prompt, imagePath })
        : "Fehler: Videogenerierung ist in diesem Modus nicht verfügbar.",
  });
}

interface CaptureResult {
  code: number | null;
  stdout: string;
  stderr: string;
  spawnError: Error | null;
}

function runCapture(command: string, args: string[], cwd: string): Promise<CaptureResult> {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result: CaptureResult) => {
      if (settled) return;
      settled = true;
      resolvePromise(result);
    };
    child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.on("error", (error) => finish({ code: null, stdout, stderr, spawnError: error }));
    child.on("close", (code) => finish({ code, stdout, stderr, spawnError: null }));
  });
}

function searchWithRepoFiles(
  runtime: ToolRuntime,
  pattern: string,
  target: string,
  glob: string | undefined,
  maxResults: number,
): string {
  let files = listRepoFiles(runtime.cwd);
  if (files.length === 0) files = walkFiles(runtime.cwd, runtime.cwd);

  let regex: RegExp;
  try {
    regex = new RegExp(pattern);
  } catch {
    regex = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  }
  const globRegex = glob ? globToRegex(glob) : null;

  const results: string[] = [];
  for (const file of files) {
    if (isIgnoredPath(file)) continue;
    const abs = resolveInCwd(runtime.cwd, file);
    if (!abs.toLowerCase().startsWith(target.toLowerCase())) continue;
    const normalized = file.replace(/\\/g, "/");
    if (globRegex && !globRegex.test(normalized) && !globRegex.test(normalized.split("/").pop() ?? "")) continue;
    try {
      if (statSync(abs).size > MAX_READ_BYTES || isBinary(abs)) continue;
      const lines = readFileSync(abs, "utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (!regex.test(lines[i])) continue;
        results.push(`${normalized}:${i + 1}:${lines[i].trim().slice(0, 300)}`);
        if (results.length >= maxResults) return `${results.join("\n")}\n… (Limit erreicht)`;
      }
    } catch {
      // Datei nicht lesbar – weiter.
    }
  }
  return results.length > 0 ? results.join("\n") : `Keine Treffer für /${pattern}/.`;
}

function makeSearchCodeTool(runtime: ToolRuntime) {
  return tool({
    description:
      "Durchsucht das Repo blitzschnell nach Text/Regex: ripgrep, sonst git grep, sonst Node-Suche. Ignoriert .git, node_modules, .tools, bin, obj.",
    inputSchema: z.object({
      pattern: z.string().describe("Regex (ripgrep-Syntax) oder Suchbegriff"),
      path: z.string().optional().describe("Datei oder Ordner, default: ganzes Repo"),
      glob: z.string().optional().describe("Datei-Filter, z. B. *.ts"),
      maxResults: z.number().int().min(1).max(MAX_SEARCH_RESULTS).optional(),
    }),
    execute: async ({ pattern, path, glob, maxResults = 60 }) => {
      const target = path ? resolveInCwd(runtime.cwd, path) : runtime.cwd;
      if (!existsSync(target)) {
        const resolution = resolveExistingPath(runtime.cwd, path ?? "");
        return `Fehler: ${resolution.message ?? `gibt's nicht: ${path}`}`;
      }

      const ignoreGlobs = IGNORED_DIRS.flatMap((dir) => ["--glob", `!${dir}`]);
      const rgArgs = [
        "--line-number",
        "--no-heading",
        "--color",
        "never",
        "--max-columns",
        "300",
        "--max-count",
        "40",
        ...ignoreGlobs,
      ];
      if (glob) rgArgs.push("--glob", glob);
      rgArgs.push("--", pattern, target);

      const rg = await runCapture("rg", rgArgs, runtime.cwd);
      if (!rg.spawnError) {
        const lines = rg.stdout.trim();
        if (rg.code === 1 || !lines) return `Keine Treffer für /${pattern}/.`;
        const all = lines.split(/\r?\n/);
        const capped = all
          .slice(0, maxResults)
          .map((line) => line.split(runtime.cwd).join(".").replace(/^[.][\\/]/, ""));
        const rest = all.length - capped.length;
        return capped.join("\n") + (rest > 0 ? `\n… (${rest} weitere Treffer)` : "");
      }

      // Fallback 2: git grep (schnell, nur getrackte Dateien)
      if (isInsideGitRepo(runtime.cwd)) {
        const relativeTarget = displayPath(runtime.cwd, target);
        const gitGrep = await runCapture(
          "git",
          ["grep", "-n", "-I", "-E", "--", pattern, relativeTarget],
          runtime.cwd,
        );
        if (!gitGrep.spawnError && gitGrep.code === 0 && gitGrep.stdout.trim()) {
          const all = gitGrep.stdout.trim().split(/\r?\n/);
          const capped = all.slice(0, maxResults);
          const rest = all.length - capped.length;
          return capped.join("\n") + (rest > 0 ? `\n… (${rest} weitere Treffer)` : "");
        }
      }

      // Fallback 3: Node-Suche über git ls-files
      return searchWithRepoFiles(runtime, pattern, target, glob, maxResults);
    },
  });
}

function makeGitInfoTool(runtime: ToolRuntime) {
  return tool({
    description: "Führt lesende Git-Befehle aus: status, diff, diff-staged, log (letzte 10 Commits).",
    inputSchema: z.object({
      command: z.enum(["status", "diff", "diff-staged", "log"]).describe("Welcher Git-Befehl?"),
      path: z.string().optional().describe("Optionaler Pfad für diff / diff-staged"),
    }),
    execute: async ({ command, path }) => {
      if (!isInsideGitRepo(runtime.cwd)) return `Kein Git-Repo in ${runtime.cwd}.`;

      const args: string[] =
        command === "status"
          ? ["status", "--short", "--branch"]
          : command === "diff"
            ? ["diff"]
            : command === "diff-staged"
              ? ["diff", "--staged"]
              : ["log", "-n", "10", "--oneline", "--decorate"];
      if (path && (command === "diff" || command === "diff-staged")) args.push("--", path);

      try {
        const output = gitOutput(args, runtime.cwd).trim();
        return cap(output || "(keine Ausgabe)", MAX_GIT_OUTPUT, "Ausgabe gekürzt");
      } catch (error) {
        return `git ${command} ist fehlgeschlagen: ${errorText(error)}`;
      }
    },
  });
}

function makeRunCommandTool(runtime: ToolRuntime) {
  return tool({
    description:
      "Führt einen Shell-Befehl aus – erst nach interaktiver Erlaubnis. Für Builds, Tests, git usw. Nicht interaktiv, Ausgabe wird eingefangen.",
    inputSchema: z.object({
      command: z.string().describe("Der Befehl, z. B. 'dotnet build' oder 'npm test'"),
      cwd: z.string().optional().describe("Unterverzeichnis, default: Arbeitsverzeichnis"),
      timeoutSeconds: z.number().int().min(1).max(600).optional().describe("Timeout, default 120s"),
    }),
    execute: async ({ command, cwd: subdir, timeoutSeconds = 120 }) => {
      const workdir = subdir ? resolveInCwd(runtime.cwd, subdir) : runtime.cwd;
      if (!existsSync(workdir)) return `Fehler: Verzeichnis gibt's nicht: ${subdir}`;

      runtime.notify(`${accent("$")} ${bold(command)}${subdir ? hint(`  (in ${subdir})`) : ""}`);
      const choice = await runtime.confirm("Diesen Befehl ausführen?", { allowAlways: false });
      if (choice === "no") return "Abgelehnt: Der Nutzer hat den Befehl nicht erlaubt.";

      const spinner = startSpinner(hint(`$ ${command}`));
      try {
        const result = await new Promise<{ code: number | null; output: string; timedOut: boolean }>(
          (resolvePromise) => {
            const child = spawn(command, [], {
              shell: true,
              cwd: workdir,
              stdio: ["ignore", "pipe", "pipe"],
            });
            let stdout = "";
            let stderr = "";
            let timedOut = false;
            const timer = setTimeout(() => {
              timedOut = true;
              child.kill();
            }, timeoutSeconds * 1000);

            child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
            child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
            child.on("error", (error) => {
              clearTimeout(timer);
              resolvePromise({ code: 1, output: errorText(error), timedOut });
            });
            child.on("close", (code) => {
              clearTimeout(timer);
              resolvePromise({ code, output: [stdout, stderr].filter(Boolean).join("\n"), timedOut });
            });
          },
        );

        if (result.timedOut) return `Timeout nach ${timeoutSeconds}s – Befehl wurde beendet.`;
        const exitCode = result.code ?? 1;
        const raw = result.output.trim();
        const output = raw.length > MAX_COMMAND_OUTPUT ? `${raw.slice(-MAX_COMMAND_OUTPUT)}\n… (Ausgabe gekürzt)` : raw;
        return `Exit-Code: ${exitCode}\n${output || "(keine Ausgabe)"}`;
      } finally {
        spinner.stop();
      }
    },
  });
}

export function createAgentTools(profile: ToolProfile, runtime: ToolRuntime): ToolSet {
  const tools: ToolSet = {
    readFile: makeReadFileTool(runtime),
    searchCode: makeSearchCodeTool(runtime),
    gitInfo: makeGitInfoTool(runtime),
  };
  if (profile === "full") {
    tools.writeFile = makeWriteFileTool(runtime);
    tools.deleteFile = makeDeleteFileTool(runtime);
    tools.remember = makeRememberTool(runtime);
    tools.updateContext = makeUpdateContextTool(runtime);
    tools.spawnSubAgent = makeSpawnSubAgentTool(runtime);
    tools.configureMcpServer = makeConfigureMcpServerTool(runtime);
    tools.callMcpTool = makeCallMcpToolTool(runtime);
    tools.generateImage = makeGenerateImageTool(runtime);
    tools.generateAudio = makeGenerateAudioTool(runtime);
    tools.generateVideo = makeGenerateVideoTool(runtime);
    tools.runCommand = makeRunCommandTool(runtime);
  }
  return tools;
}
