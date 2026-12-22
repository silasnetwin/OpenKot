import chalk from "chalk";
import stringWidth from "string-width";
import { openKotBanner, openKotVersion } from "../lib/banner.js";
import type { FileChange } from "../lib/git.js";
import { bold, brand, getUiOutput, goldGradient, setUiOutput } from "../lib/ui.js";
import { activeTheme, activeThemeName, type ThemeName } from "../ui/themes.js";
import { padAnsi, sliceAnsi, stripAnsi, truncateAnsi, visibleWidth, wrapAnsi } from "./ansi.js";
import type { PermissionMode } from "../agent/config.js";
import { visualLines, type VisualLine } from "./editor.js";
import { renderAskPanel, type AskHit, type AskState } from "./askView.js";
import { renderPermissionPill } from "./permissionView.js";
import { queueBarLines, type QueueBarState } from "./queueBar.js";
import type { ServiceStatus } from "./services.js";
import {
  renderFooterBar,
  renderSidebarPanel,
  renderTopBar,
  SIDEBAR_MIN_COLUMNS,
  SIDEBAR_WIDTH,
  type SubAgentIndicator,
  type TaskIndicator,
} from "./sidebar.js";
import { formatTokens, type AgentStatus, type SessionStats } from "./stats.js";
import { renderTabBar, tabHitAt, TAB_BAR_HEIGHT, type TabHit } from "./tabs.js";
import type { Terminal } from "./term.js";

export interface ConfirmState {
  message: string;
  allowAlways: boolean;
}

/** Geometrie der zuletzt gezeichneten Chat-Scrollbar (Frame-Koordinaten). */
interface ScrollbarHit {
  column: number;
  topRow: number;
  height: number;
  arrows: boolean;
  thumbTop: number;
  thumbSize: number;
}

/**
 * Zeilen-Diff fürs Rendering: nur Zeilen, die sich gegenüber dem zuletzt
 * ausgegebenen Puffer geändert haben. previous === null zeichnet alles neu.
 */
export function diffFrame(
  previous: readonly string[] | null,
  next: readonly string[],
): Array<{ row: number; line: string }> {
  const changed: Array<{ row: number; line: string }> = [];
  for (let row = 0; row < next.length; row++) {
    if (previous !== null && previous[row] === next[row]) continue;
    changed.push({ row, line: next[row] });
  }
  return changed;
}

/** Klickbare Aktion an einer Log-Zeile (Pill oder User-Karte). */
export interface ScreenPill {
  action:
    | "copy-answer"
    | "regen-answer"
    | "delete-answer"
    | "run-plan"
    | "copy-code"
    | "user-menu"
    | "close-btw"
    | "open-media"
    | "play-media"
    | "open-folder";
  /** Turn-ID, Codeblock-ID, User-Nachrichten-ID oder Medien-ID. */
  ref: number;
  label: string;
}

/** Angehängter Kontext über der Eingabe: [× @datei · 1.2k tok] oder [× IMG: a.png]. */
export interface InputPill {
  id: number;
  label: string;
  tokens: number;
  /** Ersetzt „· n tok“ – z. B. leer für Medien-Anhänge. */
  meta?: string;
}

/** Eine Seite eines /race-Vergleichs. */
export interface RaceSide {
  label: string;
  text: string;
  done: boolean;
}

/** Zwei Agenten parallel auf dieselbe Aufgabe – Ergebnisse nebeneinander. */
export interface RaceEntry {
  id: number;
  prompt: string;
  left: RaceSide;
  right: RaceSide;
}

/** Eintrag im Chat-Log: Zeile, User-Karte, Meta-Zeile mit Pills oder Code-Box. */
type LogEntry =
  | string
  | { card: string; ref?: number }
  | { actions: string; pills: ScreenPill[] }
  | { code: { language: string; code: string; highlighted: string[]; ref: number } }
  | { btw: { id: number; text: string; pending: boolean } }
  | { race: RaceEntry };

interface LogHit extends ScreenPill {
  row: number;
  start: number;
  end: number;
}

interface EntryRender {
  lines: string[];
  hits: Array<{ row: number; start: number; end: number; action: ScreenPill["action"]; ref: number; label: string }>;
}

/** Fertig gerenderte Chat-Zeilen des gesamten Logs (Chat-Panel-Cache). */
interface ChatLinesCache {
  width: number;
  version: number;
  theme: ThemeName;
  lines: string[];
  /** Zeilen-Startindex pro Log-Eintrag (für Klick-Regionen). */
  entryStarts: number[];
  renders: EntryRender[];
}

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const MAX_LOG_LINES = 4000;
const MAX_INPUT_LINES = 5;
/** Dunkler Karten-Hintergrund für User-Nachrichten und die Eingabe. */
const CARD_BG = "#18181C";
const PLACEHOLDER = "Frage, Aufgabe oder /command …";
/** Start-Eingabe bleibt kompakt und zentriert – wie bei OpenCode. */
const EMPTY_CARD_MAX_WIDTH = 76;
const EMPTY_GAP = 2;
/** Unter dem Logo: Version + Slogan, beide zentriert. */
const EMPTY_SLOGAN = "was willst du heute koten";
const EMPTY_META_HEIGHT = 2;

export type EmptyAction = "palette" | "settings" | "models" | "connect" | "setup" | "mention";

interface EmptyHint {
  key: string;
  label: string;
  action: EmptyAction;
}

const EMPTY_HINTS: readonly EmptyHint[] = [
  { key: "Ctrl+P", label: "Einstellungen", action: "settings" },
  { key: "Ctrl+K", label: "Befehle", action: "palette" },
  { key: "/models", label: "Modelle", action: "models" },
  { key: "/connect", label: "Provider", action: "connect" },
  { key: "@", label: "Datei anhängen", action: "mention" },
];

export interface ScreenOptions {
  title?: string;
  branch?: string | null;
  folder?: string;
  sidebar?: boolean;
  /** Arbeitsmodus für den Pill unter der Eingabe (Default build). */
  mode?: "build" | "plan";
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
  /** Laufender 16-ms-Frame für Scroll-Events (max. 60 FPS). */
  private scrollTimer: NodeJS.Timeout | null = null;
  /** Reentrancy-Schutz: nie zwei Frames gleichzeitig schreiben. */
  private rendering = false;
  private renderAgain = false;
  private spinnerTick = 0;
  private scrollOffset = 0;
  /**
   * Erste sichtbare Log-Zeile, solange man hochgescrollt hat. Während neu
   * gestreamt wird, wächst der Offset mit, damit die Ansicht nicht wegreißt.
   */
  private scrollPin: number | null = null;
  /** Zählt Log-Änderungen für den Zeilen-Cache (Teil-Updates zählen mit). */
  private logContentVersion = 0;
  private codeRefCounter = 0;
  private codePayloads = new Map<number, string>();
  /** Klick-Regionen des zuletzt gezeichneten Frames (Pills, User-Karten). */
  private logHits: LogHit[] = [];
  /**
   * Fertig gerenderte Chat-Zeilen des gesamten Logs. Wird nur neu gebaut, wenn
   * sich Log-Inhalt, Chatbreite oder Theme ändern – reines Scrollen schneidet
   * daraus nur noch den sichtbaren Ausschnitt.
   */
  private linesCache: ChatLinesCache | null = null;
  /** Zuletzt gezeichnetes Chat-Viewport – Basis für exaktes Scrollen. */
  private lastChatHeight = 20;
  private lastLeftWidth = 80;
  /** Live-Terminalgröße des letzten Frames – Basis für den Resize-Vollreset. */
  private lastCols = 0;
  private lastRows = 0;
  /** Zuletzt genutzte Innenbreite der Eingabebox (Textbereich). */
  private lastInputTextWidth = 80;
  private overlayPlacement: { x: number; y: number } | null = null;
  /** Kompakte Vorschlagsliste direkt über der Eingabe (z. B. @-Dateien). */
  private inputMenu: string[] = [];
  /** Klick-Regionen der Menü-Zeilen (absolute Frame-Zeilen). */
  private inputMenuHits: Array<{ row: number; start: number; end: number }> = [];
  /** Angehängte Kontext-Pills über der Eingabe. */
  private contextPills: InputPill[] = [];
  /** Klick-Regionen der Pills im zuletzt gezeichneten Frame. */
  private contextHits: Array<{ row: number; start: number; end: number; id: number }> = [];
  /** Klick-Region der Chat-Scrollbar im zuletzt gezeichneten Frame. */
  private scrollbarHit: ScrollbarHit | null = null;
  /** Aktiver Thumb-Zug: Abstand zwischen Griffpunkt und Thumb-Oberkante. */
  private scrollDrag: { grab: number } | null = null;
  /** Klick-Region der ↓ Zum Neuesten-Pill. */
  private latestHit: { row: number; start: number; end: number } | null = null;
  /** Docked Rückfrage-Karte über der Eingabe (askUser). */
  private askState: AskState | null = null;
  /** Hit-Boxes der Rückfrage-Karte (absolute Frame-Zeilen). */
  private askHits: Array<AskHit & { row: number }> = [];
  /** Chat-Markieren per Maus aktiv? (Umschalter im Footer) */
  private chatSelectMode = false;
  /** Klick-Region des Markieren-Umschalters im Footer. */
  private selectHit: { row: number; start: number; end: number } | null = null;
  /** Textauswahl im Chat-Log (Frame-Koordinaten, Spalten 0-basiert). */
  private chatSelection: { anchor: { row: number; col: number }; focus: { row: number; col: number } } | null = null;
  /** Sichtbare Chat-Zeilen des letzten Frames – Basis für die Auswahl. */
  private chatTextRows: string[] = [];
  /** Geometrie des Chat-Viewports im letzten Frame. */
  private chatViewport: { topRow: number; height: number; width: number } | null = null;
  /** Klick-Region für den Änderungen-Block in der Sidebar. */
  private changesHit: { rowStart: number; rowEnd: number; colStart: number; colEnd: number } | null = null;
  /** Offene Änderungen für die Sidebar (▸ ÄNDERUNGEN). */
  private changes: FileChange[] = [];
  private changesBase: string | null = null;
  private suspended = false;
  private cursorPosition: { row: number; col: number } | null = null;
  private overlay: ((width: number) => string[]) | null = null;
  /** Optionaler blickdichter Hintergrund hinter dem Overlay. */
  private overlayBackground: string | null = null;
  private tabBar: { labels: string[]; active: number } | null = null;
  // Flush-Zustand: Titel und Cursor-Sichtbarkeit nur bei Änderung senden.
  private lastTitle = "";
  private lastCursorShown = false;
  /** Klickbare Schnellstart-Hints im zentrierten Empty-State. */
  private emptyHits: Array<{ action: EmptyAction; row: number; start: number; end: number }> = [];
  /** Dezente Handoff-Zeile unter der Eingabe-Card ("Kontext geladen: …"). */
  private contextNotice: string | null = null;
  /** Update-Hinweis auf dem Startscreen ("Neue Version verfügbar: v… – /update"). */
  private updateNotice: string | null = null;
  /** Neueste gefundene Version für die kurze Footer-Zeile (null = keine). */
  private updateVersion: string | null = null;
  /** Warteschlange über der Eingabe (null = keine). */
  private queueState: QueueBarState | null = null;
  /** Laufende Sub-Agents für die Sidebar. */
  private subAgents: SubAgentIndicator[] = [];
  private taskState: TaskIndicator[] = [];
  /** Zugriffsstufe für den klickbaren Pill an der Eingabebox. */
  private permissionMode: PermissionMode = "auto";
  /** Klickbereich des Zugriffs-Pills (absolute Frame-Zeile/Spalten). */
  private permissionHit: { row: number; start: number; end: number } | null = null;
  /** Arbeitsmodus (Build/Plan) – Anzeige im Pill unter der Eingabe. */
  private agentMode: "build" | "plan" = "build";
  /** Klickbereich des Mode-Pills (absolute Frame-Zeile/Spalten). */
  private modeHit: { row: number; start: number; end: number } | null = null;
  /**
   * Render-Cache pro Log-Eintrag: Beim Tippen/Streamen/Scrollen wird das
   * sichtbare Fenster jeden Frame neu zusammengesetzt – unveränderte Einträge
   * kommen hier aus dem Speicher statt erneut durch Markdown/Wrapping zu laufen.
   * Key ist der Eintrag selbst (identisch mit der Nachricht) plus Chatbreite
   * und Theme-Name – Theme-Wechsel erzeugen so keine veralteten Farben.
   */
  private entryCache = new Map<LogEntry, { width: number; theme: ThemeName; render: EntryRender }>();
  private textCache = new Map<string, EntryRender>();
  /** Zeitpunkt des letzten echten Flush – Basis für das Frame-Budget. */
  private lastFlushAt = 0;

