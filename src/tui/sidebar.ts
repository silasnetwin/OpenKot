import chalk from "chalk";
import { homedir } from "node:os";
import { EFFORT_INFO } from "../agent/config.js";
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
  progressBar,
  sparkline,
  taskBar,
  type AgentStatus,
  type SessionStats,
} from "./stats.js";

export const SIDEBAR_WIDTH = 38;
/** Ab dieser Terminalbreite erscheint die Sidebar (Spec). */
export const SIDEBAR_MIN_COLUMNS = 100;

const hairline = (text: string): string => brand.hairline(text);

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

/** Ein Task der aktiven mehrstufigen Task-Liste. */
export interface TaskIndicator {
  title: string;
  status: "open" | "active" | "done";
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
  /** Erkannte Task-Liste (▸ TASKS). */
  tasks?: TaskIndicator[];
}

/**
 * Rechtes Clean-Panel: Session-Titel, Kontext, Live-Telemetrie und Dienste –
 * ohne Kästchen, nur mit feinen Trennlinien und ruhiger Hierarchie.
 */
export function renderSidebarPanel(info: SidebarInfo, width = SIDEBAR_WIDTH, height = Number.POSITIVE_INFINITY): string[] {
  const { stats } = info;
  const inner = Math.max(8, width - 2);
  const budget = Number.isFinite(height) ? Math.max(0, Math.floor(height)) : Number.POSITIVE_INFINITY;
  /** Bei knapper Höhe fallen sekundäre Speed-Zeilen zuerst weg. */
  const compact = budget < 30;

  // ── Kopf: Marke, Titel, Modell
  const headBlock: string[] = [
    ` ${brand.amber("◆")} ${bold(brand.white("openKot"))}`,
    ` ${bold(brand.white(truncateAnsi(info.title, inner)))}`,
    ` ${chalk.gray(truncateAnsi(`${stats.model.provider} · ${stats.model.model}`, inner))}`,
    rule(width),
  ];

  // ── Kontext: CTX: 34% [▪▪▪▫▫▫▫▫] – live aus den Step-Usages
  const percent = stats.contextPercent;
  const contextBlock: string[] = [
    sectionLabel(" ▸ KONTEXT"),
    padAnsi(
      ` ${chalk.gray("CTX:")} ${bold(brand.white(`${Math.round(percent)}%`))} ${contextColor(percent)(`[${contextBar(percent, 8)}]`)}`,
      width,
    ),
    statRow(
      "Tokens",
      `${bold(brand.white(formatTokens(stats.contextTokens)))} ${chalk.gray(`/ ${formatTokens(stats.contextMax)}`)}`,
      width,
    ),
    statRow("Kosten", bold(brand.white(stats.costLabel())), width),
    rule(width),
  ];

  // ── Live-Telemetrie: Think immer sichtbar, Details nur mit Platz
  const ttft = stats.ttftMs();
  const eta = stats.etaMs();
  const spark = sparkline(stats.recentSpeeds, Math.max(6, inner - 10));
  const speedBlock: string[] = [
    sectionLabel(" ▸ SPEED"),
    statRow("Zeit", bold(brand.white(formatClock(stats.elapsedMs()))), width),
    statRow(
      "Speed",
      `${bold(brand.amber(formatSpeed(stats.liveTokensPerSecond())))} ${chalk.gray(`Ø ${stats.averageTokensPerSecond()?.toFixed(1) ?? "–"}`)}`,
      width,
    ),
    statRow("Think", stats.effectiveThink ? brand.amber("AN") : chalk.gray("AUS (Fast)"), width),
  ];
  // Denktiefe dezent nur, wenn sie vom Standard abweicht – und nie
  // widersprüchlich zur Think-Zeile: ohne Denkmodus steht es dabei.
  if (stats.effort !== "medium") {
    const suffix = !stats.effectiveThink && (stats.effort === "high" || stats.effort === "max") ? " · ohne Think" : "";
    speedBlock.push(
      statRow("Denktiefe", `${brand.amber(EFFORT_INFO[stats.effort].short)}${chalk.gray(suffix)}`, width),
    );
  }
  if (!compact) {
    speedBlock.push(
      statRow("Verlauf", spark ? brand.sand(spark) : chalk.gray("–"), width),
      statRow("TTFT", bold(brand.white(ttft === null ? "–" : formatDuration(ttft))), width),
      statRow(
        "ETA",
        bold(
          brand.white(!stats.isTurnActive ? "–" : eta === null ? "…" : eta <= 0 ? "gleich" : formatClock(eta)),
        ),
        width,
      ),
      statRow("Tools", bold(brand.white(String(stats.toolCalls))), width),
    );
  }
  speedBlock.push(rule(width));

  // ── Fortschritt: Step-Balken, laufendes Tool und Bestätigungs-Warteschlange
  const progressBlock: string[] = [];
  const liveTool = stats.liveToolLine();
  if (stats.isTurnActive && (stats.step > 0 || liveTool)) {
    progressBlock.push(sectionLabel(" ▸ FORTSCHRITT"));
    if (stats.pendingConfirm) {
      // Unübersehbar: das Tool hängt gerade an der Ja/Nein-Bestätigung.
      progressBlock.push(
        padAnsi(` ${brand.amber("▸")} ${chalk.bold(brand.amber("Wartet auf Bestätigung (J/N)"))}`, width),
      );
    } else if (liveTool) {
      progressBlock.push(
        padAnsi(
          ` ${brand.amber("▸")} ${bold(brand.white(truncateAnsi(liveTool, Math.max(8, inner - 3))))}`,
          width,
        ),
      );
      // Abbruch-Hinweis in eigener Zeile: bleibt auch bei 38 Spalten lesbar.
      progressBlock.push(padAnsi(`   ${chalk.gray("Esc zum Abbrechen")}`, width));
    }
    if (stats.step > 0) {
      const total = Math.max(stats.stepBudget, stats.step);
      const stepText = `${stats.step}/${total}`;
      const taskText = truncateAnsi("Schritt", Math.max(6, inner - 14));
      // Balkenbreite so wählen, dass Step-Zahl und Aufgabe in die Zeile passen.
      const cells = Math.max(4, inner - visibleWidth(stepText) - visibleWidth(taskText) - 4);
      progressBlock.push(
        padAnsi(
          ` ${brand.amber(progressBar(stats.step, total, cells))} ${bold(brand.white(stepText))} ${chalk.gray(taskText)}`,
          width,
        ),
      );
    }
    progressBlock.push(rule(width));
  }

  // ── TASKS: erkannte mehrstufige Task-Liste mit Fortschritt
  const tasks = info.tasks ?? [];
  const taskBlock: string[] = [];
  if (tasks.length > 0) {
    const done = tasks.filter((task) => task.status === "done").length;
    const total = tasks.length;
    const percent = Math.round((done / total) * 100);
    taskBlock.push(
      sectionLabel(
        done === total ? ` ▸ TASKS ${chalk.green("✓")} ${done}/${total} erledigt` : ` ▸ TASKS (${done}/${total})`,
      ),
    );
    taskBlock.push(
      padAnsi(
        ` ${brand.amber(`[${taskBar(done, total, Math.min(14, Math.max(6, inner - 10)))}]`)} ${bold(brand.white(`${percent}%`))}`,
        width,
      ),
    );
    const maxRows = compact ? 2 : 5;
    for (const task of tasks.slice(0, maxRows)) {
      const icon =
        task.status === "done" ? chalk.green("✓") : task.status === "active" ? brand.amber("▸") : chalk.gray("•");
      const label =
        task.status === "done"
          ? chalk.gray(task.title)
          : task.status === "active"
            ? bold(brand.white(task.title))
            : brand.label(task.title);
      taskBlock.push(padAnsi(` ${icon} ${truncateAnsi(label, Math.max(8, inner - 4))}`, width));
    }
    if (tasks.length > maxRows) taskBlock.push(` ${chalk.gray(`+${tasks.length - maxRows} weitere`)}`);
    taskBlock.push(rule(width));
  }

  // ── Sub-Agents: laufende Worker (flexibel – darf DIENSTE nie verdrängen)
  const subAgents = info.subAgents ?? [];
  const subAgentBlock: string[] = [];
  if (subAgents.length > 0) {
    const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
    const spinner = frames[Math.floor(Date.now() / 100) % frames.length];
    subAgentBlock.push(sectionLabel(` ▸ SUB-AGENTS (${subAgents.length} aktiv)`));
    const maxRows = compact ? 2 : 4;
    for (const agent of subAgents.slice(0, maxRows)) {
      const seconds = Math.max(0, Math.round((Date.now() - agent.startedAt) / 1000));
      const label = agent.tool ? `${agent.tool} · ${agent.task}` : agent.task;
      subAgentBlock.push(
        padAnsi(
          ` ${brand.amber(spinner)} ${brand.white(agent.role)} ${chalk.gray(truncateAnsi(label, Math.max(8, inner - 16)))} ${chalk.gray(`${seconds}s`)}`,
          width,
        ),
      );
    }
    if (subAgents.length > maxRows) subAgentBlock.push(` ${chalk.gray(`+${subAgents.length - maxRows} weitere`)}`);
    subAgentBlock.push(rule(width));
  }

  // ── Änderungen: Branch → Basis mit ±Summe, dann die Dateien (flexibel)
  const changes = info.changes ?? [];
  const added = changes.reduce((sum, change) => sum + change.added, 0);
  const removed = changes.reduce((sum, change) => sum + change.removed, 0);
  const changesBlock: string[] = [sectionLabel(" ▸ ÄNDERUNGEN")];
  if (changes.length === 0) {
    changesBlock.push(` ${chalk.gray("sauber – keine offenen Änderungen")}`);
  } else {
    const branch = info.branch ?? "repo";
    const base = info.baseBranch ?? "main";
    changesBlock.push(
      padAnsi(
        ` ${brand.sand(truncateAnsi(branch, Math.max(8, inner - 16)))} ${chalk.gray("→")} ${chalk.gray(base)} ${chalk.green(`+${added}`)} ${brand.coral(`−${removed}`)}`,
        width,
      ),
    );
    const shown = changes.slice(0, compact ? 3 : 5);
    for (const change of shown) {
      const status =
        change.status === "neu" || change.status.startsWith("?")
          ? brand.amber("neu")
          : brand.sand(change.status.padEnd(2).slice(0, 2));
      const pathWidth = Math.max(6, inner - 14);
      changesBlock.push(
        padAnsi(
          ` ${status} ${brand.white(truncateAnsi(change.path, pathWidth))} ${chalk.green(`+${change.added}`)} ${brand.coral(`−${change.removed}`)}`,
          width,
        ),
      );
    }
    if (changes.length > shown.length) {
      changesBlock.push(` ${chalk.gray(`+${changes.length - shown.length} weitere · /diff`)}`);
    }
  }
  changesBlock.push(rule(width));

  // ── Dienste & MCP – immer zuletzt und mit reserviertem Platz
  const servicesBlock: string[] = [sectionLabel(" ▸ DIENSTE")];
  if (info.services.length === 0) {
    servicesBlock.push(` ${chalk.gray("… prüfe Dienste")}`);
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
      // Auf die Panelbreite kürzen: lange Details (MCP-Server, Endpunkte) dürfen
      // die Sidebar nicht überlaufen.
      const label = truncateAnsi(`${brand.white(service.name)}${detail}`, Math.max(4, inner - 3));
      servicesBlock.push(` ${dot} ${label}`);
    }
  }

  // ── Zeilen-Layout: feste Blöcke oben, DIENSTE unten reserviert,
  //    SUB-AGENTS/ÄNDERUNGEN teilen sich nur den Platz dazwischen.
  const out: string[] = [];
  let remaining = budget;
  const take = (block: string[], reserve = 0): void => {
    if (block.length === 0 || remaining <= reserve) return;
    const room = Math.min(block.length, remaining - reserve);
    if (room <= 0) return;
    out.push(...block.slice(0, room));
    remaining -= room;
  };

  take(headBlock);
  take(contextBlock);
  take(speedBlock);
  take(progressBlock);
  take(taskBlock);
  const servicesReserve = Math.min(servicesBlock.length, remaining);
  // Änderungen bekommen mindestens zwei Zeilen, wenn danach noch Platz für
  // einen Sub-Agent-Eintrag bleibt – so verdrängt beides nie die Dienste.
  const changesMinimum = Math.min(
    changesBlock.length,
    Math.max(0, remaining - servicesReserve - 2),
  );
  take(subAgentBlock, servicesReserve + changesMinimum);
  take(changesBlock, servicesReserve);
  out.push(...servicesBlock.slice(0, servicesReserve));

  const clamped = Number.isFinite(budget) ? out.slice(0, budget) : out;
  return clamped.map((line) => padAnsi(line, width));
}

