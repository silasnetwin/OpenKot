import chalk from "chalk";
import { homedir } from "node:os";
import type { FileChange } from "../lib/git.js";
import { brand } from "../lib/ui.js";
import { padAnsi, truncateAnsi, visibleWidth } from "./ansi.js";
import { renderBox, statRow } from "./box.js";
import type { ServiceStatus } from "./services.js";
import {
  contextBar,
  formatClock,
  formatDuration,
  formatSpeed,
  formatTokens,
  sparkline,
  type AgentStatus,
  type SessionStats,
} from "./stats.js";

export const SIDEBAR_WIDTH = 38;
/** Ab dieser Terminalbreite erscheint die Sidebar (Spec). */
export const SIDEBAR_MIN_COLUMNS = 100;

const hairline = chalk.hex("#3B342B");

function statusColor(status: AgentStatus): (text: string) => string {
  if (status === "Bereit") return chalk.green;
  if (status === "Abgebrochen") return chalk.red;
  if (status === "Bricht ab…") return chalk.yellow;
  if (status.startsWith("Tool:")) return brand.sand;
  return brand.amber;
}

export function formatStatus(status: AgentStatus): string {
  return statusColor(status)(status);
}

function statusDot(status: AgentStatus): string {
  if (status === "Bereit") return chalk.green("●");
  if (status === "Abgebrochen") return chalk.red("●");
  return brand.amber("●");
}

/** Farbampel für den Kontext-Balken: Gold → Amber → Korallrot ab 85 %. */
export function contextColor(percent: number): (text: string) => string {
  if (percent >= 85) return brand.coral;
  if (percent >= 60) return brand.amber;
  return brand.sand;
}

function bold(value: string): string {
  return chalk.bold(value);
}

export function shortenHome(path: string): string {
  const home = homedir();
  if (path.toLowerCase().startsWith(home.toLowerCase())) {
    const rest = path.slice(home.length).replace(/^[\\/]+/, "");
    return rest ? `~/${rest}` : "~";
  }
  return path;
}

/** Gedämpfte Trennlinie im Sidebar-Panel. */
function rule(width: number): string {
  return hairline("─".repeat(Math.max(1, width)));
}

/** Eine Sektions-Überschrift in Amber. */
function sectionLabel(label: string): string {
  return brand.amber(label);
}

/** Laufender Sub-Agent für die Sidebar-Telemetrie. */
export interface SubAgentIndicator {
  role: string;
  task: string;
  /** Aktuell laufendes Tool (null = denkt nach). */
  tool?: string | null;
  startedAt: number;
}

export interface SidebarInfo {
  stats: SessionStats;
  title: string;
  services: ServiceStatus[];
  /** Offene Änderungen im Repo (▸ ÄNDERUNGEN). */
  changes?: FileChange[];
  branch?: string | null;
  /** Ziel-Branch für „feat/... → main“. */
  baseBranch?: string | null;
  /** Aktive Sub-Agents (▸ SUB-AGENTS). */
  subAgents?: SubAgentIndicator[];
}

/**
 * Rechtes Clean-Panel: Session-Titel, Kontext, Live-Telemetrie und Dienste –
 * ohne Kästchen, nur mit feinen Trennlinien und ruhiger Hierarchie.
 */
