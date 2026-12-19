import chalk from "chalk";
import { bold, brand } from "../lib/ui.js";
import type { McpServerState, McpSummary } from "../mcp/manager.js";
import { MCP_PRESETS } from "../mcp/presets.js";
import { padAnsi, truncateAnsi, visibleWidth } from "./ansi.js";
import { renderBox } from "./box.js";
import type { Key } from "./term.js";

/** Schwebender MCP-Hub: Server-Status, Presets und Aktionen ohne Screen-Clear. */

export type McpViewMode = "list" | "presets" | "custom";

export interface McpViewState {
  index: number;
  mode: McpViewMode;
  presetIndex: number;
  customDraft: string;
  status: string | null;
  /** Server, dessen Tool-Liste aufgeklappt ist. */
  detailServer: string | null;
  /** Zweistufiges Löschen: erster [D]-Druck merkt vor. */
  pendingDelete: string | null;
}

export function createMcpViewState(): McpViewState {
  return { index: 0, mode: "list", presetIndex: 0, customDraft: "", status: null, detailServer: null, pendingDelete: null };
}

export type McpKeyAction =
  | { type: "none" }
  | { type: "close" }
  | { type: "toggle"; name: string }
  | { type: "reconnect"; name: string }
  | { type: "delete"; name: string }
  | { type: "edit-config"; name?: string }
  | { type: "add-preset"; presetId: string }
  | { type: "add-custom"; draft: string }
  | { type: "connect-blender" };

const hairline = (text: string): string => brand.hairline(text);
const selectionBg = (text: string): string => brand.selection(text);

function headerLine(left: string, right: string, inner: number): string {
  const rightText = chalk.gray(right);
  const gap = Math.max(1, inner - visibleWidth(left) - visibleWidth(rightText) - 2);
  return padAnsi(` ${left}${" ".repeat(gap)}${rightText} `, inner);
}

function statusStyle(status: McpServerState["status"]): (text: string) => string {
  if (status === "connected") return chalk.green;
  if (status === "error") return brand.coral;
  if (status === "disabled") return chalk.gray;
  return brand.sand;
}

function statusLabel(state: McpServerState): string {
  if (state.status === "connected") return `${state.tools.length} Tools`;
  if (state.status === "disabled") return "deaktiviert";
  if (state.status === "error") return truncateAnsi(state.error ?? "Fehler", 26);
  return "verbinde …";
}

function targetOf(state: McpServerState): string {
  const config = state.config;
  return config.transport === "stdio" ? [config.command, ...config.args].filter(Boolean).join(" ") : (config.url ?? "");
}