export interface TopBarInfo {
  title: string;
  branch: string | null;
  status: AgentStatus;
  /** Wie viele Zeilen im Log zurückgescrollt ist (PageUp/PageDown). */
  scrolledBack?: number;
}

/** Kürzt auf budget sichtbare Spalten und markiert die Kürzung mit …. */
function fitAnsi(text: string, budget: number): string {
  if (budget <= 0) return "";
  if (visibleWidth(text) <= budget) return text;
  if (budget === 1) return "…";
  return `${truncateAnsi(text, budget - 1)}…`;
}

/**
 * Oberste Leiste: Titel + Branch links, Status rechts. Beide Seiten werden auf
 * ihre sichtbare Breite begrenzt – bei schmalen Fenstern zuerst der Status,
 * dann der Titel mit … –, damit sich nie etwas überlappt.
 */
export function renderTopBar(info: TopBarInfo, width: number): string {
  const title = `${brand.amber("◆")} ${bold(brand.white(info.title))}  ${
    info.branch ? brand.sand(`⎇ ${info.branch}`) : chalk.gray("⎇ kein Repo")
  }`;
  const status = `${statusDot(info.status)} ${formatStatus(info.status)}${
    info.scrolledBack ? chalk.gray(` ↑${info.scrolledBack}`) : ""
  }`;
  const right = fitAnsi(status, Math.max(0, width - 6));
  const left = fitAnsi(title, Math.max(0, width - visibleWidth(right) - 3));
  const gap = Math.max(1, width - visibleWidth(left) - visibleWidth(right) - 2);
  return ` ${left}${" ".repeat(gap)}${right} `;
}

