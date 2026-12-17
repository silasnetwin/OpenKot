import chalk from "chalk";
import stringWidth from "string-width";
import { brand, getUiOutput, setUiOutput } from "../lib/ui.js";
import { padAnsi, sliceAnsi, visibleWidth, wrapAnsi } from "./ansi.js";
import type { ServiceStatus } from "./services.js";
import {
  renderFooterBar,
  renderSidebarPanel,
  renderTopBar,
  SIDEBAR_MIN_COLUMNS,
  SIDEBAR_WIDTH,
} from "./sidebar.js";
import type { AgentStatus, SessionStats } from "./stats.js";
import { renderTabBar, tabHitAt, TAB_BAR_HEIGHT, type TabHit } from "./tabs.js";
import type { Terminal } from "./term.js";

export interface ConfirmState {
  message: string;
  allowAlways: boolean;
}

interface VisualLine {
  text: string;
  start: number;
  end: number;
}

/** Eintrag im Chat-Log: normale Zeile oder User-Karte (wird auf Panelbreite gezogen). */
type LogEntry = string | { card: string };

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const MAX_LOG_LINES = 4000;
const MAX_INPUT_LINES = 5;
/** Dunkler Karten-Hintergrund für User-Nachrichten und die Eingabe. */
const CARD_BG = "#16161A";
const PLACEHOLDER = "Frage, Aufgabe oder /command …  (@datei für Kontext)";

export interface ScreenOptions {
  title?: string;
  branch?: string | null;
  folder?: string;
  sidebar?: boolean;
}

/**
 * Vollbild-Workspace: Top-Bar + Chat links, Eingabe-Card + Footer, rechts das
 * Sidebar-Panel. Gezeichnet wird per Zeilen-Diff – nur geänderte Zeilen werden
 * neu geschrieben, eingehüllt in einen synchronisierten Update-Block.
 */
export class Screen {
  private frame: string[] | null = null;
  private logLines: LogEntry[] = [];
  private partial = "";
  private status: AgentStatus = "Bereit";
  private sidebarPreferred: boolean;
  private confirmState: ConfirmState | null = null;
  private inputValue = "";
  private inputCursor = 0;
  private selection: { start: number; end: number } | null = null;
  private inputHint: string | null = null;
  private ghostText: string | null = null;
  private busy = false;
  private title: string;
  private branch: string | null;
  private folder: string;
  private services: ServiceStatus[] = [];
  private renderTimer: NodeJS.Timeout | null = null;
  private spinnerTick = 0;
  private scrollOffset = 0;
  private suspended = false;
  private cursorPosition: { row: number; col: number } | null = null;
  private overlay: ((width: number) => string[]) | null = null;
  private tabBar: { labels: string[]; active: number } | null = null;

  constructor(
    readonly term: Terminal,
    readonly stats: SessionStats,
    options: ScreenOptions = {},
  ) {
    this.title = options.title ?? "Neuer Chat";
    this.branch = options.branch ?? null;
    this.folder = options.folder ?? ".";
    this.sidebarPreferred = options.sidebar ?? true;
  }

  // ── Inhalt ────────────────────────────────────────────────────────────

  private pushLog(entry: LogEntry): void {
    this.logLines.push(entry);
    if (this.logLines.length > MAX_LOG_LINES) {
      this.logLines.splice(0, this.logLines.length - MAX_LOG_LINES);
    }
  }

  write(chunk: string): void {
    const text = this.partial + chunk;
    const parts = text.split("\n");
    this.partial = parts.pop() ?? "";
    for (const part of parts) this.pushLog(part);
  }

  writeLine(line = ""): void {
    this.write(`${line}\n`);
  }

  /** User-Nachricht als Karte – wird beim Rendern auf die volle Panelbreite gezogen. */
  writeCard(text: string): void {
    this.pushLog({ card: text });
  }

  clearLog(): void {
    this.logLines = [];
    this.partial = "";
    this.scrollOffset = 0;
  }

  get logSize(): number {
    return this.logLines.length;
  }

  setStatus(status: AgentStatus): void {
    this.status = status;
    this.stats.status = status;
  }

  setTitle(title: string): void {
    this.title = title;
  }

  get sessionTitle(): string {
    return this.title;
  }

  setBranch(branch: string | null): void {
    this.branch = branch;
  }

  setFolder(folder: string): void {
    this.folder = folder;
  }