/** Reine Tastenlogik: mutiert den View-State und liefert die auszuführende Aktion. */
export function handleMcpKey(state: McpViewState, key: Key, servers: readonly McpServerState[]): McpKeyAction {
  if (state.mode === "presets") {
    switch (key.name) {
      case "escape":
        state.mode = "list";
        state.status = null;
        return { type: "none" };
      case "up":
        state.presetIndex = (state.presetIndex - 1 + MCP_PRESETS.length) % MCP_PRESETS.length;
        return { type: "none" };
      case "down":
        state.presetIndex = (state.presetIndex + 1) % MCP_PRESETS.length;
        return { type: "none" };
      case "enter": {
        const preset = MCP_PRESETS[state.presetIndex];
        if (!preset) return { type: "none" };
        if (preset.id === "custom") {
          state.mode = "custom";
          state.customDraft = "";
          state.status = null;
          return { type: "none" };
        }
        return { type: "add-preset", presetId: preset.id };
      }
      default:
        return { type: "none" };
    }
  }

  if (state.mode === "custom") {
    switch (key.name) {
      case "escape":
        state.mode = "presets";
        state.status = null;
        return { type: "none" };
      case "enter":
        return state.customDraft.trim() ? { type: "add-custom", draft: state.customDraft.trim() } : { type: "none" };
      case "char":
        state.customDraft += key.text ?? "";
        return { type: "none" };
      case "paste":
        state.customDraft += (key.text ?? "").replace(/\r\n|\r|\n/g, " ");
        return { type: "none" };
      case "backspace":
        state.customDraft = state.customDraft.slice(0, -1);
        return { type: "none" };
      case "ctrl-u":
        state.customDraft = "";
        return { type: "none" };
      default:
        return { type: "none" };
    }
  }

  const selected = servers[Math.min(state.index, Math.max(0, servers.length - 1))];
  switch (key.name) {
    case "escape":
    case "ctrl-c":
      if (state.detailServer) {
        state.detailServer = null;
        return { type: "none" };
      }
      if (state.pendingDelete) {
        state.pendingDelete = null;
        state.status = null;
        return { type: "none" };
      }
      return { type: "close" };
    case "up":
      state.index = servers.length === 0 ? 0 : (state.index - 1 + servers.length) % servers.length;
      return { type: "none" };
    case "down":
      state.index = servers.length === 0 ? 0 : (state.index + 1) % servers.length;
      return { type: "none" };
    case "enter":
      return selected ? { type: "toggle", name: selected.name } : { type: "none" };
    case "tab":
      state.mode = "presets";
      state.presetIndex = 0;
      return { type: "none" };
    case "char": {
      const text = (key.text ?? "").toLowerCase();
      // Blender-1-Klick geht immer – auch ohne markierten Server.
      if (text === "b") return { type: "connect-blender" };
      if (!selected) {
        if (text === "+" || text === "p") {
          state.mode = "presets";
          state.presetIndex = 0;
        }
        return { type: "none" };
      }
      if (text === "r") return { type: "reconnect", name: selected.name };
      if (text === "t") {
        state.detailServer = state.detailServer === selected.name ? null : selected.name;
        return { type: "none" };
      }
      if (text === "d") {
        if (state.pendingDelete === selected.name) {
          state.pendingDelete = null;
          return { type: "delete", name: selected.name };
        }
        state.pendingDelete = selected.name;
        state.status = `Nochmal [D] löscht ${selected.name} aus ${selected.config.source}.`;
        return { type: "none" };
      }
      if (text === "e") return { type: "edit-config", name: selected.name };
      if (text === "+" || text === "p") {
        state.mode = "presets";
        state.presetIndex = 0;
      }
      return { type: "none" };
    }
    default:
      return { type: "none" };
  }
}

export interface McpHubInput {
  servers: readonly McpServerState[];
  summary: McpSummary;
  sources: readonly string[];
  errors: readonly string[];
  state: McpViewState;
  width: number;
  height?: number;
}