  constructor(
    readonly term: Terminal,
    readonly stats: SessionStats,
    options: ScreenOptions = {},
  ) {
    this.title = options.title ?? "Neuer Chat";
    this.branch = options.branch ?? null;
    this.folder = options.folder ?? ".";
    this.sidebarPreferred = options.sidebar ?? true;
    this.agentMode = options.mode ?? "build";
  }

  // ── Inhalt ────────────────────────────────────────────────────────────

  private pushLog(entry: LogEntry): void {
    this.logLines.push(entry);
    this.logContentVersion++;
    if (this.logLines.length > MAX_LOG_LINES) {
      this.logLines.splice(0, this.logLines.length - MAX_LOG_LINES);
    }
  }

  write(chunk: string): void {
    const text = this.partial + chunk;
    const parts = text.split("\n");
    this.partial = parts.pop() ?? "";
    // Nur komplette Zeilen ändern den Inhalt; der Partial wird live gerendert.
    for (const part of parts) this.pushLog(part);
  }

  /**
   * Schließt die offene Streaming-Zeile als eigenen Log-Eintrag ab. Vor jeder
   * Karte (Tool-Ausgabe, Diff, Code, Aktionen) muss das passieren – sonst hängt
   * der nächste Text-Chunk an ihr und Sätze kleben zusammen.
   */
  private flushPartial(): void {
    if (!this.partial) return;
    this.pushLog(this.partial);
    this.partial = "";
  }

  writeLine(line = ""): void {
    this.flushPartial();
    this.write(`${line}\n`);
  }

  /** User-Nachricht als Karte – wird beim Rendern auf die volle Panelbreite gezogen. */
  writeCard(text: string, ref?: number): void {
    this.flushPartial();
    this.pushLog({ card: text, ref });
  }

  /** Meta-Zeile mit klickbaren Action-Pills (z. B. [Kopieren] [Neu]). */
  writeActions(text: string, pills: ScreenPill[]): void {
    this.flushPartial();
    this.pushLog({ actions: text, pills });
  }

  /** Edle Code-Box mit Header und Kopier-Pill; gibt die Referenz für den Klick zurück. */
  writeCodeBlock(language: string, code: string, highlighted: string[]): number {
    this.flushPartial();
    const ref = ++this.codeRefCounter;
    this.codePayloads.set(ref, code);
    // Nur die letzten Blöcke behalten – der Rest ist ohnehin nicht mehr sichtbar.
    if (this.codePayloads.size > 400) {
      const oldest = this.codePayloads.keys().next().value;
      if (oldest !== undefined) this.codePayloads.delete(oldest);
    }
    this.pushLog({ code: { language, code, highlighted, ref } });
    return ref;
  }

  /** Roher Inhalt zu einer Codeblock-Referenz (fürs Kopieren). */
  payloadFor(ref: number): string | undefined {
    return this.codePayloads.get(ref);
  }

  /** Kompakte Vorschlagsliste über der Eingabe (null blendet sie aus). */
  setInputMenu(lines: string[] | null): void {
    this.inputMenu = lines ?? [];
  }

  /** Angehängte Kontext-Pills über der Eingabe (leere Liste blendet sie aus). */
  setContextPills(pills: InputPill[]): void {
    this.contextPills = pills;
  }

  /** Klick im Sidebar-Änderungen-Block. */
  changesAt(x: number, y: number): boolean {
    const hit = this.changesHit;
    return !!hit && y >= hit.rowStart && y < hit.rowEnd && x >= hit.colStart && x < hit.colEnd;
  }
  /** Klick-Treffer auf einer Kontext-Pill (x/y 0-basiert) – liefert die Pill-ID. */
  contextPillAt(x: number, y: number): number | null {
    for (const hit of this.contextHits) {
      if (hit.row === y && x >= hit.start && x < hit.end) return hit.id;
    }
    return null;
  }

  /** Offene Änderungen für die Sidebar setzen (Basis-Branch für „feat → main“). */
  setChanges(changes: FileChange[], base: string | null = null): void {
    this.changes = changes;
    this.changesBase = base;
  }

  /** BTW-Nebenfrage als abgesetzte Notizkarte anhängen. */
  writeBtw(id: number, text: string, pending = false): void {
    this.flushPartial();
    this.pushLog({ btw: { id, text, pending } });
  }

  /** /race: zwei Agenten auf derselben Aufgabe – linke und rechte Spalte. */
  writeRace(id: number, leftLabel: string, rightLabel: string, prompt: string): void {
    this.flushPartial();
    this.pushLog({
      race: {
        id,
        prompt,
        left: { label: leftLabel, text: "", done: false },
        right: { label: rightLabel, text: "", done: false },
      },
    });
  }

  /** Ergebnis einer Race-Seite nachtragen (Streaming oder final). */
  updateRace(id: number, side: "left" | "right", text: string, done = false): void {
    for (const entry of this.logLines) {
      if (typeof entry !== "object" || !("race" in entry) || entry.race.id !== id) continue;
      entry.race[side].text = text;
      entry.race[side].done = done;
      this.logContentVersion++;
      return;
    }
  }

  /** Antwort einer laufenden BTW-Karte nachträglich einsetzen. */
  updateBtw(id: number, text: string, pending = false): void {
    for (const entry of this.logLines) {
      if (typeof entry !== "object" || !("btw" in entry) || entry.btw.id !== id) continue;
      entry.btw.text = text;
      entry.btw.pending = pending;
      this.logContentVersion++;
      return;
    }
  }

  /** Alle BTW-Karten entfernen (Schließen oder nächster Turn). */
  clearBtw(): void {
    const before = this.logLines.length;
    this.logLines = this.logLines.filter((entry) => typeof entry === "string" || !("btw" in entry));
    if (this.logLines.length !== before) this.logContentVersion++;
  }

  /** Schneidet das Log auf `length` Einträge zurück (Edit/Löschen/Regenerate). */
  truncateLog(length: number): void {
    const next = Math.max(0, Math.min(length, this.logLines.length));
    if (next === this.logLines.length) return;
    this.logLines.length = next;
    this.partial = "";
    this.logContentVersion++;
    this.scrollOffset = 0;
    this.scrollPin = null;
  }