  setServices(services: ServiceStatus[]): void {
    this.services = services;
    this.renderNow();
  }

  setBusy(busy: boolean): void {
    this.busy = busy;
  }

  setInput(value: string, cursor = value.length, selection: { start: number; end: number } | null = null): void {
    this.inputValue = value;
    this.inputCursor = Math.max(0, Math.min(cursor, value.length));
    this.selection =
      selection && selection.end > selection.start
        ? { start: Math.max(0, selection.start), end: Math.min(value.length, selection.end) }
        : null;
  }

  /** Multi-Tab-Leiste oben (null blendet sie aus). */
  setTabs(labels: string[] | null, active = 0): void {
    this.tabBar = labels && labels.length > 0 ? { labels, active } : null;
  }

  /** Maus-Hit-Test auf der Tab-Leiste (x 0-basiert). */
  tabAt(x: number): TabHit | null {
    if (!this.tabBar) return null;
    const width = Math.max(40, this.term.size().columns);
    return tabHitAt(renderTabBar(this.tabBar.labels, this.tabBar.active, width), x);
  }

  get input(): string {
    return this.inputValue;
  }

  get cursor(): number {
    return this.inputCursor;
  }

  /** Kontext-Hinweis unter der Eingabe (z. B. @-Mention-Vorschläge). */
  setInputHint(hint: string | null): void {
    this.inputHint = hint;
  }

  /** Ausgegrauter Vorschlag hinter dem Cursor (Tab übernimmt ihn). */
  setGhost(text: string | null): void {
    this.ghostText = text;
  }

  get ghost(): string | null {
    return this.ghostText;
  }

  setConfirm(state: ConfirmState | null): void {
    this.confirmState = state;
  }

  get confirm(): ConfirmState | null {
    return this.confirmState;
  }

  /**
   * Schwebendes Overlay (z. B. Command-Palette) über dem bestehenden Layout.
   * Der Renderer bekommt die aktuelle Terminalbreite und liefert fertige Zeilen.
   */
  setOverlay(render: ((width: number) => string[]) | null): void {
    this.overlay = render;
  }

  get overlayOpen(): boolean {
    return this.overlay !== null;
  }

  sidebarEnabled(): boolean {
    return this.sidebarPreferred && this.term.size().columns >= SIDEBAR_MIN_COLUMNS;
  }

  /** Schaltet die Sidebar um; gibt den neuen Wunsch-Zustand zurück. */
  toggleSidebar(): boolean {
    this.sidebarPreferred = !this.sidebarPreferred;
    this.invalidate();
    this.renderNow();
    return this.sidebarPreferred;
  }

  /** Scrollt im Chat-Log (positiv = weiter zurück), eine Seite pro Schritt. */
  scrollBy(pages: number): void {
    const page = Math.max(1, this.term.size().rows - 8);
    this.scrollOffset = Math.max(0, this.scrollOffset + pages * page);
    this.invalidate();
    this.renderNow();
  }

  resetScroll(): void {
    if (this.scrollOffset === 0) return;
    this.scrollOffset = 0;
    this.invalidate();
  }

  get scrolledBack(): number {
    return this.scrollOffset;
  }

  nextSpinnerFrame(): string {
    return SPINNER[this.spinnerTick++ % SPINNER.length];
  }

  // ── Eingabe ──────────────────────────────────────────────────────────

  private inputVisualLines(textWidth: number): VisualLine[] {
    const value = this.inputValue;
    const width = Math.max(4, textWidth);
    if (!value) return [{ text: "", start: 0, end: 0 }];

    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    const lines: VisualLine[] = [];
    let line = "";
    let lineStart = 0;
    let lineWidth = 0;

    for (const part of segmenter.segment(value)) {
      const { segment, index } = part as { segment: string; index: number };
      if (segment === "\n") {
        lines.push({ text: line, start: lineStart, end: index });
        line = "";
        lineWidth = 0;
        lineStart = index + 1;
        continue;
      }
      const cellWidth = stringWidth(segment);
      if (lineWidth > 0 && lineWidth + cellWidth > width) {
        lines.push({ text: line, start: lineStart, end: index });
        line = "";
        lineWidth = 0;
        lineStart = index;
      }
      line += segment;
      lineWidth += cellWidth;
    }
    lines.push({ text: line, start: lineStart, end: value.length });
    return lines;
  }