/** Rendert das MCP-Hub-Modal im Espresso-Amber-Gold-Stil. */
export function renderMcpHub(input: McpHubInput): string[] {
  const { servers, summary, state, width } = input;
  const boxWidth = Math.min(96, Math.max(60, width - 10));
  const inner = boxWidth - 2;
  const rows: string[] = [];
  const budget = Math.max(5, Math.min(10, (input.height ?? 30) - 14));

  if (state.mode === "presets") {
    rows.push(headerLine(bold(brand.white("PRESET HINZUFÜGEN")), "Enter fügt hinzu · Esc zurück", inner));
    rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
    for (const [index, preset] of MCP_PRESETS.entries()) {
      const active = index === state.presetIndex;
      const marker = active ? brand.amber("▸") : " ";
      const label = active ? bold(brand.white(preset.label)) : brand.white(preset.label);
      const line = ` ${marker} ${label}  ${chalk.gray(preset.description)}`;
      rows.push(active ? selectionBg(padAnsi(truncateAnsi(line, inner), inner)) : padAnsi(truncateAnsi(line, inner), inner));
    }
    if (state.status) {
      rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
      rows.push(padAnsi(` ${brand.sand(truncateAnsi(state.status, inner - 3))}`, inner));
    }
    rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
    rows.push(padAnsi(chalk.gray(" ↑↓ wählen · Enter hinzufügen · Esc zurück"), inner));
    return renderBox("MCP-HUB", rows, boxWidth);
  }

  if (state.mode === "custom") {
    rows.push(headerLine(bold(brand.white("CUSTOM SERVER")), "Esc zurück", inner));
    rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
    rows.push(
      padAnsi(` ${brand.amber("›")} ${brand.white(state.customDraft)}${brand.amber("▏")}`, inner),
    );
    rows.push(
      padAnsi(chalk.gray(" Format: name command [args…]  oder  name https://host/mcp"), inner),
    );
    if (state.status) rows.push(padAnsi(` ${brand.sand(truncateAnsi(state.status, inner - 3))}`, inner));
    rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
    rows.push(padAnsi(chalk.gray(" Enter speichert & verbindet · Esc zurück"), inner));
    return renderBox("MCP-HUB", rows, boxWidth);
  }

  // ── Server-Liste
  rows.push(
    headerLine(
      bold(brand.white("SERVER")),
      `${summary.connected}/${summary.enabled} verbunden · ${summary.tools} Tools`,
      inner,
    ),
  );
  rows.push(
    padAnsi(
      ` ${brand.amber("[B]")} ${brand.white("Blender MCP verbinden")} ${chalk.gray("(uvx blender-mcp)")}`,
      inner,
    ),
  );
  rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
  if (servers.length === 0) {
    rows.push(padAnsi(chalk.gray(" Keine MCP-Server konfiguriert – [P] öffnet die Presets."), inner));
  } else {
    const start = Math.max(0, Math.min(state.index - Math.floor(budget / 2), Math.max(0, servers.length - budget)));
    for (const [offset, server] of servers.slice(start, start + budget).entries()) {
      const index = start + offset;
      const active = index === state.index;
      const marker = active ? brand.amber("▸") : " ";
      const tone = statusStyle(server.status);
      // Feste Statusspalte, damit die Liste ruhig und bündig bleibt.
      const status = tone(truncateAnsi(statusLabel(server), 24).padEnd(24));
      const transport = chalk.gray(server.config.transport.padEnd(5));
      const name = active ? bold(brand.white(server.name.padEnd(16))) : brand.white(server.name.padEnd(16));
      const line = ` ${marker} ${name} ${transport} ${status}`;
      rows.push(active ? selectionBg(padAnsi(truncateAnsi(line, inner), inner)) : padAnsi(truncateAnsi(line, inner), inner));
      const target = chalk.gray(`     ${targetOf(server)}`);
      rows.push(padAnsi(truncateAnsi(target, inner), inner));
      // Crash-Diagnose: letzte stderr-Zeile des Servers direkt im Hub.
      if (server.status === "error" && server.logs && server.logs.length > 0) {
        rows.push(padAnsi(chalk.red(truncateAnsi(`     ! ${server.logs.at(-1)}`, inner)), inner));
      }
    }
    if (servers.length > budget) rows.push(padAnsi(chalk.gray(`   ${state.index + 1} von ${servers.length}`), inner));
  }

  const detail = state.detailServer ? servers.find((server) => server.name === state.detailServer) : null;
  if (detail) {
    rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
    rows.push(padAnsi(` ${brand.amber("TOOLS")} ${brand.white(detail.name)} ${chalk.gray(`· ${detail.tools.length}`)}`, inner));
    if (detail.tools.length === 0) rows.push(padAnsi(chalk.gray(" (noch keine Tools geladen)"), inner));
    for (const tool of detail.tools.slice(0, 12)) rows.push(padAnsi(chalk.gray(`   - ${truncateAnsi(tool, inner - 6)}`), inner));
    if (detail.tools.length > 12) rows.push(padAnsi(chalk.gray(`   +${detail.tools.length - 12} weitere`), inner));
  }

  if (state.status) {
    rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
    rows.push(padAnsi(` ${brand.sand(truncateAnsi(state.status, inner - 3))}`, inner));
  }
  for (const error of input.errors.slice(0, 2)) {
    rows.push(padAnsi(` ${brand.coral(truncateAnsi(`Config-Fehler: ${error}`, inner - 3))}`, inner));
  }
  if (input.sources.length > 0) {
    rows.push(padAnsi(chalk.gray(` ${truncateAnsi(`Config: ${input.sources.join(" · ")}`, inner - 2)}`), inner));
  }

  rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
  rows.push(
    padAnsi(
      ` ${brand.amber("[Enter]")} ${chalk.gray("an/aus")}  ${brand.amber("[R]")} ${chalk.gray("reconnect")}  ${brand.amber("[T]")} ${chalk.gray("Tools")}  ${brand.amber("[D]")} ${chalk.gray("löschen")}  ${brand.amber("[E]")} ${chalk.gray("mcp.json")}`,
      inner,
    ),
  );
  rows.push(
    padAnsi(
      ` ${brand.amber("[P]")} ${chalk.gray("Preset hinzufügen")}  ${brand.amber("[B]")} ${chalk.gray("Blender")}  ${chalk.gray("↑↓ wählen · [Esc] schließen")}`,
      inner,
    ),
  );
  return renderBox("MCP-HUB", rows, boxWidth);
}