  clearLog(): void {
    this.logLines = [];
    this.partial = "";
    this.scrollOffset = 0;
    this.scrollPin = null;
    this.logContentVersion++;
    this.logHits = [];
    this.codePayloads.clear();
    this.entryCache.clear();
    this.textCache.clear();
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

  /** Klick-Treffer auf den Schnellstart-Hints des Empty-States (x/y 0-basiert). */
  emptyActionAt(x: number, y: number): EmptyAction | null {
    for (const hit of this.emptyHits) {
      if (hit.row === y && x >= hit.start && x < hit.end) return hit.action;
    }
    return null;
  }

  /** Klick-Treffer auf Pills oder User-Karten im Chat-Log (x/y 0-basiert). */
  pillAt(x: number, y: number): ScreenPill | null {
    for (const hit of this.logHits) {
      if (hit.row !== y || x < hit.start || x >= hit.end) continue;
      return { action: hit.action, ref: hit.ref, label: hit.label };
    }
    return null;
  }

  /** True, solange der aktive Tab noch keine Nachricht hat (zentrierter Startscreen). */
  get isEmptyState(): boolean {
    return this.logLines.length === 0 && this.partial.length === 0;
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

  get hint(): string | null {
    return this.inputHint;
  }

  /** Handoff-Hinweis unter der Startscreen-Eingabe (null blendet ihn aus). */
  setContextNotice(text: string | null): void {
    this.contextNotice = text;
  }

  /** Update-Hinweis unter Logo/Slogan (null blendet ihn aus). */
  setUpdateNotice(text: string | null): void {
    this.updateNotice = text;
  }

  /** Kurzer Footer-Hinweis "▸ v0.66.0" (null blendet ihn aus). */
  setUpdateVersion(version: string | null): void {
    this.updateVersion = version;
  }

  /** Warteschlange über der Eingabe anzeigen (null blendet die Leiste aus). */
  setQueue(state: QueueBarState | null): void {
    this.queueState = state;
  }

  /** Laufende Sub-Agents für die Sidebar setzen. */
  setSubAgents(agents: SubAgentIndicator[]): void {
    this.subAgents = agents;
  }

  /** Erkannte Task-Liste für die Sidebar setzen (leer = Block ausblenden). */
  setTasks(tasks: TaskIndicator[]): void {
    this.taskState = tasks;
  }

  /** Zugriffsstufe für den Pill an der Eingabebox setzen. */
  setPermissionMode(mode: PermissionMode): void {
    this.permissionMode = mode;
  }

  /** Klick auf den Zugriffs-Pill? (x/y 0-basiert) */
  permissionAt(x: number, y: number): boolean {
    const hit = this.permissionHit;
    return !!hit && y === hit.row && x >= hit.start && x < hit.end;
  }

  /** Arbeitsmodus für den Pill setzen (Anzeige; die Logik liegt im Chat). */
  setAgentMode(mode: "build" | "plan"): void {
    this.agentMode = mode;
  }

  /** Klick auf den Mode-Pill? (x/y 0-basiert) */
  modeAt(x: number, y: number): boolean {
    const hit = this.modeHit;
    return !!hit && y === hit.row && x >= hit.start && x < hit.end;
  }

  /** Position des Zugriffs-Pills – Anker für das Popup. */
  permissionAnchor(): { x: number; y: number } | null {
    const hit = this.permissionHit;
    return hit ? { x: hit.start, y: hit.row } : null;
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
  setOverlay(
    render: ((width: number) => string[]) | null,
    placement: { x: number; y: number } | null = null,
    options: { background?: string | null } = {},
  ): void {
    this.overlay = render;
    this.overlayPlacement = render ? placement : null;
    // Blickdichter Hintergrund: zentrierte Modals maskieren das komplette
    // Layout dahinter (kein Durchscheinen von Sidebar/Chat). Kleine,
    // positionierte Menüs bleiben transparent, `background: null` erzwingt das.
    this.overlayBackground = render
      ? options.background === null
        ? null
        : (options.background ?? (placement ? null : activeTheme().colors.modal))
      : null;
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

  /**
   * Effektiver Scroll-Offset: Ist die Ansicht gepinnt, wird die erste sichtbare
   * Zeile festgehalten – neuer Stream-Text verlängert das Log, ohne die
   * gelesene Stelle nach oben wegzudrücken.
   */
  private effectiveScrollOffset(): number {
    const height = Math.max(1, this.lastChatHeight);
    const max = Math.max(0, this.totalLogLines(this.lastLeftWidth) - height);
    if (this.scrollPin === null) return Math.max(0, Math.min(this.scrollOffset, max));
    return Math.max(0, Math.min(max, max - this.scrollPin));
  }

  /** Übernimmt einen neuen Offset und setzt/aktualisiert den Pin. */
  private setScrollOffset(offset: number): void {
    const height = Math.max(1, this.lastChatHeight);
    const max = Math.max(0, this.totalLogLines(this.lastLeftWidth) - height);
    this.scrollOffset = Math.max(0, Math.min(max, offset));
    this.scrollPin = this.scrollOffset > 0 ? max - this.scrollOffset : null;
    // Beim Scrollen verschieben sich die Zeilen – eine Textauswahl wäre falsch.
    this.chatSelection = null;
  }

  /**
   * Scrollt im Chat-Log (positiv = weiter zurück), exakt geklemmt auf [0, maxScroll].
   * deferred = true bündelt mehrere Events (Mausrad) zu einem Frame.
   */
  scrollBy(pages: number, deferred = false): void {
    const height = Math.max(1, this.lastChatHeight);
    const page = Math.max(1, height - 4);
    this.setScrollOffset(this.effectiveScrollOffset() + pages * page);
    this.invalidate();
    if (deferred) this.scheduleScrollRender();
    else this.renderNow();
  }

  /** Scrollt um einzelne Zeilen (Mausrad), positiv = weiter zurück. */
  scrollLines(lines: number, deferred = false): void {
    this.setScrollOffset(this.effectiveScrollOffset() + lines);
    this.invalidate();
    if (deferred) this.scheduleScrollRender();
    else this.renderNow();
  }

  resetScroll(): void {
    this.scrollPin = null;
    this.chatSelection = null;
    if (this.scrollOffset === 0) return;
    this.scrollOffset = 0;
    this.invalidate();
  }

  get scrolledBack(): number {
    return this.effectiveScrollOffset();
  }

  /** Wie weit kann maximal zurückgescrollt werden? */
  private maxScroll(): number {
    return Math.max(0, this.totalLogLines(this.lastLeftWidth) - Math.max(1, this.lastChatHeight));
  }

  /**
   * Scrollbar am rechten Rand des Chat-Bereichs und schwebende
   * ↓ Zum Neuesten-Pill zeichnen – inklusive Klickregionen für den Maus-Handler.
   */
  private renderChatChrome(left: string[], leftWidth: number, chatHeight: number, tabHeight: number): void {
    const colors = activeTheme().colors;
    const offset = this.effectiveScrollOffset();
    const topRow = tabHeight + 2; // Tab-Leiste + Top-Bar + eine Zeile Luft

    // ↓ Zum Neuesten: schwebt unten rechts im Chat, endet vor der Scrollbar-
    // Spalte und sucht sich die unterste Zeile, deren Bereich frei ist –
    // vorhandener Text wird dabei nicht verdeckt.
    if (offset > 0) {
      const count = this.busy ? offset : 0;
      const label = ` ↓ Zum Neuesten${count > 0 ? ` (+${count})` : ""} `;
      const pill = chalk.bgHex(colors.surfaceActive).hex(colors.amber).bold(label);
      const pillWidth = visibleWidth(pill);
      const start = Math.max(0, leftWidth - 2 - pillWidth);
      let row = 2 + chatHeight - 1;
      for (let candidate = row; candidate >= 2; candidate--) {
        // Zeile frei genug? (Zellenbreite statt Zeichenindex – auch bei Emoji/CJK)
        if (visibleWidth(left[candidate] ?? "") <= start) {
          row = candidate;
          break;
        }
      }
      left[row] = `${padAnsi(truncateAnsi(left[row] ?? "", start), start)}${pill}`;
      this.latestHit = { row: row + tabHeight, start, end: start + pillWidth };
    }

    const total = this.totalLogLines(leftWidth);
    const max = Math.max(0, total - chatHeight);
    if (max === 0) return;

    const arrows = chatHeight >= 3;
    const trackHeight = Math.max(1, chatHeight - (arrows ? 2 : 0));
    // Mindest- und Maximalproportion: nie 0, nie die ganze Schiene –
    // bei kurzem Überlauf wirkt der Thumb sonst riesig.
    const proportional = Math.round((trackHeight * chatHeight) / Math.max(1, total));
    const thumbSize = Math.max(1, Math.min(proportional, Math.max(1, Math.round(trackHeight * 0.6))));
    const viewTop = max - offset; // 0 = oberste Log-Zeile sichtbar
    const thumbTop = Math.round(((trackHeight - thumbSize) * viewTop) / max);
    const column = leftWidth - 1;
    for (let row = 0; row < chatHeight; row++) {
      let cell: string;
      if (arrows && row === 0) cell = chalk.hex(colors.label)("▲");
      else if (arrows && row === chatHeight - 1) cell = chalk.hex(colors.label)("▼");
      else {
        const trackRow = arrows ? row - 1 : row;
        cell =
          trackRow >= thumbTop && trackRow < thumbTop + thumbSize
            ? chalk.hex(colors.amber)("█")
            : chalk.hex(colors.scrollTrack)("│");
      }
      const index = 2 + row;
      left[index] = `${padAnsi(truncateAnsi(left[index] ?? "", column), column)}${cell}`;
    }
    this.scrollbarHit = { column, topRow, height: chatHeight, arrows, thumbTop, thumbSize };
  }

  /** Liegt der Punkt auf der ↓ Zum Neuesten-Pill? */
  latestAt(x: number, y: number): boolean {
    const hit = this.latestHit;
    return !!hit && y === hit.row && x >= hit.start && x < hit.end;
  }

  /** Rückfrage-Karte über der Eingabe anzeigen (null blendet sie aus). */
  setAskState(state: AskState | null): void {
    this.askState = state;
  }

  /** Maus-Treffer auf der Rückfrage-Karte (0-basierte Frame-Koordinaten). */
  askHitAt(x: number, y: number): AskHit | null {
    for (const hit of this.askHits) {
      if (hit.row === y && x >= hit.start && x < hit.end) return hit;
    }
    return null;
  }

  /** Maus-Treffer auf einer Menü-Zeile über der Eingabe – Zeilenindex oder null. */
  inputMenuAt(x: number, y: number): number | null {
    const index = this.inputMenuHits.findIndex((hit) => hit.row === y && x >= hit.start && x < hit.end);
    return index >= 0 ? index : null;
  }

  /** Markieren-Umschalter im Footer an/aus (Anzeige; der Modus liegt im Chat). */
  setChatSelectMode(on: boolean): void {
    this.chatSelectMode = on;
  }

  /** Liegt der Punkt auf dem Markieren-Umschalter? */
  selectAt(x: number, y: number): boolean {
    const hit = this.selectHit;
    return !!hit && y === hit.row && x >= hit.start && x < hit.end;
  }

  /** Linksklick auf ↓ Zum Neuesten: ganz nach unten, Auto-Scroll wieder an. */
  latestClick(x: number, y: number): boolean {
    if (!this.latestAt(x, y)) return false;
    this.resetScroll();
    this.invalidate();
    this.renderNow();
    return true;
  }

  /** Höhe der Schiene (ohne Pfeile). */
  private trackHeight(hit: ScrollbarHit): number {
    return Math.max(1, hit.height - (hit.arrows ? 2 : 0));
  }

  /** Aktion eines Klicks auf die Scrollbar (0-basierte Frame-Koordinaten). */
  scrollbarActionAt(x: number, y: number): "up" | "down" | "seek" | "thumb" | null {
    const hit = this.scrollbarHit;
    if (!hit || x !== hit.column) return null;
    const row = y - hit.topRow;
    if (row < 0 || row >= hit.height) return null;
    if (hit.arrows && row === 0) return "up";
    if (hit.arrows && row === hit.height - 1) return "down";
    const trackRow = hit.arrows ? row - 1 : row;
    return trackRow >= hit.thumbTop && trackRow < hit.thumbTop + hit.thumbSize ? "thumb" : "seek";
  }

  /** Linksklick auf die Scrollbar ausführen; true = Klick wurde behandelt. */
  scrollbarClick(x: number, y: number): boolean {
    const action = this.scrollbarActionAt(x, y);
    if (!action) return false;
    // deferred: schnelle Klick-/Wheel-Folgen ergeben einen Frame.
    if (action === "up") this.scrollLines(3, true);
    else if (action === "down") this.scrollLines(-3, true);
    else if (action === "thumb") this.scrollbarBeginDrag(x, y);
    else this.scrollbarSeekAt(x, y);
    return true;
  }

  /**
   * Klick auf die Schiene: Der Thumb springt an die geklickte relative
   * Position (oben = älteste Zeile, unten = neueste).
   */
  scrollbarSeekAt(x: number, y: number): boolean {
    const hit = this.scrollbarHit;
    if (!hit || x !== hit.column) return false;
    const row = y - hit.topRow;
    if (row < 0 || row >= hit.height) return false;
    const trackRow = Math.max(0, Math.min(this.trackHeight(hit) - 1, row - (hit.arrows ? 1 : 0)));
    const travel = Math.max(1, this.trackHeight(hit) - hit.thumbSize);
    const target = Math.max(0, Math.min(travel, trackRow));
    this.setScrollOffset(Math.round(this.maxScroll() * (1 - target / travel)));
    this.invalidate();
    this.scheduleRender();
    return true;
  }

  /** Ziehen am Thumb starten; true = der Klick sitzt auf dem Thumb. */
  private scrollbarBeginDrag(x: number, y: number): boolean {
    const hit = this.scrollbarHit;
    if (!hit || x !== hit.column) return false;
    const trackRow = y - hit.topRow - (hit.arrows ? 1 : 0);
    if (trackRow < hit.thumbTop || trackRow >= hit.thumbTop + hit.thumbSize) return false;
    this.scrollDrag = { grab: trackRow - hit.thumbTop };
    return true;
  }

  /** Ziehen fortsetzen (Motion-Event): Der Thumb folgt dem Zeiger. */
  scrollbarDragTo(x: number, y: number): boolean {
    const hit = this.scrollbarHit;
    const drag = this.scrollDrag;
    if (!hit || !drag || x !== hit.column) return false;
    const trackRow = Math.max(
      0,
      Math.min(this.trackHeight(hit) - 1, y - hit.topRow - (hit.arrows ? 1 : 0)),
    );
    const travel = Math.max(1, this.trackHeight(hit) - hit.thumbSize);
    const target = Math.max(0, Math.min(travel, trackRow - drag.grab));
    this.setScrollOffset(Math.round(this.maxScroll() * (1 - target / travel)));
    this.invalidate();
    // Motion-Events kommen in Salven – ein Frame pro Batch reicht.
    this.scheduleRender();
    return true;
  }

  /** Ziehen beenden (Maus losgelassen). */
  scrollbarRelease(): void {
    this.scrollDrag = null;
  }

  /** Wird der Thumb gerade gezogen? (chat.ts schaltet dafür Motion-Events ein.) */
  get scrollbarDragging(): boolean {
    return this.scrollDrag !== null;
  }

  // ── Textauswahl im Chat ──────────────────────────────────────────────

  /** Ist gerade Chat-Text markiert? */
  get hasChatSelection(): boolean {
    return this.chatSelection !== null;
  }

  /** Markierung normalisiert: Start liegt immer vor Ende. */
  private chatSelectionRange(): {
    start: { row: number; col: number };
    end: { row: number; col: number };
  } | null {
    const selection = this.chatSelection;
    if (!selection) return null;
    const { anchor, focus } = selection;
    const before = anchor.row < focus.row || (anchor.row === focus.row && anchor.col <= focus.col);
    return before ? { start: anchor, end: focus } : { start: focus, end: anchor };
  }

  /** Linke Maustaste im Chat gedrückt: Markierung beginnen (nie in der Sidebar). */
  beginChatSelection(x: number, y: number): boolean {
    const view = this.chatViewport;
    if (!view) return false;
    if (y < view.topRow || y >= view.topRow + view.height) return false;
    if (x < 0 || x >= view.width) return false;
    this.chatSelection = { anchor: { row: y, col: x }, focus: { row: y, col: x } };
    this.invalidate();
    return true;
  }

  /** Maus gezogen: Markierung bis zur Position erweitern (auf den Chat geklemmt). */
  extendChatSelection(x: number, y: number): void {
    const view = this.chatViewport;
    if (!this.chatSelection || !view) return;
    this.chatSelection.focus = {
      row: Math.max(view.topRow, Math.min(view.topRow + view.height - 1, y)),
      col: Math.max(0, Math.min(view.width - 1, x)),
    };
    this.invalidate();
  }

  /** Markierung aufheben (Klick, Tippen oder Scrollen). */
  clearChatSelection(): void {
    if (!this.chatSelection) return;
    this.chatSelection = null;
    this.invalidate();
  }

  /** Markierten Chat-Text bereinigt liefern – ohne Sidebar, Rahmen oder Scrollbar. */
  selectedChatText(): string {
    const range = this.chatSelectionRange();
    const view = this.chatViewport;
    if (!range || !view) return "";
    const lines: string[] = [];
    for (let row = range.start.row; row <= range.end.row; row++) {
      if (row === range.end.row && range.end.col === 0 && row !== range.start.row) break;
      const text = stripAnsi(this.chatTextRows[row - view.topRow] ?? "");
      const from = row === range.start.row ? range.start.col : 0;
      const to = row === range.end.row ? range.end.col : visibleWidth(text);
      lines.push(sliceAnsi(text, from, to));
    }
    return stripAnsi(lines.join("\n")).replace(/[ \t]+$/gm, "").trim();
  }

  /** Markierten Chat-Text mit dezenter Theme-Hintergrundfarbe hervorheben. */
  private paintChatSelection(left: string[], leftWidth: number): void {
    const range = this.chatSelectionRange();
    const view = this.chatViewport;
    if (!range || !view) return;
    // Resets im Text würden den Hintergrund beenden – abschnittsweise neu öffnen.
    const paint = (value: string): string =>
      value.includes("\x1b[0m")
        ? value
            .split("\x1b[0m")
            .map((part) => brand.selection(part))
            .join("\x1b[0m")
        : brand.selection(value);
    for (let row = range.start.row; row <= range.end.row; row++) {
      if (row === range.end.row && range.end.col === 0 && row !== range.start.row) break;
      const index = 2 + (row - view.topRow);
      const line = left[index] ?? "";
      const from = row === range.start.row ? range.start.col : 0;
      const to = row === range.end.row ? range.end.col : view.width;
      const head = sliceAnsi(line, 0, from);
      const middle = sliceAnsi(line, from, to);
      const tail = sliceAnsi(line, to, leftWidth);
      left[index] = `${padAnsi(head, from)}${paint(middle)}${tail}`;
    }
  }

  /** Liegt die Spalte x im linken Chat-/Eingabe-Bereich (nicht Sidebar)? */
  inChatArea(x: number): boolean {
    return x >= 0 && x < this.lastLeftWidth;
  }

  /** Innenbreite des Eingabetexts – Basis für die visuelle Cursor-Bewegung. */
  get inputWidth(): number {
    return this.lastInputTextWidth;
  }

  nextSpinnerFrame(): string {
    return SPINNER[this.spinnerTick++ % SPINNER.length];
  }

  // ── Eingabe ──────────────────────────────────────────────────────────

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

  /** Eine User-Karte: Gold-Kante, dunkler Grund, volle Breite, 1 Spalte Innenabstand. */
  private cardLines(text: string, width: number): string[] {
    const edge = brand.amber("┃");
    const background = chalk.bgHex(CARD_BG);
    const backgroundWidth = Math.max(1, width - 1);
    const contentWidth = Math.max(1, width - 2);
    // Resets im Inhalt (z. B. von wrapAnsi) würden den Hintergrund beenden – neu öffnen.
    const paint = (value: string): string =>
      value.includes("\x1b[0m") ? value.split("\x1b[0m").map((part) => background(part)).join("\x1b[0m") : background(value);
    const lines = [`${edge}${background(" ".repeat(backgroundWidth))}`];
    for (const source of text.split("\n")) {
      for (const part of wrapAnsi(source, contentWidth)) {
        const content = ` ${part}`;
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
    /** Klickbereich des Zugriffs-Pills, relativ zu rows. */
    permission: { row: number; start: number; end: number } | null;
    /** Klickbereich des Mode-Pills (Build/Plan), relativ zu rows. */
    mode: { row: number; start: number; end: number } | null;
  } {
    const textWidth = leftWidth - 3;
    // Für die Cursor-Bewegung (hoch/runter) im Editor merken.
    this.lastInputTextWidth = Math.max(4, textWidth);

    // Jede Karte bekommt eine Zeile Padding oben und unten – auf voller Breite.
    const card = (
      content: string[],
      cursor: { row: number; col: number } | null = null,
      hintRows: string[] = [],
      permission: { row: number; start: number; end: number } | null = null,
      mode: { row: number; start: number; end: number } | null = null,
    ): {
      rows: string[];
      inputHeight: number;
      hintHeight: number;
      cursor: { row: number; col: number } | null;
      permission: { row: number; start: number; end: number } | null;
      mode: { row: number; start: number; end: number } | null;
    } => ({
      rows: [this.cardBlank(leftWidth), ...content, this.cardBlank(leftWidth), ...hintRows],
      inputHeight: content.length + 2,
      hintHeight: hintRows.length,
      cursor: cursor ? { row: cursor.row + 1, col: cursor.col } : null,
      permission,
      mode,
    });

    if (this.confirmState) {
      const choices = this.confirmState.allowAlways
        ? "[j]a  [n]ein  [a]lle (voller Zugriff speichern)"
        : "[j]a  [n]ein";
      const question = `${brand.amber("?")} ${this.confirmState.message}  ${chalk.gray(choices)}`;
      // Mehrzeilig umbrechen: auch lange Befehle bleiben vollständig lesbar.
      const wrapped = wrapAnsi(question, Math.max(12, leftWidth - 4));
      return card(
        wrapped.map((line) => this.cardLine(` ${line}`, leftWidth)),
        null,
        [],
        null,
      );
    }

    const visual = visualLines(this.inputValue, textWidth);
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
        // Während eines Turns bleibt die Eingabe offen – für /btw.
        const text = this.ghostText
          ? ghostHint(this.ghostText)
          : chalk.gray(
              this.busy ? "Antwort läuft – tippen reiht ein · Alt+Enter sofort · Esc bricht ab …" : PLACEHOLDER,
            );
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

    const busyHint = this.busy ? this.busyHintLine(Math.max(1, leftWidth - 1)) : null;
    const hintText = this.inputHint ?? busyHint;
    // Zugriff und Arbeitsmodus als klickbare Pills direkt unter der Eingabebox.
    const permissionText = renderPermissionPill(this.permissionMode);
    const modeText =
      this.agentMode === "plan" ? chalk.hex("#7DD3FC").bold("▸ Plan Mode") : brand.amber("▸ Build Mode");
    const permissionStart = 1;
    const modeStart = permissionStart + visibleWidth(permissionText) + visibleWidth(" · Alt+A") + 3;
    const controlsLine = padAnsi(
      ` ${permissionText} ${chalk.gray("· Alt+A")}   ${modeText} ${chalk.gray("· Alt+M")}`,
      leftWidth,
    );
    const hintRows = [controlsLine, ...(hintText ? [padAnsi(` ${hintText}`, leftWidth)] : [])];
    return card(
      rows,
      cursorPosition,
      hintRows,
      { row: rows.length + 2, start: permissionStart, end: permissionStart + visibleWidth(permissionText) },
      { row: rows.length + 2, start: modeStart, end: modeStart + visibleWidth(modeText) },
    );
  }

  /**
   * Busy-Hinweis in der längsten Variante, die noch in die Zeile passt:
   * Segmente werden als Ganzes weggelassen bzw. durch Kurzformen ersetzt –
   * nie mitten im Wort abgeschnitten (kein „Esc/Ctrl+C bric").
   */
  private busyHintLine(width: number): string {
    const spinner = brand.amber(this.nextSpinnerFrame());
    const head = `${spinner} ${chalk.gray("openKot arbeitet…")}`;
    const variants = [
      "Enter reiht ein  ·  Alt+Enter sofort  ·  Esc/Ctrl+C bricht ab",
      "Enter reiht ein  ·  Esc/Ctrl+C bricht ab",
      "Enter reiht ein  ·  Esc bricht ab",
      "Esc bricht ab",
    ];
    for (const variant of variants) {
      const line = `${head}  ·  ${chalk.gray(variant)}`;
      if (visibleWidth(line) <= width) return line;
    }
    if (visibleWidth(head) <= width) return head;
    const compact = `${spinner} ${chalk.gray("arbeitet…")}`;
    return visibleWidth(compact) <= width ? compact : spinner;
  }

  /**
   * Angehängte Kontext-Pills als Zeilen mit Klick-Regionen:
   * [× @AppController.cs · 1.2k tok] – die ×-Region ist die ganze Pill.
   */  private renderContextPills(width: number): Array<{
    line: string;
    hits: Array<{ start: number; end: number; id: number }>;
  }> {
    if (this.contextPills.length === 0) return [];
    const rows: Array<{ line: string; hits: Array<{ start: number; end: number; id: number }> }> = [];
    let line = "";
    let hits: Array<{ start: number; end: number; id: number }> = [];
    const flush = (): void => {
      if (!line) return;
      rows.push({ line, hits });
      line = "";
      hits = [];
    };
    for (const pill of this.contextPills) {
      const suffix = pill.meta !== undefined ? (pill.meta ? ` ${pill.meta}` : "") : ` · ${formatTokens(pill.tokens)} tok`;
      const plain = `[${pill.label} ×${suffix}]`;
      const pillWidth = visibleWidth(plain);
      if (line && visibleWidth(line) + 1 + pillWidth > width) flush();
      const start = line ? visibleWidth(line) + 1 : 0;
      const styled = `[${brand.white(pill.label)} ${brand.amber("×")}${chalk.gray(suffix)}]`;
      line += `${line ? " " : ""}${styled}`;
      hits.push({ start, end: start + pillWidth, id: pill.id });
    }
    flush();
    return rows;
  }

  /**
   * Kompakte Live-Zeile(n) laufender Subagenten über der Eingabe:
   * ▸ Subagent 1/2: Aufgabe … · tool
   */
  private renderSubAgentBar(width: number): string[] {
    if (this.subAgents.length === 0) return [];
    const total = this.subAgents.length;
    const lines = this.subAgents.slice(0, 2).map((agent, index) => {
      const status = agent.tool ? `${agent.tool} …` : "arbeitet …";
      const taskWidth = Math.max(8, width - 34);
      return padAnsi(
        ` ${brand.amber("▸")} ${brand.white(`Subagent ${index + 1}/${total}:`)} ${chalk.gray(truncateAnsi(agent.task, taskWidth))} ${brand.sand(status)}`,
        width,
      );
    });
    if (total > 2) lines.push(padAnsi(` ${chalk.gray(`… +${total - 2} weitere`)}`, width));
    return lines;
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
    // Markierung im Eingabefeld: brand.selection als Hintergrund (Theme-farben).
    return `${before}${brand.selection(middle)}${after}`;
  }

  /** Ein Log-Eintrag zu fertigen Zeilen + Klick-Regionen (Zeilen relativ zum Eintrag). */
  private renderEntry(entry: LogEntry, width: number): EntryRender {
    if (typeof entry === "string") return { lines: wrapAnsi(entry, width), hits: [] };
    if ("card" in entry) {
      const lines = this.cardLines(entry.card, width);
      const ref = entry.ref;
      const hits =
        ref === undefined
          ? []
          : lines.map((_, row) => ({ row, start: 0, end: width, action: "user-menu" as const, ref, label: "Nachricht" }));
      return { lines, hits };
    }
    if ("actions" in entry) return this.actionLines(entry.actions, entry.pills, width);
    if ("btw" in entry) return this.btwLines(entry.btw, width);
    if ("race" in entry) return this.raceLines(entry.race, width);
    return this.codeBlockLines(entry.code, width);
  }

  /** renderEntry mit Cache – mutierende Einträge (btw/race) bleiben immer frisch. */
  private renderEntryCached(entry: LogEntry, width: number): EntryRender {
    const theme = activeThemeName();
    if (typeof entry === "string") {
      const key = `${theme}\u0000${width}\u0000${entry}`;
      const hit = this.textCache.get(key);
      if (hit) return hit;
      const rendered = this.renderEntry(entry, width);
      if (this.textCache.size >= 1200) this.textCache.clear();
      this.textCache.set(key, rendered);
      return rendered;
    }
    if ("btw" in entry || "race" in entry) return this.renderEntry(entry, width);
    const hit = this.entryCache.get(entry);
    if (hit && hit.width === width && hit.theme === theme) return hit.render;
    const rendered = this.renderEntry(entry, width);
    if (this.entryCache.size >= 4500) this.entryCache.clear();
    this.entryCache.set(entry, { width, theme, render: rendered });
    return rendered;
  }

  /** /race-Vergleich: zwei Spalten mit eigenem Kopf, bei schmaler Breite gestapelt. */
  private raceLines(race: RaceEntry, width: number): EntryRender {
    const gap = 3;
    const hairline = (text: string): string => brand.hairline(text);
    const header = (side: RaceSide, color: (value: string) => string): string =>
      `${brand.amber("◆")} ${bold(color(side.label))} ${side.done ? chalk.gray("· fertig") : brand.amber("· …")}`;
    const body = (side: RaceSide, columnWidth: number): string[] => {
      const text = side.text || "denkt nach …";
      return wrapAnsi(side.done ? text : chalk.gray(text), columnWidth);
    };

    const lines: string[] = [chalk.gray(` ${truncateAnsi(race.prompt, Math.max(10, width - 2))}`)];
    if (width < 64) {
      for (const [side, color] of [
        [race.left, brand.amber],
        [race.right, brand.sand],
      ] as const) {
        lines.push(header(side, color), hairline("─".repeat(width)));
        lines.push(...body(side, width));
        lines.push("");
      }
      return { lines, hits: [] };
    }

    const columnWidth = Math.floor((width - gap) / 2);
    lines.push(padAnsi(header(race.left, brand.amber), columnWidth) + " ".repeat(gap) + header(race.right, brand.sand));
    lines.push(hairline("─".repeat(columnWidth)) + " ".repeat(gap) + hairline("─".repeat(columnWidth)));
    const left = body(race.left, columnWidth);
    const right = body(race.right, columnWidth);
    for (let index = 0; index < Math.max(left.length, right.length); index++) {
      lines.push(padAnsi(left[index] ?? "", columnWidth) + " ".repeat(gap) + (right[index] ?? ""));
    }
    return { lines, hits: [] };
  }

  /** BTW-Nebenfrage: eigener Rahmen mit [Schließen]-Pill im Header. */
  private btwLines(btw: { id: number; text: string; pending: boolean }, width: number): EntryRender {
    const boxWidth = Math.max(20, width);
    const inner = boxWidth - 2;
    const border = brand.warmGray;
    const pill = "[Schließen]";
    const pillWidth = visibleWidth(pill);
    const state = btw.pending ? "denkt nach …" : "Antwort";
    const fill = Math.max(1, inner - visibleWidth(state) - pillWidth - 10);
    let top = `${border("╭─")} ${brand.amber(`BTW · ${state}`)} ${border("─".repeat(fill))} `;
    const pillStart = visibleWidth(top);
    top += `${brand.sand(pill)} ${border("─╮")}`;

    const lines = [padAnsi(top, boxWidth)];
    const body = btw.text ? wrapAnsi(btw.text, Math.max(1, inner - 2)) : [""];
    for (const line of body) {
      lines.push(`${border("│")}${padAnsi(` ${line}`, inner)}${border("│")}`);
    }
    lines.push(border(`╰${"─".repeat(inner)}╯`));
    return {
      lines,
      hits: [{ row: 0, start: pillStart, end: pillStart + pillWidth, action: "close-btw", ref: btw.id, label: "Schließen" }],
    };
  }

  /** Meta-Zeile: Text und klickbare Pills kompakt linksbündig hintereinander. */
  private actionLines(text: string, pills: ScreenPill[], width: number): EntryRender {
    const raw = pills.map((pill) => `[${pill.label}]`);
    const pillsWidth =
      raw.reduce((sum, value) => sum + visibleWidth(value), 0) + Math.max(0, pills.length - 1) * 2;
    const left = truncateAnsi(text.trimEnd(), Math.max(1, width - pillsWidth - 2));
    let line = `${left}${pills.length > 0 ? "  " : ""}`;
    let x = visibleWidth(left) + (pills.length > 0 ? 2 : 0);
    const hits: EntryRender["hits"] = [];
    pills.forEach((pill, index) => {
      const pillWidth = visibleWidth(raw[index]);
      hits.push({ row: 0, start: x, end: x + pillWidth, action: pill.action, ref: pill.ref, label: pill.label });
      line += `${brand.amber("[")}${brand.sand(pill.label)}${brand.amber("]")}`;
      x += pillWidth;
      if (index < pills.length - 1) {
        line += " ";
        x += 1;
      }
    });
    return { lines: [line], hits };
  }

  /** Code-Box: ╭─ lang ──── [Kopieren] ─╮ · │ code │ · ╰────╯ */
  private codeBlockLines(
    block: { language: string; code: string; highlighted: string[]; ref: number },
    width: number,
  ): EntryRender {
    const boxWidth = Math.max(20, width);
    const inner = boxWidth - 2;
    const border = brand.warmGray;
    const pill = "[Kopieren]";
    const pillWidth = visibleWidth(pill);
    const langShown = truncateAnsi(block.language || "code", Math.max(1, Math.min(14, inner - pillWidth - 10)));
    const langWidth = visibleWidth(langShown);
    const fill = Math.max(1, inner - langWidth - pillWidth - 6);
    let top = `${border("╭─")} ${brand.amber(langShown)} ${border("─".repeat(fill))} `;
    const pillStart = visibleWidth(top);
    top += `${brand.sand(pill)} ${border("─╮")}`;

    const lines = [padAnsi(top, boxWidth)];
    for (const line of block.highlighted) {
      lines.push(`${border("│")}${padAnsi(` ${truncateAnsi(line, inner - 2)}`, inner)}${border("│")}`);
    }
    lines.push(border(`╰${"─".repeat(inner)}╯`));

    return {
      lines,
      hits: [{ row: 0, start: pillStart, end: pillStart + pillWidth, action: "copy-code", ref: block.ref, label: "Kopieren" }],
    };
  }

  /**
   * Alle fertig gerenderten Chat-Zeilen (inkl. Startindex pro Log-Eintrag).
   * Der Cache hängt nur an Log-Inhalt, Chatbreite und Theme – Scrollen ändert
   * nichts davon, also kostet ein Scroll-Frame nur noch ein slice().
   */
  private chatLines(width: number): ChatLinesCache {
    const theme = activeThemeName();
    const cache = this.linesCache;
    if (cache && cache.width === width && cache.version === this.logContentVersion && cache.theme === theme) {
      return cache;
    }
    const lines: string[] = [];
    const entryStarts: number[] = [];
    const renders: EntryRender[] = [];
    for (const entry of this.logLines) {
      const render = this.renderEntryCached(entry, width);
      entryStarts.push(lines.length);
      renders.push(render);
      for (const line of render.lines) lines.push(line);
    }
    this.linesCache = { width, version: this.logContentVersion, theme, lines, entryStarts, renders };
    return this.linesCache;
  }

  /** Partial (noch offene Streaming-Zeile) als visuelle Zeilen. */
  private partialLines(width: number): string[] {
    return this.partial ? wrapAnsi(this.partial, width) : [];
  }

  /** Alle gerenderten Zeilen des Logs – Basis für die exakte Scroll-Klemmung. */
  private totalLogLines(width: number): number {
    return this.chatLines(width).lines.length + this.partialLines(width).length;
  }

  /**
   * Fenster auf das Log: zeigt die letzten `height` Zeilen, um `offset` Zeilen
   * nach oben verschoben. Liefert Klick-Regionen relativ zum Fenster.
   */
  private visibleLog(width: number, height: number, offset = 0): { lines: string[]; hits: LogHit[] } {
    const cache = this.chatLines(width);
    const partial = this.partialLines(width);
    const total = cache.lines.length + partial.length;
    const want = height + Math.max(0, offset);
    const start = Math.max(0, total - want);
    const end = Math.min(total, start + height);

    // Nur den sichtbaren Ausschnitt aus dem gecachten Zeilen-Array schneiden.
    const lines: string[] = [];
    if (start < cache.lines.length) {
      lines.push(...cache.lines.slice(start, Math.min(end, cache.lines.length)));
    }
    if (end > cache.lines.length) {
      lines.push(...partial.slice(Math.max(0, start - cache.lines.length), Math.max(0, end - cache.lines.length)));
    }

    // Klick-Regionen nur der sichtbaren Einträge einsammeln.
    const hits: LogHit[] = [];
    for (let index = 0; index < cache.entryStarts.length; index++) {
      const entryStart = cache.entryStarts[index];
      if (entryStart >= end) break;
      const render = cache.renders[index];
      if (entryStart + render.lines.length <= start) continue;
      for (const hit of render.hits) {
        const row = entryStart + hit.row - start;
        if (row >= 0 && row < height) hits.push({ ...hit, row });
      }
    }
    return { lines: lines.slice(0, height), hits };
  }

  compose(): string[] {
    const { columns, rows } = this.term.size();
    const width = Math.max(1, columns);
    // Nie mehr Zeilen zeichnen, als das Terminal wirklich hat – sonst scrollt
    // die letzte Zeile hoch und die Shell-Prompt darunter wird sichtbar.
    const height = Math.max(1, rows);
    const tabHeight = this.tabBar ? TAB_BAR_HEIGHT : 0;
    const bodyHeight = height - tabHeight;

    this.cursorPosition = null;
    this.emptyHits = [];
    this.logHits = [];
    this.contextHits = [];
    this.changesHit = null;
    this.permissionHit = null;
    this.modeHit = null;
    this.scrollbarHit = null;
    this.latestHit = null;
    this.selectHit = null;
    this.askHits = [];
    this.inputMenuHits = [];
    this.chatViewport = null;
    this.chatTextRows = [];
    if (this.isEmptyState) return this.composeEmpty(width, height, tabHeight, bodyHeight);
    return this.composeChat(width, height, bodyHeight, tabHeight);
  }

  /** Zentrierter Startscreen: Logo, kompakte Eingabe-Card (max. 76), Schnellstart-Hints. */
  private composeEmpty(width: number, height: number, tabHeight: number, bodyHeight: number): string[] {
    const cardWidth = Math.min(EMPTY_CARD_MAX_WIDTH, Math.max(20, width - 4));
    const input = this.composeInput(cardWidth);
    const pillRows = this.renderContextPills(cardWidth);
    const queueLines = this.queueState ? queueBarLines(this.queueState, cardWidth) : [];
    const logo = openKotBanner()
      .replace(/^\n+|\n+$/g, "")
      .split("\n");
    const blockHeight =
      logo.length +
      EMPTY_META_HEIGHT +
      (this.updateNotice ? 1 : 0) +
      EMPTY_GAP +
      this.inputMenu.length +
      pillRows.length +
      queueLines.length +
      input.rows.length +
      EMPTY_GAP +
      1 +
      (this.contextNotice ? 1 : 0);
    const top = tabHeight + Math.max(0, Math.floor((bodyHeight - blockHeight) / 2));
    const frame: string[] = new Array(height).fill("");
    const centered = (line: string): string =>
      `${" ".repeat(Math.max(0, Math.floor((width - visibleWidth(line)) / 2)))}${line}`;

    if (this.tabBar) {
      const bar = renderTabBar(this.tabBar.labels, this.tabBar.active, width);
      for (let row = 0; row < bar.lines.length && row < height; row++) frame[row] = bar.lines[row];
    }

    let row = top;
    for (const line of logo) {
      if (row >= height) break;
      frame[row] = centered(line);
      row++;
    }
    // Version dezent, Slogan in edlem Gold – beides direkt unter dem Logo.
    if (row < height) frame[row++] = centered(brand.label(openKotVersion()));
    if (row < height) frame[row++] = centered(goldGradient(EMPTY_SLOGAN));
    // Update-Hinweis direkt darunter, sobald der Hintergrund-Check etwas findet.
    if (this.updateNotice && row < height) frame[row++] = centered(brand.amber(this.updateNotice));
    row += EMPTY_GAP;

    const cardOffset = Math.max(0, Math.floor((width - cardWidth) / 2));
    // @-Datei-Menü direkt über der Eingabe-Card, bündig mit ihr.
    for (const line of this.inputMenu) {
      if (row < height) frame[row] = `${" ".repeat(cardOffset)}${padAnsi(line, cardWidth)}`;
      this.inputMenuHits.push({ row, start: cardOffset, end: cardOffset + cardWidth });
      row++;
    }
    // Angehängte Kontext-Pills zwischen Menü und Eingabe – klickbar.
    for (const pill of pillRows) {
      if (row < height) frame[row] = `${" ".repeat(cardOffset)}${padAnsi(pill.line, cardWidth)}`;
      for (const hit of pill.hits) {
        this.contextHits.push({
          row,
          start: cardOffset + hit.start,
          end: cardOffset + hit.end,
          id: hit.id,
        });
      }
      row++;
    }
    // Warteschlange direkt über der Eingabe-Card.
    for (const line of queueLines) {
      if (row < height) frame[row] = `${" ".repeat(cardOffset)}${padAnsi(line, cardWidth)}`;
      row++;
    }
    const inputTop = row;
    for (const line of input.rows) {
      if (row < height) frame[row] = `${" ".repeat(cardOffset)}${line}`;
      row++;
    }
    // Zugriffs-Pill auch im Startscreen klickbar halten.
    this.permissionHit = input.permission
      ? {
          row: inputTop + input.permission.row,
          start: cardOffset + input.permission.start,
          end: cardOffset + input.permission.end,
        }
      : null;
    this.modeHit = input.mode
      ? {
          row: inputTop + input.mode.row,
          start: cardOffset + input.mode.start,
          end: cardOffset + input.mode.end,
        }
      : null;
    row += EMPTY_GAP;

    if (row < height) {
      const hint = this.renderEmptyHints(width, row);
      frame[row] = hint.line;
      this.emptyHits = hint.hits;
      row++;
    }
    if (this.contextNotice && row < height) {
      frame[row] = centered(this.contextNotice);
    }

    // Cursor sitzt in der zentrierten Eingabe-Card.
    this.cursorPosition = input.cursor
      ? { row: inputTop + input.cursor.row, col: cardOffset + input.cursor.col }
      : null;
    if (this.overlay || this.busy || this.confirmState) this.cursorPosition = null;

    // Overlays (z. B. Model-Hub) schweben über dem Startscreen.
    if (this.overlay) this.paintOverlay(frame, width, height);
    return frame.map((line) => padAnsi(line, width));
  }

  /** Schnellstart-Zeile unter der Eingabe; bei schmalen Terminals nur die Tasten. */
  private renderEmptyHints(
    width: number,
    row: number,
  ): { line: string; hits: Array<{ action: EmptyAction; row: number; start: number; end: number }> } {
    const separator = brand.hairline(" · ");
    const separatorWidth = visibleWidth(separator);
    const partsFor = (compact: boolean) =>
      EMPTY_HINTS.map((hint) => ({
        action: hint.action,
        text: compact ? brand.amber(hint.key) : `${brand.amber(hint.key)} ${chalk.gray(hint.label)}`,
      }));
    const measure = (parts: Array<{ text: string }>): number =>
      parts.reduce((sum, part) => sum + visibleWidth(part.text), 0) + separatorWidth * Math.max(0, parts.length - 1);

    let parts = partsFor(false);
    if (measure(parts) > width - 2) parts = partsFor(true);
    const total = measure(parts);
    let x = Math.max(0, Math.floor((width - total) / 2));
    const hits: Array<{ action: EmptyAction; row: number; start: number; end: number }> = [];
    let line = " ".repeat(x);
    parts.forEach((part, index) => {
      if (index > 0) {
        line += separator;
        x += separatorWidth;
      }
      const partWidth = visibleWidth(part.text);
      hits.push({ action: part.action, row, start: x, end: x + partWidth });
      line += part.text;
      x += partWidth;
    });
    return { line, hits };
  }

  private composeChat(width: number, height: number, bodyHeight: number, tabHeight: number): string[] {
    const sidebarOn = this.sidebarEnabled();
    const sidebarWidth = sidebarOn ? Math.min(SIDEBAR_WIDTH, width - 50) : 0;
    const separatorWidth = sidebarOn ? 1 : 0;
    const leftWidth = width - sidebarWidth - separatorWidth;

    const input = this.composeInput(leftWidth);
    const pillRows = this.renderContextPills(leftWidth);
    const menuHeight = this.inputMenu.length;
    const queueLines = this.queueState ? queueBarLines(this.queueState, leftWidth) : [];
    const subAgentLines = this.renderSubAgentBar(leftWidth);
    const askPanel = this.askState ? renderAskPanel(this.askState, leftWidth) : null;
    const askLines = askPanel?.lines ?? [];
    const inputHeight =
      input.inputHeight +
      input.hintHeight +
      menuHeight +
      pillRows.length +
      queueLines.length +
      subAgentLines.length +
      askLines.length;
    // Top-Bar + eine Zeile Luft darunter.
    const headerHeight = 1;
    const spacerHeight = 1;
    const footerHeight = 1;
    const chatHeight = Math.max(1, bodyHeight - headerHeight - spacerHeight - inputHeight - footerHeight);
    this.lastChatHeight = chatHeight;
    this.lastLeftWidth = leftWidth;

    // Pin berücksichtigen: beim Hochscrollen bleibt die Ansicht stehen, auch
    // wenn parallel neue Stream-Zeilen dazukommen.
    const scrollOffset = this.effectiveScrollOffset();
    const topBar = renderTopBar(
      {
        title: this.title,
        branch: this.branch,
        // Live-Sekunden des laufenden Tools bzw. der Bestätigungs-Hinweis.
        status: this.stats.liveStatus(),
        scrolledBack: scrollOffset,
      },
      leftWidth,
    );
    const log = this.visibleLog(leftWidth, chatHeight, scrollOffset);
    // Klick-Regionen auf absolute Frame-Zeilen verschieben (Tab-Leiste + Top-Bar + Luft).
    this.logHits = log.hits.map((hit) => ({ ...hit, row: hit.row + tabHeight + headerHeight + spacerHeight }));
    const left: string[] = [topBar, ""];
    for (let row = 0; row < chatHeight; row++) left.push(log.lines[row] ?? "");
    // Auswahl im Chat: Geometrie merken, markierten Text hervorheben.
    this.chatViewport = { topRow: tabHeight + headerHeight + spacerHeight, height: chatHeight, width: Math.max(1, leftWidth - 1) };
    this.chatTextRows = log.lines;
    this.paintChatSelection(left, leftWidth);
    this.renderChatChrome(left, leftWidth, chatHeight, tabHeight);
    // Live-Status laufender Subagenten direkt über der Eingabe.
    left.push(...subAgentLines);
    // Datei-/Slash-Menü sitzt direkt über der Eingabe-Card (klickbar).
    const menuTop = left.length;
    left.push(...this.inputMenu);
    this.inputMenuHits = this.inputMenu.map((_, index) => ({
      row: tabHeight + menuTop + index,
      start: 0,
      end: leftWidth,
    }));
    // Kontext-Pills zwischen Menü und Eingabe (klickbar zum Entfernen).
    const pillsTop = tabHeight + headerHeight + spacerHeight + chatHeight + subAgentLines.length + menuHeight;
    pillRows.forEach((pill, index) => {
      left.push(pill.line);
      for (const hit of pill.hits) {
        this.contextHits.push({ row: pillsTop + index, start: hit.start, end: hit.end, id: hit.id });
      }
    });
    // Warteschlange direkt über der Eingabe-Card.
    left.push(...queueLines);
    // Rückfrage-Karte (askUser) direkt über der Eingabe, mit Hit-Boxes.
    const askTop = left.length;
    left.push(...askLines);
    if (askPanel) {
      for (const hit of askPanel.hits) this.askHits.push({ ...hit, row: tabHeight + askTop + hit.row });
    }
    const inputTop = left.length;
    left.push(...input.rows);
    // Zugriffs-Pill als Klickregion merken (absolute Frame-Zeile).
    this.permissionHit = input.permission
      ? { row: tabHeight + inputTop + input.permission.row, start: input.permission.start, end: input.permission.end }
      : null;
    this.modeHit = input.mode
      ? { row: tabHeight + inputTop + input.mode.row, start: input.mode.start, end: input.mode.end }
      : null;
    const footer = renderFooterBar(
      {
        folder: this.folder,
        branch: this.branch,
        stats: this.stats,
        chatSelect: this.chatSelectMode,
        updateVersion: this.updateVersion,
      },
      leftWidth,
    );
    left.push(footer.line);
    this.selectHit = footer.selectHit
      ? { row: tabHeight + left.length - 1, start: footer.selectHit.start, end: footer.selectHit.end }
      : null;

    // Cursor absolut positionieren (Tab-Leiste + Header + Luft + Chat + Menü + Pills davor).
    this.cursorPosition = input.cursor
      ? {
          row:
            tabHeight +
            headerHeight +
            spacerHeight +
            chatHeight +
            subAgentLines.length +
            menuHeight +
            pillRows.length +
            queueLines.length +
            askLines.length +
            input.cursor.row,
          col: input.cursor.col,
        }
      : null;
    // Bei offenem Overlay gehört der Cursor der Palette (eigener Block-Cursor im Fenster).
    if (this.overlay) this.cursorPosition = null;

    const right = sidebarOn
      ? renderSidebarPanel(
          {
            stats: this.stats,
            title: this.title,
            services: this.services,
            changes: this.changes,
            branch: this.branch,
            baseBranch: this.changesBase,
            subAgents: this.subAgents,
            tasks: this.taskState,
          },
          sidebarWidth,
          bodyHeight,
        )
      : [];

    this.changesHit = null;
    if (sidebarOn) {
      const colStart = leftWidth + separatorWidth;
      const start = right.findIndex((line) => stripAnsi(line).includes("ÄNDERUNGEN"));
      if (start >= 0) {
        let endRow = right.length;
        for (let i = start + 1; i < right.length; i++) {
          if (stripAnsi(right[i]).includes("DIENSTE")) { endRow = i; break; }
        }
        this.changesHit = { rowStart: tabHeight + start, rowEnd: tabHeight + endRow, colStart, colEnd: colStart + sidebarWidth };
      }
    }

    const frame: string[] = [];
    if (this.tabBar) {
      const bar = renderTabBar(this.tabBar.labels, this.tabBar.active, width);
      for (const line of bar.lines) frame.push(padAnsi(line, width));
    }
    for (let row = 0; row < bodyHeight; row++) {
      const leftLine = padAnsi(left[row] ?? "", leftWidth);
      if (!sidebarOn) {
        frame.push(leftLine);
        continue;
      }
      const rightLine = padAnsi(right[row] ?? "", sidebarWidth);
      frame.push(`${leftLine}${brand.hairline("│")}${rightLine}`);
    }
    if (this.overlay) this.paintOverlay(frame, width, height);
    return frame;
  }

  /** Legt die Overlay-Zeilen deckend und zentriert über den fertigen Frame. */
  private paintOverlay(frame: string[], width: number, height: number): void {
    if (!this.overlay) return;
    const lines = this.overlay(width);
    if (lines.length === 0) return;
    // Blickdicht: erst die komplette Fläche mit der Hintergrundfarbe füllen.
    if (this.overlayBackground) {
      const blank = chalk.bgHex(this.overlayBackground)(" ".repeat(width));
      for (let index = 0; index < frame.length; index++) frame[index] = blank;
    }
    const boxWidth = Math.max(...lines.map((line) => visibleWidth(line)));
    const x = this.overlayPlacement
      ? Math.max(0, Math.min(this.overlayPlacement.x, width - boxWidth))
      : Math.max(0, Math.floor((width - boxWidth) / 2));
    const y = this.overlayPlacement
      ? Math.max(0, Math.min(this.overlayPlacement.y, height - lines.length))
      : Math.max(0, Math.floor((height - lines.length) / 2));
    const rightWidth = Math.max(0, width - x - boxWidth);
    for (let index = 0; index < lines.length && y + index < height; index++) {
      const base = frame[y + index] ?? "";
      // Beide Seiten auf exakte Spaltenbreite auffüllen: kurze/leere
      // Hintergrundzeilen dürfen das Modal nicht nach links verschieben.
      const left = padAnsi(sliceAnsi(base, 0, x), x);
      const right = padAnsi(sliceAnsi(base, x + boxWidth, width), rightWidth);
      frame[y + index] = `${left}${padAnsi(lines[index], boxWidth)}${right}`;
    }
  }

  // ── Zeichnen ─────────────────────────────────────────────────────────

  invalidate(): void {
    this.frame = null;
  }

  /**
   * OSC-0-Sequenz für den Tab-Titel: `oK | <Chat-Titel>`.
   * Steuerzeichen werden entfernt; gesendet wird sie nur bei echter Änderung.
   */
  private tabTitle(): string {
    const clean = this.title.replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
    const short = clean.length > 60 ? `${clean.slice(0, 59)}…` : clean;
    return `\x1b]0;oK | ${short || "Chat"}\x07`;
  }

  /**
   * Schreibt einen kompletten Frame als EINEN String in genau einem
   * process.stdout.write – inklusive Synchronized-Output-Klammer. Jede
   * Render-Runde (Streaming-Tick, Spinner, Resize) malt den ganzen Viewport
   * von Zeile 1 bis rows neu: nur so kann ein verschobener Bildschirm nie
   * dauerhaft kaputt bleiben und es gibt keine Teil-Writes mit relativem
   * Cursor. Nach der letzten Zeile folgt garantiert kein Zeilenumbruch.
   */
  private flush(frame: string[]): void {
    const { columns, rows } = this.term.size();
    const width = Math.max(1, columns);
    const height = Math.max(1, rows);
    // Harte Garantie: exakt rows Zeilen, die unterste Zeile inklusive. Kürzere
    // Frames werden aufgefüllt, längere abgeschnitten – nie über das Terminal
    // hinaus zeichnen, sonst scrollt die Shell-Prompt darunter hervor.
    const next = frame.slice(0, height);
    while (next.length < height) next.push("");
    let out = "";

    const title = this.tabTitle();
    if (title !== this.lastTitle) {
      out += title;
      this.lastTitle = title;
    }

    if (this.frame === null) {
      // Voll-Reset inkl. Scrollback (3J): keine alten Shell-Zeilen unter der TUI.
      out += "\x1b[2J\x1b[3J";
    }
    // Explizit nach Hause: bricht ein eventuell noch offenes Auto-Wrap des
    // Terminals ab, bevor die erste Zeile absolut positioniert wird.
    out += "\x1b[H";
    // Jede Zeile absolut adressiert und deckend auf volle Breite gemalt –
    // kein Durchscheinen, keine relative Cursor-Bewegung.
    for (let row = 0; row < height; row++) {
      out += `\x1b[${row + 1};1H${this.paintRow(next[row], width)}`;
    }

    // Cursor: in der Eingabe-Card sichtbar, sonst versteckt. Nach dem
    // Voll-Repaint steht er immer am Zeilenende – deshalb bei jedem Frame neu
    // setzen, nicht nur bei Änderung.
    const cursor = !this.confirmState && this.cursorPosition ? this.cursorPosition : null;
    const shown = cursor !== null;
    if (cursor) out += `\x1b[${cursor.row + 1};${cursor.col}H`;
    if (shown !== this.lastCursorShown) {
      out += shown ? "\x1b[?25h" : "\x1b[?25l";
    }
    this.lastCursorShown = shown;

    // Kein \n nach der letzten Zeile: das Terminal darf nie nach oben scrollen.
    process.stdout.write(`\x1b[?2026h${out}\x1b[?2026l`);
    this.frame = next;
    this.lastFlushAt = Date.now();
  }

  /** Öffnende Hintergrund-Sequenz des aktiven Themes (leer ohne Farbausgabe). */
  private backgroundOpen(): string {
    const painted = chalk.bgHex(activeTheme().colors.background)(" ");
    return /^\x1b\[[0-9;]*m/.exec(painted)?.[0] ?? "";
  }

  /**
   * Eine Zeile deckend auf die volle Terminalbreite malen: rechts mit
   * Leerzeichen auffüllen und nach jedem Reset im Inhalt den Theme-Hintergrund
   * wieder öffnen. Damit bleibt keine Zelle für eine darunterliegende
   * cmd.exe-/PowerShell-Zeile offen.
   */
  private paintRow(line: string, width: number): string {
    const padded = padAnsi(truncateAnsi(this.sanitizeRow(line), width), width);
    const open = this.backgroundOpen();
    if (!open) return padded;
    const body = padded.replace(/\x1b\[(?:0|49)m/g, (reset) => `${reset}${open}`);
    return `${open}${body}\x1b[0m`;
  }

  /**
   * Entfernt rohe Steuerzeichen aus einer Frame-Zeile: \n, \r und \t würden
   * sonst das Cursor-Raster verschieben bzw. breiter als gezählt werden. Nur
   * ESC bleibt erhalten – es gehört zu den ANSI-Styles des Inhalts.
   */
  private sanitizeRow(line: string): string {
    return line
      .replace(/\t/g, " ")
      .replace(/\x1b(?![\[@-_])/g, " ")
      .replace(/[\x00-\x08\x0a-\x1a\x1c-\x1f\x7f]/g, " ");
  }

  /**
   * Nach einem Terminal-Resize: kompletten Diff-Puffer verwerfen und alle
   * Bereiche (Tabs, Chat, Sidebar, Karte, Eingabe, Fußzeile) auf voller neuer
   * Breite/Höhe neu zeichnen. Die 3J-Leerung räumt auch alte Shell-Zeilen ab.
   */
  resetView(): void {
    this.frame = null;
    this.lastCursorShown = false;
    this.lastTitle = "";
    this.renderNow();
  }

  renderNow(): void {
    if (this.renderTimer) {
      clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }
    // Nie zwei Frames gleichzeitig schreiben: währenddessen nur vormerken.
    if (this.rendering) {
      this.renderAgain = true;
      return;
    }
    // Während clack-Prompts gehört der Bildschirm dem Prompt – nicht reinmalen.
    if (this.suspended) return;
    // Live-Größe pro Frame prüfen (kein gecachter Startwert): bei Änderung
    // wird der Diff-Puffer verworfen und der Bildschirm in flush() geleert.
    this.syncSize();
    this.rendering = true;
    try {
      this.flush(this.compose());
    } finally {
      this.rendering = false;
    }
    if (this.renderAgain) {
      this.renderAgain = false;
      this.renderNow();
    }
  }

  /**
   * Liest columns/rows bei jedem Frame frisch und verwirft bei Änderung den
   * kompletten Puffer – so bleibt nie ein altes Layout stehen, auch wenn
   * Windows Terminal die neuen Werte erst spät meldet.
   */
  private syncSize(): boolean {
    const { columns, rows } = this.term.size();
    if (columns === this.lastCols && rows === this.lastRows) return false;
    this.lastCols = columns;
    this.lastRows = rows;
    this.frame = null;
    this.lastCursorShown = false;
    this.lastTitle = "";
    return true;
  }

  /**
   * Scroll-Frame: höchstens ein Render pro 16 ms (60 FPS). Alle Wheel-Deltas
   * eines Fensters sind dann schon im Offset summiert, und es baut sich keine
   * Render-Warteschlange auf.
   */
  private scheduleScrollRender(): void {
    if (this.suspended || this.scrollTimer) return;
    this.scrollTimer = setTimeout(() => {
      this.scrollTimer = null;
      this.renderNow();
    }, 16);
  }

  /**
   * Drosselt Neuzeichnungen: beim Streamen max. ~30 FPS (33 ms), beim Tippen
   * 60 FPS (16 ms). Mehrere Anschläge/Token pro Fenster werden zu einem Frame
   * gebündelt – die Eingabebox bleibt dadurch immer bedienbar.
   */
  scheduleRender(): void {
    if (this.suspended) return;
    if (this.renderTimer) return;
    const budget = this.busy ? 33 : 16;
    const wait = Math.max(0, budget - (Date.now() - this.lastFlushAt));
    this.renderTimer = setTimeout(() => {
      this.renderTimer = null;
      this.renderNow();
    }, wait);
  }

  async withSuspended<T>(fn: () => Promise<T>): Promise<T> {
    if (this.renderTimer) {
      clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }
    if (this.scrollTimer) {
      clearTimeout(this.scrollTimer);
      this.scrollTimer = null;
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
      // Nach suspend/resume hat das Terminal Cursor & Titel selbst angefasst.
      this.frame = null;
      this.lastCursorShown = false;
      this.lastTitle = "";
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
    if (this.scrollTimer) {
      clearTimeout(this.scrollTimer);
      this.scrollTimer = null;
    }
    this.frame = null;
  }
}