  private cursorLineIndex(lines: VisualLine[]): number {
    let index = 0;
    for (let i = 0; i < lines.length; i++) if (lines[i].start <= this.inputCursor) index = i;
    return index;
  }

  private cardLine(content: string, width: number): string {
    const available = Math.max(1, width - 1);
    const padding = " ".repeat(Math.max(0, available - visibleWidth(content)));
    const background = chalk.bgHex(CARD_BG);
    return `${brand.amber("┃")}${background(content)}${background(padding)}`;
  }

  /** Leere Kartenzeile in voller Breite – das Padding über/unter der Eingabe. */
  private cardBlank(width: number): string {
    return `${brand.amber("┃")}${chalk.bgHex(CARD_BG)(" ".repeat(Math.max(1, width - 1)))}`;
  }

  /** Eine User-Karte: Gold-Kante, dunkler Grund, volle Breite, 2 Spalten Seitenabstand. */
  private cardLines(text: string, width: number): string[] {
    const edge = brand.amber("┃");
    const background = chalk.bgHex(CARD_BG);
    const backgroundWidth = Math.max(1, width - 1);
    const contentWidth = Math.max(1, width - 3);
    // Resets im Inhalt (z. B. von wrapAnsi) würden den Hintergrund beenden – neu öffnen.
    const paint = (value: string): string =>
      value.includes("\x1b[0m") ? value.split("\x1b[0m").map((part) => background(part)).join("\x1b[0m") : background(value);
    const lines = [`${edge}${background(" ".repeat(backgroundWidth))}`];
    for (const source of text.split("\n")) {
      for (const part of wrapAnsi(source, contentWidth)) {
        const content = `  ${part}`;
        const padding = " ".repeat(Math.max(0, backgroundWidth - visibleWidth(content)));
        lines.push(`${edge}${paint(content)}${background(padding)}`);
      }
    }
    lines.push(`${edge}${background(" ".repeat(backgroundWidth))}`);
    return lines;
  }

  // ── Layout ──────────────────────────────────────────────────────────

  private composeInput(leftWidth: number): {
    rows: string[];
    inputHeight: number;
    hintHeight: number;
    cursor: { row: number; col: number } | null;
  } {
    const textWidth = leftWidth - 3;

    // Jede Karte bekommt eine Zeile Padding oben und unten – auf voller Breite.
    const card = (
      content: string[],
      cursor: { row: number; col: number } | null = null,
      hintRows: string[] = [],
    ): { rows: string[]; inputHeight: number; hintHeight: number; cursor: { row: number; col: number } | null } => ({
      rows: [this.cardBlank(leftWidth), ...content, this.cardBlank(leftWidth), ...hintRows],
      inputHeight: content.length + 2,
      hintHeight: hintRows.length,
      cursor: cursor ? { row: cursor.row + 1, col: cursor.col } : null,
    });

    if (this.confirmState) {
      const choices = this.confirmState.allowAlways ? "[j]a  [n]ein  [a]lle" : "[j]a  [n]ein";
      const question = `${brand.amber("?")} ${this.confirmState.message}  ${chalk.gray(choices)}`;
      return card([this.cardLine(question, leftWidth)]);
    }

    if (this.busy) {
      const spinner = brand.amber(this.nextSpinnerFrame());
      const line = `${spinner} ${chalk.gray("openKot arbeitet…  ·  Ctrl+C bricht ab")}`;
      return card([this.cardLine(line, leftWidth)]);
    }

    const visual = this.inputVisualLines(textWidth);
    const cursorLine = this.cursorLineIndex(visual);
    const inputHeight = Math.min(MAX_INPUT_LINES, Math.max(1, visual.length));
    const windowStart = Math.max(0, Math.min(cursorLine - (inputHeight - 1), visual.length - inputHeight));
    const shown = visual.slice(windowStart, windowStart + inputHeight);
    // Ghost-Text: klar sichtbares Grau plus Tab-Hinweis.
    const ghostHint = (value: string): string => `${chalk.gray(value)}${chalk.dim("  ⇥ Tab")}`;

    let cursorPosition: { row: number; col: number } | null = null;
    const rows = shown.map((line, index) => {
      const isCursorLine = windowStart + index === cursorLine;
      if (!this.inputValue) {
        // Cursor sitzt am Anfang der Placeholder-/Ghost-Zeile.
        cursorPosition = { row: index, col: 3 };
        const text = this.ghostText ? ghostHint(this.ghostText) : chalk.gray(PLACEHOLDER);
        return this.cardLine(` ${text}`, leftWidth);
      }
      // Ghost-Text hängt ausgegraut hinter dem Cursor (nur am Zeilenende sinnvoll).
      const ghost =
        isCursorLine && !this.selection && this.ghostText && this.inputCursor === line.end
          ? ghostHint(this.ghostText)
          : "";
      if (isCursorLine) {
        const column = 3 + stringWidth(this.inputValue.slice(line.start, this.inputCursor));
        cursorPosition = { row: index, col: Math.min(leftWidth, column) };
      }
      return this.cardLine(` ${this.styledLineText(line)}${ghost}`, leftWidth);
    });

    const hintRows = this.inputHint ? [padAnsi(` ${chalk.gray(this.inputHint)}`, leftWidth)] : [];
    return card(rows, cursorPosition, hintRows);
  }