export function renderSidebarPanel(info: SidebarInfo, width = SIDEBAR_WIDTH, height = Number.POSITIVE_INFINITY): string[] {
  const { stats } = info;
  const inner = Math.max(8, width - 2);
  const lines: string[] = [];

  // ── Kopf: Marke, Titel, Modell
  lines.push(` ${brand.amber("◆")} ${bold(brand.white("openKot"))}`);
  lines.push(` ${bold(brand.white(truncateAnsi(info.title, inner)))}`);
  lines.push(` ${chalk.gray(truncateAnsi(`${stats.model.provider} · ${stats.model.model}`, inner))}`);
  lines.push(rule(width));

  // ── Kontext
  const percent = stats.contextPercent;
  lines.push(sectionLabel(" ▸ KONTEXT"));
  lines.push(
    padAnsi(
      ` ${contextColor(percent)(contextBar(percent, Math.max(8, inner - 9)))} ${bold(brand.white(`${Math.round(percent)}%`))} ${chalk.gray("used")}`,
      width,
    ),
  );
  lines.push(
    statRow(
      "Tokens",
      `${bold(brand.white(formatTokens(stats.contextTokens)))} ${chalk.gray(`/ ${formatTokens(stats.contextMax)}`)}`,
      width,
    ),
  );
  lines.push(rule(width));

  // ── Live-Telemetrie
  const ttft = stats.ttftMs();
  const eta = stats.etaMs();
  const spark = sparkline(stats.recentSpeeds, Math.max(6, inner - 10));
  lines.push(sectionLabel(" ▸ SPEED"));
  lines.push(statRow("Zeit", bold(brand.white(formatClock(stats.elapsedMs()))), width));
  lines.push(
    statRow(
      "Speed",
      `${bold(brand.amber(formatSpeed(stats.liveTokensPerSecond())))} ${chalk.gray(`Ø ${stats.averageTokensPerSecond()?.toFixed(1) ?? "–"}`)}`,
      width,
    ),
  );
  lines.push(statRow("Think", stats.think ? brand.amber("AN") : chalk.gray("AUS (Fast)"), width));
  lines.push(statRow("Verlauf", spark ? brand.sand(spark) : chalk.gray("–"), width));
  lines.push(statRow("TTFT", bold(brand.white(ttft === null ? "–" : formatDuration(ttft))), width));
  lines.push(
    statRow(
      "ETA",
      bold(
        brand.white(
          !stats.isTurnActive ? "–" : eta === null ? "…" : eta <= 0 ? "gleich" : formatClock(eta),
        ),
      ),
      width,
    ),
  );
  lines.push(statRow("Tools", bold(brand.white(String(stats.toolCalls))), width));
  lines.push(rule(width));

  // ── Sub-Agents: laufende Worker mit Spinner und aktuellem Tool
  const subAgents = info.subAgents ?? [];
  if (subAgents.length > 0) {
    const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
    const spinner = frames[Math.floor(Date.now() / 100) % frames.length];
    lines.push(sectionLabel(` ▸ SUB-AGENTS (${subAgents.length} aktiv)`));
    for (const agent of subAgents.slice(0, 4)) {
      const seconds = Math.max(0, Math.round((Date.now() - agent.startedAt) / 1000));
      const label = agent.tool ? `${agent.tool} · ${agent.task}` : agent.task;
      lines.push(
        padAnsi(
          ` ${brand.amber(spinner)} ${brand.white(agent.role)} ${chalk.gray(truncateAnsi(label, Math.max(8, inner - 16)))} ${chalk.gray(`${seconds}s`)}`,
          width,
        ),
      );
    }
    if (subAgents.length > 4) lines.push(` ${chalk.gray(`+${subAgents.length - 4} weitere`)}`);
    lines.push(rule(width));
  }

  // ── Änderungen: Branch → Basis mit ±Summe, dann die Dateien
  const changes = info.changes ?? [];
  const added = changes.reduce((sum, change) => sum + change.added, 0);
  const removed = changes.reduce((sum, change) => sum + change.removed, 0);
  lines.push(sectionLabel(" ▸ ÄNDERUNGEN"));
  if (changes.length === 0) {
    lines.push(` ${chalk.gray("sauber – keine offenen Änderungen")}`);
  } else {
    const branch = info.branch ?? "repo";
    const base = info.baseBranch ?? "main";
    lines.push(
      padAnsi(
        ` ${brand.sand(truncateAnsi(branch, Math.max(8, inner - 16)))} ${chalk.gray("→")} ${chalk.gray(base)} ${chalk.green(`+${added}`)} ${brand.coral(`−${removed}`)}`,
        width,
      ),
    );
    const shown = changes.slice(0, 5);
    for (const change of shown) {
      const status =
        change.status === "neu" || change.status.startsWith("?")
          ? brand.amber("neu")
          : brand.sand(change.status.padEnd(2).slice(0, 2));
      const pathWidth = Math.max(6, inner - 14);
      lines.push(
        padAnsi(
          ` ${status} ${brand.white(truncateAnsi(change.path, pathWidth))} ${chalk.green(`+${change.added}`)} ${brand.coral(`−${change.removed}`)}`,
          width,
        ),
      );
    }
    if (changes.length > shown.length) {
      lines.push(` ${chalk.gray(`+${changes.length - shown.length} weitere · /diff`)}`);
    }
  }
  lines.push(rule(width));

  // ── Dienste & MCP
  lines.push(sectionLabel(" ▸ DIENSTE"));
  if (info.services.length === 0) {
    lines.push(` ${chalk.gray("… prüfe Dienste")}`);
  } else {
    for (const service of info.services) {
      const dot =
        service.tone === "muted"
          ? chalk.gray("●")
          : service.tone === "warn"
            ? brand.amber("●")
            : service.ok
              ? chalk.green("●")
              : chalk.red("●");
      const detail = service.detail ? chalk.gray(` ${service.detail}`) : "";
      lines.push(` ${dot} ${brand.white(service.name)}${detail}`);
    }
  }

  const padded = lines.map((line) => padAnsi(line, width));
  return height === Number.POSITIVE_INFINITY ? padded : padded.slice(0, Math.max(0, height));
}