export interface FooterInfo {
  folder: string;
  branch: string | null;
  stats: SessionStats;
  /** Chat-Markieren per Maus aktiv? */
  chatSelect?: boolean;
  /** Neue Version verfügbar (kurz im Footer, z. B. "0.66.0"). */
  updateVersion?: string | null;
}

export interface FooterRender {
  line: string;
  /** Klickbereich des Markieren-Umschalters (0-basierte Spalten). */
  selectHit: { start: number; end: number } | null;
}

/**
 * Einzeilige Footer-Bar: Pfad:Branch links, Tokens + Keybinds rechts. Beide
 * Seiten werden exakt gemessen und rechtzeitig mit … gekürzt, damit sie sich
 * bei keiner Fensterbreite überlappen. Der Markieren-Umschalter bleibt so
 * lange wie möglich sichtbar und klickbar.
 */
export function renderFooterBar(info: FooterInfo, width: number): FooterRender {
  const path = shortenHome(info.folder);
  const leftFull = `${brand.sand(path)}${chalk.gray(":")}${info.branch ? brand.amber(info.branch) : chalk.gray("–")}`;
  const tokens = `${bold(brand.white(formatTokens(info.stats.contextTokens)))} ${chalk.gray(
    `(${Math.round(info.stats.contextPercent)}%)`,
  )}`;
  const selectPlain = `[Markieren: ${info.chatSelect ? "AN" : "AUS"}]`;
  const select = info.chatSelect ? brand.amber(selectPlain) : chalk.gray(selectPlain);
  const fullKeys = `${brand.amber("Ctrl+P")} ${chalk.gray("Einstellungen")} ${chalk.gray("·")} ${brand.amber("Ctrl+K")} ${chalk.gray("Befehle")} ${chalk.gray("·")} ${select}`;
  const shortKeys = `${brand.amber("Ctrl+P")} ${chalk.gray("·")} ${select}`;
  // Update-Hinweis hat Vorrang, wird bei Platzmangel aber als Erstes weggelassen.
  const update = info.updateVersion ? brand.amber(`▸ v${info.updateVersion}`) : "";
  const dot = chalk.gray("·");
  // Rechte Seite wählen – mindestens 12 Spalten bleiben für den Pfad links.
  const candidates = [
    ...(update
      ? [
          `${update}  ${dot}  ${tokens}  ${dot}  ${fullKeys}`,
          `${update}  ${dot}  ${tokens}  ${dot}  ${shortKeys}`,
          `${update}  ${dot}  ${shortKeys}`,
        ]
      : []),
    `${tokens}  ${dot}  ${fullKeys}`,
    `${tokens}  ${dot}  ${shortKeys}`,
    select,
  ];
  const reserveLeft = 12;
  const rightFull = candidates.find((candidate) => visibleWidth(candidate) + reserveLeft + 3 <= width) ?? select;
  // Auch in sehr schmalen Fenstern bleibt alles innerhalb der Breite.
  const right = fitAnsi(rightFull, Math.max(0, width - 4));
  const left = fitAnsi(leftFull, Math.max(0, width - visibleWidth(right) - 3));
  const gap = Math.max(1, width - visibleWidth(left) - visibleWidth(right) - 2);
  const line = ` ${left}${" ".repeat(gap)}${right} `;
  const index = right.indexOf(selectPlain);
  const start = 1 + visibleWidth(left) + gap + visibleWidth(right.slice(0, Math.max(0, index)));
  return {
    line,
    selectHit: index >= 0 ? { start, end: start + selectPlain.length } : null,
  };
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