  /** Hebt die Auswahl innerhalb einer VisualLine hervor (Ctrl+A). */
  private styledLineText(line: VisualLine): string {
    if (!this.selection) return line.text;
    const from = Math.max(this.selection.start, line.start) - line.start;
    const to = Math.min(this.selection.end, line.end) - line.start;
    if (from >= to) return line.text;
    const before = line.text.slice(0, from);
    const middle = line.text.slice(from, to);
    const after = line.text.slice(to);
    return `${before}${chalk.inverse(middle)}${after}`;
  }

  private visibleLog(width: number, height: number): string[] {
    const out: string[] = [];
    const all: LogEntry[] = [...this.logLines, ...(this.partial ? [this.partial] : [])];
    for (let i = all.length - 1; i >= 0 && out.length < height; i--) {
      const entry = all[i];
      const rendered = typeof entry === "string" ? wrapAnsi(entry, width) : this.cardLines(entry.card, width);
      for (let j = rendered.length - 1; j >= 0 && out.length < height; j--) out.push(rendered[j]);
    }
    return out.reverse();
  }

  compose(): string[] {
    const { columns, rows } = this.term.size();
    const width = Math.max(40, columns);
    const height = Math.max(10, rows);
    const tabHeight = this.tabBar ? TAB_BAR_HEIGHT : 0;
    const bodyHeight = height - tabHeight;

    const sidebarOn = this.sidebarEnabled();
    const sidebarWidth = sidebarOn ? Math.min(SIDEBAR_WIDTH, width - 50) : 0;
    const separatorWidth = sidebarOn ? 1 : 0;
    const leftWidth = width - sidebarWidth - separatorWidth;

    this.cursorPosition = null;
    const input = this.composeInput(leftWidth);
    const inputHeight = input.inputHeight + input.hintHeight;
    const headerHeight = 1;
    const footerHeight = 1;
    const chatHeight = Math.max(1, bodyHeight - headerHeight - inputHeight - footerHeight);

    const topBar = renderTopBar(
      { title: this.title, branch: this.branch, status: this.status, scrolledBack: this.scrollOffset },
      leftWidth,
    );
    // Bei Scroll-Offset das Fenster entsprechend weiter oben ausschneiden.
    const log =
      this.scrollOffset === 0
        ? this.visibleLog(leftWidth, chatHeight)
        : this.visibleLog(leftWidth, chatHeight + this.scrollOffset).slice(0, chatHeight);
    // Oben ausrichten: der Start-Banner sitzt ganz oben, nicht über der Eingabe.
    const left: string[] = [topBar];
    for (let row = 0; row < chatHeight; row++) left.push(log[row] ?? "");
    left.push(...input.rows);
    left.push(renderFooterBar({ folder: this.folder, branch: this.branch, stats: this.stats }, leftWidth));

    // Cursor absolut positionieren (Tab-Leiste + Header + Chat-Bereich davor).
    this.cursorPosition = input.cursor
      ? { row: tabHeight + headerHeight + chatHeight + input.cursor.row, col: input.cursor.col }
      : null;
    // Bei offenem Overlay gehört der Cursor der Palette (eigener Block-Cursor im Fenster).
    if (this.overlay) this.cursorPosition = null;

    const right = sidebarOn
      ? renderSidebarPanel({ stats: this.stats, title: this.title, services: this.services }, sidebarWidth, bodyHeight)
      : [];

    const frame: string[] = [];
    if (this.tabBar) {
      frame.push(padAnsi(renderTabBar(this.tabBar.labels, this.tabBar.active, width).line, width));
    }
    for (let row = 0; row < bodyHeight; row++) {
      const leftLine = padAnsi(left[row] ?? "", leftWidth);
      if (!sidebarOn) {
        frame.push(leftLine);
        continue;
      }
      const rightLine = padAnsi(right[row] ?? "", sidebarWidth);
      frame.push(`${leftLine}${chalk.hex("#3B342B")("│")}${rightLine}`);
    }
    if (this.overlay) this.paintOverlay(frame, width, height);
    return frame;
  }