export interface TopBarInfo {
  title: string;
  branch: string | null;
  status: AgentStatus;
  /** Wie viele Zeilen im Log zurückgescrollt ist (PageUp/PageDown). */
  scrolledBack?: number;
}

/** Obere Leiste des Chat-Bereichs: Session-Titel + Branch links, Live-Status rechts. */
export function renderTopBar(info: TopBarInfo, width: number): string {
  const left = `${brand.amber("◆")} ${bold(brand.white(truncateAnsi(info.title, Math.max(8, width - 30))))}  ${
    info.branch ? brand.sand(`⎇ ${info.branch}`) : chalk.gray("⎇ kein Repo")
  }`;
  const right = `${statusDot(info.status)} ${formatStatus(info.status)}${
    info.scrolledBack ? chalk.gray(` ↑${info.scrolledBack}`) : ""
  }`;
  const gap = Math.max(1, width - visibleWidth(left) - visibleWidth(right) - 2);
  return ` ${left}${" ".repeat(gap)}${right} `;
}

export interface FooterInfo {
  folder: string;
  branch: string | null;
  stats: SessionStats;
}

/** Einzeilige Footer-Bar unter der Eingabe: Pfad:Branch links, Tokens + Ctrl+P rechts. */
export function renderFooterBar(info: FooterInfo, width: number): string {
  const path = shortenHome(info.folder);
  const left = `${brand.sand(path)}${chalk.gray(":")}${info.branch ? brand.amber(info.branch) : chalk.gray("–")}`;
  const right = `${bold(brand.white(formatTokens(info.stats.contextTokens)))} ${chalk.gray(
    `(${Math.round(info.stats.contextPercent)}%)`,
  )}  ${chalk.gray("·")}  ${brand.amber("Ctrl+P")} ${chalk.gray("Befehle")}`;
  const gap = Math.max(1, width - visibleWidth(left) - visibleWidth(right) - 2);
  return ` ${left}${" ".repeat(gap)}${right} `;
}

/** Ausführliche Session-Statistik für /stats – als Kästchen im Chat-Log. */
export function renderStatsReport(stats: SessionStats, width = Math.min(76, SIDEBAR_WIDTH + 26)): string[] {
  const inner = width - 2;
  const rows = [
    statRow("Turns", bold(brand.white(String(stats.turns))), inner),
    statRow("Zeit", bold(brand.white(formatClock(stats.elapsedMs()))), inner),
    statRow(
      "Tokens",
      `${bold(brand.white(formatTokens(stats.sessionInputTokens)))} in ${chalk.gray("·")} ${bold(brand.white(formatTokens(stats.sessionOutputTokens)))} out ${chalk.gray("·")} ${brand.sand(formatTokens(stats.totalSessionTokens))} total`,
      inner,
    ),
    statRow("Speed", `${bold(brand.white(formatSpeed(stats.averageTokensPerSecond())))} ${chalk.gray("Ø")}`, inner),
    statRow("TTFT", bold(brand.white(formatDuration(stats.averageTtftMs() ?? 0))), inner),
    statRow(
      "Kontext",
      `${bold(brand.white(formatTokens(stats.contextTokens)))} ${chalk.gray(`/ ${formatTokens(stats.contextMax)} (${Math.round(stats.contextPercent)}%)`)}`,
      inner,
    ),
    statRow("Tools", bold(brand.white(`${stats.toolCalls} Calls`)), inner),
    statRow("Kosten", bold(brand.white(stats.costLabel())), inner),
  ];
  return renderBox("SESSION-STATISTIK", rows, width);
}