  /** Legt die Overlay-Zeilen deckend und zentriert über den fertigen Frame. */
  private paintOverlay(frame: string[], width: number, height: number): void {
    if (!this.overlay) return;
    const lines = this.overlay(width);
    if (lines.length === 0) return;
    const boxWidth = Math.max(...lines.map((line) => visibleWidth(line)));
    const x = Math.max(0, Math.floor((width - boxWidth) / 2));
    const y = Math.max(0, Math.floor((height - lines.length) / 2));
    for (let index = 0; index < lines.length && y + index < height; index++) {
      const base = frame[y + index] ?? "";
      const left = sliceAnsi(base, 0, x);
      const right = sliceAnsi(base, x + boxWidth, width);
      frame[y + index] = padAnsi(`${left}${padAnsi(lines[index], boxWidth)}${right}`, width);
    }
  }

  // ── Zeichnen ─────────────────────────────────────────────────────────

  invalidate(): void {
    this.frame = null;
  }

  /**
   * OSC-0-Sequenz für den Tab-Titel: `oK | <Chat-Titel>`.
   * Wird bei jedem Redraw mitgeschrieben, damit PowerShell & Co. den Titel
   * nicht wieder überschreiben. Steuerzeichen werden entfernt.
   */
  private tabTitle(): string {
    const clean = this.title.replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
    const short = clean.length > 60 ? `${clean.slice(0, 59)}…` : clean;
    return `\x1b]0;oK | ${short || "Chat"}\x07`;
  }

  private flush(frame: string[]): void {
    // Immer zuerst der Tab-Titel – bei jedem Redraw.
    let out = this.tabTitle();
    if (this.frame === null) out += "\x1b[2J";
    for (let row = 0; row < frame.length; row++) {
      if (this.frame?.[row] === frame[row]) continue;
      out += `\x1b[${row + 1};1H${frame[row]}\x1b[K`;
    }

    // Cursor: in der Eingabe-Card sichtbar, sonst versteckt.
    if (!this.busy && !this.confirmState && this.cursorPosition) {
      out += `\x1b[${this.cursorPosition.row + 1};${this.cursorPosition.col}H\x1b[?25h`;
    } else {
      out += "\x1b[?25l";
    }

    if (out) process.stdout.write(`\x1b[?2026h${out}\x1b[?2026l`);
    this.frame = frame;
  }

  renderNow(): void {
    if (this.renderTimer) {
      clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }
    // Während clack-Prompts gehört der Bildschirm dem Prompt – nicht reinmalen.
    if (this.suspended) return;
    if (this.term.takeResized()) this.frame = null;
    this.flush(this.compose());
  }

  /** Drosselt Neuzeichnungen während des Streamings (max. ~30 fps). */
  scheduleRender(): void {
    if (this.suspended) return;
    if (this.renderTimer) return;
    this.renderTimer = setTimeout(() => {
      this.renderTimer = null;
      this.renderNow();
    }, 33);
  }

  async withSuspended<T>(fn: () => Promise<T>): Promise<T> {
    if (this.renderTimer) {
      clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }
    this.suspended = true;
    // Während der Prompt-Phase schreibt alles direkt ins normale Terminal.
    const previousOutput = getUiOutput();
    setUiOutput(null);
    this.term.suspend();
    this.frame = null;
    try {
      return await fn();
    } finally {
      setUiOutput(previousOutput);
      this.suspended = false;
      this.term.resume();
      this.invalidate();
      this.renderNow();
    }
  }

  /** Ein kurzer Hinweis unter dem Log, ohne das Layout zu sprengen. */
  note(message: string): void {
    this.writeLine(`${chalk.gray("·")} ${message}`);
  }

  /** Stoppt ausstehende Render-Timer, bevor das Terminal zurückgesetzt wird. */
  dispose(): void {
    if (this.renderTimer) {
      clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }
    this.frame = null;
  }
}
