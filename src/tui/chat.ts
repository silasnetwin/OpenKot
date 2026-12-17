import { isCancel, select } from "@clack/prompts";
import type { LanguageModel, ModelMessage } from "ai";
import chalk from "chalk";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, resolve } from "node:path";
import {
  ConfigError,
  describeModel,
  loadConfig,
  ollamaBaseURL,
  resolveModel,
  saveConfig,
  PROVIDERS,
  type CkConfig,
  type ProviderName,
} from "../agent/config.js";
import { AgentSession } from "../agent/engine.js";
import { describeAgentError, isAbortError } from "../agent/errors.js";
import type { AgentEvent } from "../agent/events.js";
import { listOllamaModels, pullOllamaModel } from "../agent/ollama.js";
import {
  collectAutoContext,
  currentMention,
  expandMentions,
  matchMention,
  repoFiles,
} from "../agent/smartContext.js";
import { baseSystemPrompt } from "../agent/system.js";
import { createAgentTools, type ConfirmChoice, type ToolRuntime } from "../agent/tools.js";
import { runCheck } from "../commands/check.js";
import { runCommit } from "../commands/commit.js";
import { currentBranch } from "../lib/git.js";
import { bold, brand, fail, hint, kot, setUiOutput } from "../lib/ui.js";
import {
  createSession,
  listSessions,
  loadSession,
  saveSession,
  titleFromMessage,
  type SessionRecord,
} from "../session/store.js";
import { padAnsi } from "./ansi.js";
import { renderBox } from "./box.js";
import { mentionCompletion, slashCompletion, suggestFollowUp, type TurnFacts } from "./completion.js";
import { lineEnd, lineStart, nextWordBoundary, previousWordBoundary, verticalTarget } from "./editor.js";
import { connectProvider, testConnection } from "./connect.js";
import { revertFileWrites, WriteJournal } from "./journal.js";
import { createHubState, hubEntries, renderModelHub, type HubState, type HubTab } from "./modelHub.js";
import { listOpenCodeModels, readOpenCodeSources } from "./opencodeImport.js";
import { filterPaletteActions, renderPaletteBox, type PaletteAction } from "./palette.js";
import { createStreamRenderer } from "./render.js";
import { Screen } from "./screen.js";
import { detectServices, type ServiceStatus } from "./services.js";
import { prepareOllama } from "./setup.js";
import { renderStatsReport, SIDEBAR_MIN_COLUMNS } from "./sidebar.js";
import { formatDuration, formatTokens, SessionStats } from "./stats.js";
import { Terminal, type Key } from "./term.js";

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function graphemesBefore(value: string, index: number): number {
  let last = 0;
  for (const part of segmenter.segment(value.slice(0, index))) last = part.index;
  return last;
}

function graphemeAt(value: string, index: number): number {
  const first = segmenter.segment(value.slice(index))[Symbol.iterator]().next().value as
    | { segment: string }
    | undefined;
  return first ? first.segment.length : 0;
}

/** Spiegelt alle Chat-Ausgaben zusätzlich ins Session-Transkript (für /sessions). */
interface Recorder {
  write(chunk: string): void;
  line(text: string): void;
  lines(texts: readonly string[]): void;
  /** User-Nachricht als volle Karte im Screen, lesbar im Transkript. */
  card(text: string): void;
  /** Noch nicht abgeschlossene Zeile (Streaming) – für sauberes Replay beim Tab-Wechsel. */
  readonly pending: string;
}

/**
 * Schreibt ins Transkript des Tabs und – nur wenn der Tab gerade aktiv ist –
 * zusätzlich auf den sichtbaren Screen. So können Turns im Hintergrund
 * weiterlaufen, ohne das Layout eines anderen Tabs zu zerschießen.
 */
function createRecorder(target: () => Screen | null, record: SessionRecord): Recorder {
  let partial = "";
  return {
    get pending() {
      return partial;
    },
    write(chunk) {
      target()?.write(chunk);
      const parts = (partial + chunk).split("\n");
      partial = parts.pop() ?? "";
      record.transcript.push(...parts);
    },
    line(text) {
      target()?.writeLine(text);
      record.transcript.push(text);
    },
    lines(texts) {
      for (const text of texts) this.line(text);
    },
    card(text) {
      target()?.writeCard(text);
      for (const line of text.split("\n")) record.transcript.push(`┃ ${line}`);
    },
  };
}

/** Ein Workspace-Tab: eigener Verlauf, cwd, Branch, Stats, Eingabe und Turn-Zustand. */
interface ChatTab {
  id: number;
  title: string;
  /** Titel, den die erste Nachricht ersetzen darf (Auto-Titel). */
  autoTitle: string;
  cwd: string;
  branch: string | null;
  session: AgentSession;
  stats: SessionStats;
  current: SessionRecord;
  journal: WriteJournal;
  recorder: Recorder;
  input: string;
  cursor: number;
  selectionAnchor: number | null;
  followUp: string | null;
  history: string[];
  historyIndex: number;
  historyDraft: string;
  busy: boolean;
  controller: AbortController | null;
  liveTimer: NodeJS.Timeout | null;
}

/** Interaktive Vollbild-TUI mit Sidebar, Sessions, Palette, Ghost-Text und Smart Context. */
export async function runChatTui(): Promise<void> {
  let cwd = process.cwd();
  let config: CkConfig = loadConfig();
  await prepareOllama(config);

  let activeModel: LanguageModel;
  try {
    activeModel = resolveModel(config);
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(fail(error.message));
      console.error(hint("Starte `ok config`, um Provider, Modell und API-Key einzurichten."));
      return;
    }
    throw error;
  }

  const term = new Terminal();

  // ── Multi-Tab-Workspaces ────────────────────────────────────────────
  // Der restliche Code arbeitet auf den Bindings des aktiven Tabs –
  // beim Wechseln werden Zustand und Screen des Tabs getauscht.
  let tabs: ChatTab[] = [];
  let activeTab: ChatTab;
  let tabCounter = 0;
  let services: ServiceStatus[] = [];

  let screen!: Screen;
  let stats!: SessionStats;
  let current!: SessionRecord;
  let journal!: WriteJournal;
  let recorder!: Recorder;
  let session!: AgentSession;

  const turnState: { controller: AbortController | null } = { controller: null };
  let busy = false;
  let liveTimer: NodeJS.Timeout | null = null;
  let exiting = false;
  let slashBusy = false;
  let hub: HubState | null = null;
  let hubPullController: AbortController | null = null;
  let hubResumeAfterConnect = false;
  let newTabPrompt: string | null = null;

  let inputValue = "";
  let cursor = 0;
  let selectionAnchor: number | null = null;
  let followUp: string | null = null;
  let history: string[] = [];
  let historyIndex = -1;
  let historyDraft = "";

  const selectionRange = (): { start: number; end: number } | null => {
    if (selectionAnchor === null || selectionAnchor === cursor) return null;
    return { start: Math.min(selectionAnchor, cursor), end: Math.max(selectionAnchor, cursor) };
  };

  const setInput = (value: string, nextCursor = value.length, anchor: number | null = null): void => {
    inputValue = value;
    cursor = Math.max(0, Math.min(nextCursor, value.length));
    selectionAnchor = anchor === null ? null : Math.max(0, Math.min(anchor, value.length));
    if (activeTab) {
      activeTab.input = inputValue;
      activeTab.cursor = cursor;
      activeTab.selectionAnchor = selectionAnchor;
    }
    screen.setInput(inputValue, cursor, selectionRange());
  };

  // ── Bestätigungen (pro Tab, fair in einer Queue) ────────────────────
  interface ConfirmRequest {
    tab: ChatTab;
    message: string;
    options: { allowAlways?: boolean };
    resolve: (choice: ConfirmChoice) => void;
  }
  const confirmQueue: ConfirmRequest[] = [];
  let confirmResolver: ((choice: ConfirmChoice) => void) | null = null;

  const showNextConfirm = (): void => {
    if (confirmResolver || confirmQueue.length === 0) return;
    // Erst wenn kein Overlay im Weg ist – die Bestätigung geht sonst verloren.
    if (hub || palette || newTabPrompt !== null) return;
    const request = confirmQueue[0];
    // Der Tab, der fragt, bekommt den Fokus – auch wenn er im Hintergrund lief.
    if (request.tab !== activeTab) switchTab(request.tab);
    confirmResolver = request.resolve;
    screen.setConfirm({ message: request.message, allowAlways: request.options.allowAlways ?? false });
    screen.renderNow();
  };

  const askConfirm = (tab: ChatTab, message: string, options: { allowAlways?: boolean } = {}): Promise<ConfirmChoice> =>
    new Promise((resolvePromise) => {
      confirmQueue.push({ tab, message, options, resolve: resolvePromise });
      showNextConfirm();
    });

  const resolveConfirm = (choice: ConfirmChoice): void => {
    const request = confirmQueue.shift();
    confirmResolver = null;
    screen.setConfirm(null);
    request?.resolve(choice);
    screen.renderNow();
    showNextConfirm();
  };

  const isDirectory = (path: string): boolean => {
    try {
      return existsSync(path) && statSync(path).isDirectory();
    } catch {
      return false;
    }
  };

  const resolveFolder = (value: string): string => {
    let raw = value.trim();
    if (!raw) return cwd;
    if (raw === "~") raw = homedir();
    else if (raw.startsWith("~/") || raw.startsWith("~\\")) raw = resolve(homedir(), raw.slice(2));
    return isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw);
  };

  const createTab = (folder: string): ChatTab => {
    const record = createSession({ provider: config.provider, model: config.model });
    const tabStats = new SessionStats({ provider: config.provider, model: config.model });
    const tabJournal = new WriteJournal();
    const tab: ChatTab = {
      id: ++tabCounter,
      title: record.title,
      autoTitle: record.title,
      cwd: folder,
      branch: currentBranch(folder),
      session: null as unknown as AgentSession,
      stats: tabStats,
      current: record,
      journal: tabJournal,
      recorder: null as unknown as Recorder,
      input: "",
      cursor: 0,
      selectionAnchor: null,
      followUp: null,
      history: [],
      historyIndex: -1,
      historyDraft: "",
      busy: false,
      controller: null,
      liveTimer: null,
    };
    tab.recorder = createRecorder(() => (tab === activeTab ? screen : null), record);
    const runtime: ToolRuntime = {
      cwd: folder,
      confirm: (message, options) => askConfirm(tab, message, options),
      notify: (message) => {
        tab.recorder.line(message);
        if (tab === activeTab) screen.scheduleRender();
      },
      onFileWrite: (path, before) => tabJournal.record({ path, before }),
    };
    tab.session = new AgentSession({
      model: activeModel,
      system: baseSystemPrompt(folder),
      tools: createAgentTools("full", runtime),
      maxSteps: 15,
    });
    return tab;
  };

  const saveActiveTabState = (): void => {
    activeTab.input = inputValue;
    activeTab.cursor = cursor;
    activeTab.selectionAnchor = selectionAnchor;
    activeTab.followUp = followUp;
    activeTab.history = history;
    activeTab.historyIndex = historyIndex;
    activeTab.historyDraft = historyDraft;
    activeTab.busy = busy;
    activeTab.controller = turnState.controller;
    activeTab.liveTimer = liveTimer;
    activeTab.current = current;
    activeTab.recorder = recorder;
  };

  const installTab = (tab: ChatTab): void => {
    activeTab = tab;
    cwd = tab.cwd;
    stats = tab.stats;
    current = tab.current;
    journal = tab.journal;
    recorder = tab.recorder;
    session = tab.session;
    inputValue = tab.input;
    cursor = tab.cursor;
    selectionAnchor = tab.selectionAnchor;
    followUp = tab.followUp;
    history = tab.history;
    historyIndex = tab.historyIndex;
    historyDraft = tab.historyDraft;
    busy = tab.busy;
    turnState.controller = tab.controller;
    liveTimer = tab.liveTimer;
  };

  /** Replay des Transkripts beim Tab-Wechsel – Karten bleiben Karten. */
  const replayTranscript = (tab: ChatTab): void => {
    screen.clearLog();
    const lines = tab.current.transcript.slice(-500);
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      if (line.startsWith("┃ ")) {
        const card = [line.slice(2)];
        while (index + 1 < lines.length && lines[index + 1].startsWith("┃ ")) card.push(lines[++index].slice(2));
        screen.writeCard(card.join("\n"));
      } else {
        screen.writeLine(line);
      }
    }
    const pending = tab.recorder.pending;
    if (pending) screen.write(pending);
  };

  /** Tab-Leiste: unbenannte Chats zeigen den Projektordner, benannte ihren Titel. */
  const tabLabel = (tab: ChatTab): string =>
    tab.title === "Neuer Chat" ? basename(tab.cwd) || "Chat" : tab.title;

  const syncTabBar = (): void => {
    screen.setTabs(
      tabs.map((tab) => `${tabLabel(tab)}${tab.busy ? " …" : ""}`),
      Math.max(0, tabs.indexOf(activeTab)),
    );
  };

  const rebuildView = (): void => {
    screen = new Screen(term, stats, {
      title: current.title,
      branch: activeTab.branch,
      folder: cwd,
      sidebar: true,
    });
    screen.setServices(services);
    // Leere Tabs zeigen automatisch den zentrierten Startscreen (Screen.isEmptyState).
    replayTranscript(activeTab);
    screen.setInput(inputValue, cursor, selectionRange());
    updateCompletions();
    screen.setStatus(busy ? stats.status : "Bereit");
    screen.setBusy(busy);
    syncTabBar();
    screen.renderNow();
  };

  const switchTab = (target: ChatTab): void => {
    if (!target) return;
    if (target === activeTab) {
      screen.renderNow();
      return;
    }
    saveActiveTabState();
    screen.dispose();
    target.branch = currentBranch(target.cwd);
    installTab(target);
    rebuildView();
  };

  const cycleTab = (delta: number): void => {
    if (tabs.length < 2) return;
    const index = tabs.indexOf(activeTab);
    switchTab(tabs[(index + delta + tabs.length) % tabs.length]);
  };

  /** Modellwechsel gilt für alle offenen Tabs (eine Config, viele Workspaces). */
  const applyModelToTabs = (model: LanguageModel, info: { provider: ProviderName; model: string }): void => {
    for (const tab of tabs) {
      tab.session.setModel(model);
      tab.stats.setModel(info);
    }
  };

  const closeTab = (index: number): void => {
    const tab = tabs[index];
    if (!tab) return;
    if (tabs.length <= 1) {
      recorder.line(hint("Letzter Tab bleibt offen – /exit beendet ok."));
      screen.renderNow();
      return;
    }
    persistTab(tab);
    tab.controller?.abort();
    if (tab.liveTimer) clearInterval(tab.liveTimer);
    tabs.splice(index, 1);
    if (tab === activeTab) {
      screen.dispose();
      installTab(tabs[Math.min(index, tabs.length - 1)]);
      activeTab.branch = currentBranch(activeTab.cwd);
      rebuildView();
      return;
    }
    syncTabBar();
    screen.renderNow();
  };

  // Der erste Tab ist der aktuelle Workspace.
  const firstTab = createTab(cwd);
  tabs = [firstTab];
  installTab(firstTab);
  screen = new Screen(term, stats, { title: current.title, branch: firstTab.branch, folder: cwd, sidebar: true });
  syncTabBar();

  // Spinner aus Tools & Commands landen im Log statt im Layout.
  setUiOutput({
    write: (text) => {
      recorder.write(text);
      screen.scheduleRender();
    },
    spinner: () => ({
      stop: (finalText?: string) => {
        if (finalText) recorder.line(finalText);
        screen.scheduleRender();
      },
    }),
  });

  const persistTab = (tab: ChatTab): void => {
    tab.current.stats = {
      turns: tab.stats.turns,
      inputTokens: tab.stats.sessionInputTokens,
      outputTokens: tab.stats.sessionOutputTokens,
      toolCalls: tab.stats.toolCalls,
      contextTokens: tab.stats.contextTokens,
    };
    tab.current.messages = [...tab.session.history] as ModelMessage[];
    tab.current.provider = config.provider;
    tab.current.model = config.model;
    try {
      saveSession(tab.current);
    } catch {
      // Speichern darf den Chat nie blockieren.
    }
  };

  const persist = (): void => persistTab(activeTab);

  // ── Ghost-Text & Hinweise ───────────────────────────────────────────
  const updateGhost = (): void => {
    if (inputValue.length === 0) {
      screen.setGhost(followUp);
      return;
    }
    const slash = slashCompletion(inputValue);
    if (slash) {
      screen.setGhost(slash.ghost || null);
      return;
    }
    // Dateiliste nur anfassen, wenn wirklich ein @-Token getippt wird.
    if (!currentMention(inputValue, cursor)) {
      screen.setGhost(null);
      return;
    }
    const mention = mentionCompletion(inputValue, cursor, repoFiles(cwd));
    if (mention) {
      screen.setGhost(mention.ghost || null);
      return;
    }
    screen.setGhost(null);
  };

  const updateHint = (): void => {
    if (inputValue.startsWith("/") && !inputValue.includes(" ")) {
      const slash = slashCompletion(inputValue);
      screen.setInputHint(slash ? slash.matches.map((command) => `/${command}`).join("   ") : null);
      return;
    }
    const mention = currentMention(inputValue, cursor);
    if (!mention || mention.token.length === 0) {
      screen.setInputHint(null);
      return;
    }
    const matches = matchMention(repoFiles(cwd), mention.token, 3);
    if (matches.length === 0) {
      screen.setInputHint(`@${mention.token} – keine Treffer`);
      return;
    }
    const preview = matches.map((file) => {
      try {
        const tokens = Math.ceil(statSync(resolve(cwd, file)).size / 4);
        return `${file} · ~${formatTokens(tokens)} tok`;
      } catch {
        return file;
      }
    });
    screen.setInputHint(`@ ${preview.join("   ")}${matches.length > 1 ? "   Tab vervollständigt" : ""}`);
  };

  const updateCompletions = (): void => {
    updateGhost();
    updateHint();
  };

  // ── Statistik-Events ────────────────────────────────────────────────
  const noteStatsEvent = (target: SessionStats, event: AgentEvent): void => {
    switch (event.type) {
      case "text":
        target.noteText(event.text);
        break;
      case "tool-start":
        target.noteToolStart(event.name);
        break;
      case "tool-end":
        target.noteToolEnd();
        break;
      case "usage":
        target.noteUsage(event);
        break;
      default:
        break;
    }
  };

  // ── Ein Agent-Turn ──────────────────────────────────────────────────
  const runTurn = async (prompt: string): Promise<void> => {
    // Alles, was zum startenden Tab gehört, festhalten: während der Turn
    // läuft, darf der Nutzer in einen anderen Tab wechseln.
    const turnTab = activeTab;
    const turnSession = session;
    const turnStats = stats;
    const turnRecorder = recorder;
    const turnJournal = journal;
    const controller = new AbortController();
    const isActive = (): boolean => turnTab === activeTab;

    turnTab.busy = true;
    busy = true;
    turnTab.controller = controller;
    turnState.controller = controller;
    screen.setBusy(true);
    screen.setGhost(null);
    syncTabBar();
    turnJournal.begin();
    turnStats.beginTurn();
    screen.setStatus("Denkt nach…");
    const timer = setInterval(() => {
      if (isActive()) screen.scheduleRender();
    }, 250);
    turnTab.liveTimer = timer;
    liveTimer = timer;
    const renderer = createStreamRenderer({ sink: (chunk) => turnRecorder.write(chunk), spinner: false, indent: 2 });
    const facts: TurnFacts = { wroteFiles: 0, ranCommands: 0, toolCalls: 0, hadError: false };
    let aborted = false;

    // Bei 80 % Kontext-Auslastung alte Turns zusammenfassen.
    const compression = turnSession.compressHistory(turnStats.contextMax);
    if (compression) {
      turnRecorder.line(
        hint(
          `  ─ Kontext komprimiert: ${compression.removed} Nachrichten (${compression.turns} Turns) entfernt – ~${formatTokens(compression.before)} → ~${formatTokens(compression.after)} Tokens`,
        ),
      );
    }

    try {
      await turnSession.runTurn(prompt, {
        abortSignal: controller.signal,
        onEvent: (event) => {
          noteStatsEvent(turnStats, event);
          if (event.type === "tool-start") {
            facts.toolCalls++;
            if (event.name === "writeFile") facts.wroteFiles++;
            if (event.name === "runCommand") facts.ranCommands++;
          }
          if (event.type === "error") facts.hadError = true;
          renderer.handle(event);
          if (isActive()) {
            screen.setStatus(turnStats.status);
            screen.scheduleRender();
          }
        },
      });
    } catch (error) {
      if (isAbortError(error)) {
        aborted = true;
        turnRecorder.line(hint("Abgebrochen – sag einfach, was stattdessen kommen soll."));
      } else {
        facts.hadError = true;
        turnRecorder.line(fail(`Ups, da ist was schiefgelaufen: ${describeAgentError(error)}`));
      }
    } finally {
      renderer.finish();
      clearInterval(timer);
      turnTab.liveTimer = null;
      if (liveTimer === timer) liveTimer = null;
      turnStats.endTurn();
      // Dezente Meta-Zeile unter jeder Agenten-Antwort, danach Luft bis zum nächsten Turn.
      if (!aborted) {
        const speed = turnStats.liveTokensPerSecond();
        const meta = [
          `▸ ${config.model}`,
          formatDuration(turnStats.lastTurnDurationMs),
          ...(speed !== null && speed > 0 ? [`${Math.round(speed)} tok/s`] : []),
        ].join(" · ");
        turnRecorder.line(hint(`  ${meta}`));
        turnRecorder.line("");
      }
      turnJournal.commit();
      turnTab.busy = false;
      turnTab.controller = null;
      syncTabBar();
      const nextFollowUp = suggestFollowUp(facts);
      if (isActive()) {
        busy = false;
        turnState.controller = null;
        screen.setStatus(aborted ? "Abgebrochen" : "Bereit");
        screen.setBusy(false);
        setInput("");
        followUp = nextFollowUp;
        updateCompletions();
        screen.renderNow();
      } else {
        turnTab.input = "";
        turnTab.cursor = 0;
        turnTab.selectionAnchor = null;
        turnTab.followUp = nextFollowUp;
      }
      persistTab(turnTab);
    }
  };

  // ── Sessions ────────────────────────────────────────────────────────
  const providerOf = (record: SessionRecord): ProviderName =>
    (PROVIDERS as readonly string[]).includes(record.provider) ? (record.provider as ProviderName) : config.provider;

  const openSession = async (): Promise<void> => {
    const all = listSessions();
    if (all.length === 0) {
      recorder.line(hint("Noch keine gespeicherten Sessions – starte einfach einen Chat."));
      screen.renderNow();
      return;
    }
    const picked = await screen.withSuspended(() =>
      select({
        message: "Session laden",
        options: all.slice(0, 25).map((record) => ({
          value: record.id,
          label: record.title,
          hint: `${new Date(record.updatedAt).toLocaleString("de-DE")} · ${record.model}`,
        })),
      }),
    );
    if (isCancel(picked)) return;
    const record = loadSession(String(picked));
    if (!record) {
      recorder.line(fail("Session konnte nicht geladen werden."));
      screen.renderNow();
      return;
    }
    persist();
    current = record;
    session.restore(record.messages);
    journal.clear();
    followUp = null;
    activeTab.current = current;
    // Geladene Sessions behalten ihren Titel – die erste Nachricht benennt nichts um.
    activeTab.autoTitle = "";

    // Modell der Session wiederherstellen – wenn es geht.
    const provider = providerOf(record);
    const nextConfig: CkConfig = { ...config, provider, model: record.model || config.model };
    try {
      if (provider === "ollama") await prepareOllama(nextConfig);
      const nextModel = resolveModel(nextConfig);
      config = nextConfig;
      activeModel = nextModel;
      applyModelToTabs(nextModel, { provider, model: nextConfig.model });
    } catch {
      stats.setModel({ provider: config.provider, model: config.model });
    }
    stats.restore(record.stats);
    const tab = activeTab;
    recorder = createRecorder(() => (tab === activeTab ? screen : null), current);
    tab.recorder = recorder;
    tab.title = record.title;
    screen.setTitle(record.title);
    replayTranscript(tab);
    recorder.line(hint(`· Session „${record.title}" geladen (${record.messages.length} Nachrichten)`));
    syncTabBar();
    updateCompletions();
    screen.renderNow();
  };

  // ── Slash-Befehle ───────────────────────────────────────────────────
  const connect = async (provider?: ProviderName): Promise<void> => {
    slashBusy = true;
    try {
      const next = await screen.withSuspended(() => connectProvider(config, provider));
      if (!next) return;
      const nextModel = resolveModel(next);
      saveConfig(next);
      config = next;
      activeModel = nextModel;
      applyModelToTabs(nextModel, { provider: next.provider, model: next.model });
      current.provider = next.provider;
      current.model = next.model;
      persist();
      recorder.line(kot(`Verbunden & aktiv: ${describeModel(next)}`));
    } catch (error) {
      recorder.line(fail(`Verbindung fehlgeschlagen: ${describeAgentError(error)}`));
    } finally {
      slashBusy = false;
      screen.renderNow();
      if (hubResumeAfterConnect) {
        hubResumeAfterConnect = false;
        openHub("cloud");
      }
    }
  };

  // ── Model-Hub (/models) ─────────────────────────────────────────────
  const refreshHubModels = async (): Promise<void> => {
    if (!hub) return;
    const target = hub;
    try {
      target.installed = await listOllamaModels(ollamaBaseURL(config));
      target.installedStatus = "ready";
    } catch {
      target.installedStatus = "offline";
    }
    if (hub === target) screen.scheduleRender();
  };

  const closeHub = (): void => {
    hubPullController?.abort();
    hubPullController = null;
    hub = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  /**
   * OpenCode-Config einlesen und `opencode models` (gecacht) abfragen.
   * Tokens bleiben intern – der Hub zeigt nur, ob einer verfügbar ist.
   */
  const refreshHubOpenCode = async (force = false): Promise<void> => {
    if (!hub) return;
    const target = hub;
    target.opencode.status = "loading";
    screen.scheduleRender();
    const sources = readOpenCodeSources();
    target.opencode.tokenAvailable = Boolean(sources.token);
    target.opencode.baseURL = sources.baseURL;
    const models = await listOpenCodeModels({ force });
    if (hub !== target) return;
    target.opencode.models = models ?? [];
    target.opencode.status = models === null ? "offline" : "ready";
    screen.scheduleRender();
  };

  const openHub = (tab: HubTab = "local"): void => {
    hub = createHubState(tab, { provider: config.provider, model: config.model });
    screen.setOverlay((width) => {
      if (hub) hub.viewport = term.size().rows;
      return hub ? renderModelHub(hub, width, config) : [];
    });
    screen.renderNow();
    void refreshHubModels();
    void refreshHubOpenCode();
  };

  /** Live-Test, speichern, sofort im laufenden Chat aktivieren – ohne Neustart. */
  const activateModel = async (
    provider: ProviderName,
    model: string,
    overrides?: Partial<CkConfig>,
  ): Promise<void> => {
    const nextConfig: CkConfig = {
      ...config,
      ...overrides,
      provider,
      model,
      providers: { ...config.providers, ...(overrides?.providers ?? {}) },
    };
    if (hub) {
      hub.status = `Teste ${provider} · ${model} …`;
      screen.scheduleRender();
    }
    try {
      if (provider === "ollama") await prepareOllama(nextConfig, false);
      await testConnection(nextConfig);
      const nextModel = resolveModel(nextConfig);
      saveConfig(nextConfig);
      config = nextConfig;
      activeModel = nextModel;
      applyModelToTabs(nextModel, { provider, model });
      current.provider = provider;
      current.model = model;
      persist();
      if (hub) {
        hub.active = { provider, model };
        hub.status = `Aktiv: ${describeModel(nextConfig)} – kein Neustart nötig.`;
      }
      recorder.line(kot(`Aktiv ohne Neustart: ${describeModel(nextConfig)}`));
    } catch (error) {
      if (hub) hub.status = `Verbindung fehlgeschlagen: ${describeAgentError(error)}`;
    }
    screen.scheduleRender();
  };

  /** 1-Klick-Import: Endpoint & Token aus der OpenCode-Config übernehmen, testen, aktivieren. */
  const activateOpenCodeModel = async (model: string): Promise<void> => {
    const sources = readOpenCodeSources();
    const settings = { ...(config.providers.opencode ?? {}) };
    if (sources.token) settings.apiKey = sources.token;
    settings.baseURL = sources.baseURL;
    if (hub) {
      hub.opencode.tokenAvailable = Boolean(sources.token);
      hub.opencode.baseURL = sources.baseURL;
    }
    await activateModel("opencode", model, { providers: { opencode: settings } });
  };

  const startHubPull = (model: string): void => {
    if (!hub || hub.pull) return;
    const target = hub;
    const controller = new AbortController();
    hubPullController = controller;
    target.pull = { model, status: "Verbinde mit Ollama …", percent: 0 };
    screen.scheduleRender();

    void (async () => {
      // Ollama meldet Fortschritt pro Layer – hier über alle Layer aggregieren.
      const layers = new Map<string, { completed: number; total: number }>();
      try {
        await prepareOllama(config, false);
        await pullOllamaModel(
          ollamaBaseURL(config),
          model,
          (progress) => {
            if (!target.pull) return;
            target.pull.status = progress.status;
            if (progress.status === "success") target.pull.percent = 100;
            if (progress.total !== undefined && progress.completed !== undefined) {
              layers.set(progress.digest ?? progress.status, {
                completed: progress.completed,
                total: progress.total,
              });
              let completed = 0;
              let total = 0;
              for (const layer of layers.values()) {
                completed += layer.completed;
                total += layer.total;
              }
              if (total > 0) {
                target.pull.completed = completed;
                target.pull.total = total;
                target.pull.percent = Math.min(100, Math.round((completed / total) * 100));
              }
            }
            screen.scheduleRender();
          },
          controller.signal,
        );
        if (hub !== target) return;
        target.pull = null;
        target.status = `${model} installiert – aktiviere …`;
        await refreshHubModels();
        await activateModel("ollama", model);
      } catch (error) {
        if (hub !== target) return;
        target.pull = null;
        target.status = isAbortError(error)
          ? "Download abgebrochen."
          : `Download fehlgeschlagen: ${describeAgentError(error)}`;
        screen.scheduleRender();
      } finally {
        if (hubPullController === controller) hubPullController = null;
      }
    })();
  };

  const handleHubKey = async (key: Key): Promise<void> => {
    if (!hub) return;
    const state = hub;

    // Während eines Downloads: Ctrl+C / Esc bricht ab, alles andere wartet.
    if (state.pull) {
      if (key.name === "ctrl-c" || key.name === "escape") hubPullController?.abort();
      return;
    }

    const entries = hubEntries(state, config);
    const count = entries.length;
    switch (key.name) {
      case "escape":
      case "ctrl-c":
        closeHub();
        return;
      case "tab":
      case "left":
      case "right":
        state.tab = state.tab === "local" ? "cloud" : "local";
        state.index = 0;
        break;
      case "up":
        if (count > 0) state.index = (state.index - 1 + count) % count;
        break;
      case "down":
        if (count > 0) state.index = (state.index + 1) % count;
        break;
      case "enter": {
        const entry = entries[Math.min(state.index, Math.max(0, count - 1))];
        if (!entry) break;
        if (entry.kind === "download") {
          const installed = state.installed.some(
            (model) => model.name === entry.model || model.name === `${entry.model}:latest`,
          );
          if (installed) await activateModel("ollama", entry.model);
          else startHubPull(entry.model);
          return;
        }
        if (entry.kind === "opencode") {
          // 1-Klick: Endpoint & Token kommen aus der OpenCode-Config – keine Key-Abfrage.
          await activateOpenCodeModel(entry.model);
          return;
        }
        if (entry.kind === "cloud" && !entry.keyed) {
          // Key fehlt: in den /connect-Flow springen und danach zurück in den Hub.
          closeHub();
          hubResumeAfterConnect = true;
          await connect(entry.provider);
          return;
        }
        await activateModel(entry.provider, entry.model);
        return;
      }
      case "char":
        if ((key.text ?? "").toLowerCase() === "r") {
          state.installedStatus = "loading";
          void refreshHubModels();
          void refreshHubOpenCode(true);
        }
        break;
      default:
        return;
    }
    screen.scheduleRender();
  };

  const undoLast = async (): Promise<void> => {
    slashBusy = true;
    try {
      const writes = journal.undo();
      if (writes && writes.length > 0) {
        const revert = await askConfirm(activeTab, `Auch ${writes.length} Dateiänderung(en) aus dem letzten Austausch zurücksetzen?`);
        if (revert !== "no") {
          const result = revertFileWrites(writes);
          if (result.failed.length > 0) {
            recorder.line(hint(`${result.failed.length} Datei(en) nicht zurückgesetzt: ${result.failed.join(", ")}`));
          }
          recorder.line(kot(`${result.reverted} Datei(en) zurückgesetzt.`));
        }
      }
      recorder.line(kot(session.undo() ? "Letzten Austausch zurückgenommen." : "Nichts zum Zurücknehmen da."));
      persist();
    } finally {
      slashBusy = false;
      screen.renderNow();
    }
  };

  const printHelp = (): void => {
    recorder.line(bold("Befehle"));
    recorder.lines([
      "  /new      – neuen Tab öffnen (Projektordner wählen)",
      "  /sessions – gespeicherte Chats laden",
      "  /rename <titel> – Tab/Session umbenennen",
      "  /models   – Model-Hub: OpenCode 1-Klick, lokale Modelle, Cloud",
      "  /connect  – Provider verbinden (OpenCode Free, OpenAI, Anthropic, Gemini, OpenRouter, Custom)",
      "  /commands – Command-Palette (auch Ctrl+P)",
      "  /stats    – detaillierte Session-Statistik",
      "  /sidebar  – Sidebar ein-/ausblenden",
      "  /check    – Änderungen prüfen lassen (Diff-Review)",
      "  /commit   – Conventional Commit vorschlagen & bestätigen",
      "  /model    – Alias für /models",
      "  /clear    – aktuellen Chat-Verlauf zurücksetzen",
      "  /undo     – letzten Austausch inkl. Dateiänderungen zurücknehmen",
      "  /help     – diese Hilfe",
      "  /exit     – beenden",
      "",
      hint(
        "Tabs: Ctrl+T neu · Ctrl+W schließen · Ctrl+Tab/Alt+1…9 wechseln · Klick auf Tab, [×] oder [+]. " +
          "@datei hängt Dateien als Smart Context an. Tab übernimmt Ghost-Text · Ctrl+J neue Zeile · Ctrl+P Palette.",
      ),
    ]);
    screen.renderNow();
  };

  const runAction = async (action: string): Promise<void> => {
    switch (action) {
      case "new":
        openNewTabPrompt();
        return;
      case "sessions":
        await openSession();
        return;
      case "exit":
        exiting = true;
        term.leave();
        return;
      default:
        await handleSlash(`/${action}`);
    }
  };

  // ── Command-Palette: schwebendes In-App-Overlay statt Screen-Clear ──
  let palette: { query: string; selected: number } | null = null;

  const paletteItems = (): PaletteAction[] => (palette ? filterPaletteActions(palette.query) : []);

  const closePalette = (): void => {
    palette = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  const openPalette = (): void => {
    palette = { query: "", selected: 0 };
    screen.setOverlay((width) =>
      renderPaletteBox({ query: palette?.query ?? "", selected: palette?.selected ?? 0, width }),
    );
    screen.renderNow();
  };

  const handlePaletteKey = async (key: Key): Promise<void> => {
    if (!palette) return;
    const items = paletteItems();
    switch (key.name) {
      case "escape":
      case "ctrl-p":
      case "ctrl-c":
        closePalette();
        return;
      case "up":
        palette.selected = items.length === 0 ? 0 : (palette.selected - 1 + items.length) % items.length;
        break;
      case "down":
        palette.selected = items.length === 0 ? 0 : (palette.selected + 1) % items.length;
        break;
      case "enter": {
        const pick = items[palette.selected];
        closePalette();
        if (pick) await runAction(pick.value);
        return;
      }
      case "char":
        palette.query += key.text ?? "";
        palette.selected = 0;
        break;
      case "backspace":
        palette.query = palette.query.slice(0, -1);
        palette.selected = 0;
        break;
      case "ctrl-u":
        palette.query = "";
        palette.selected = 0;
        break;
      default:
        return;
    }
    screen.renderNow();
  };

  // ── Neuer Tab: Projektordner wählen (In-App-Prompt) ────────────────
  const renderNewTabPrompt = (width: number): string[] => {
    const boxWidth = Math.min(64, Math.max(44, width - 20));
    const inner = boxWidth - 2;
    const raw = newTabPrompt ?? "";
    const folder = resolveFolder(raw);
    const exists = isDirectory(folder);
    const rows: string[] = [
      ` ${brand.amber("›")} ${raw ? brand.white(raw) : chalk.gray("Projektordner – Enter = aktueller Ordner")}${brand.amber("▏")}`,
      chalk.hex("#3B342B")(` ${"─".repeat(Math.max(0, inner - 2))}`),
      padAnsi(` ${chalk.gray("Pfad")}  ${brand.white(folder)}`, inner),
      padAnsi(
        ` ${exists ? chalk.green("✓ Ordner existiert") : chalk.red("✗ Ordner nicht gefunden")}`,
        inner,
      ),
      padAnsi(chalk.gray(` Enter erstellt den Tab · Esc abbricht · ~ = Home`), inner),
    ];
    return renderBox(" NEUER TAB ", rows, boxWidth);
  };

  const openNewTabPrompt = (): void => {
    newTabPrompt = cwd;
    screen.setOverlay((width) => renderNewTabPrompt(width));
    screen.renderNow();
  };

  const closeNewTabPrompt = (): void => {
    newTabPrompt = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  const handleNewTabPromptKey = (key: Key): void => {
    if (newTabPrompt === null) return;
    switch (key.name) {
      case "escape":
      case "ctrl-c":
        closeNewTabPrompt();
        return;
      case "enter": {
        const folder = resolveFolder(newTabPrompt);
        if (!isDirectory(folder)) {
          screen.renderNow();
          return;
        }
        closeNewTabPrompt();
        const tab = createTab(folder);
        tabs.push(tab);
        switchTab(tab);
        return;
      }
      case "char":
        newTabPrompt += key.text ?? "";
        break;
      case "paste":
        newTabPrompt += (key.text ?? "").replace(/\r\n|\r|\n/g, "");
        break;
      case "backspace":
        newTabPrompt = newTabPrompt.slice(0, -1);
        break;
      case "ctrl-u":
        newTabPrompt = "";
        break;
      default:
        return;
    }
    screen.renderNow();
  };

  const handleSlash = async (value: string): Promise<void> => {
    const name = value.slice(1).trim().split(/\s+/)[0]?.toLowerCase() ?? "";
    const rest = value.slice(1).trim().slice(name.length).trim();
    switch (name) {
      case "exit":
      case "quit":
      case "q":
        exiting = true;
        term.leave();
        return;
      case "help":
        printHelp();
        return;
      case "new":
        openNewTabPrompt();
        return;
      case "sessions":
        await openSession();
        return;
      case "rename": {
        if (!rest) {
          recorder.line(hint("Nutzung: /rename <titel>"));
          break;
        }
        current.title = rest;
        screen.setTitle(rest);
        activeTab.title = rest;
        activeTab.autoTitle = "";
        syncTabBar();
        persist();
        recorder.line(kot(`Session umbenannt: ${rest}`));
        break;
      }
      case "connect":
        await connect();
        return;
      case "commands":
        openPalette();
        return;
      case "clear":
        session.clear();
        journal.clear();
        stats.reset();
        followUp = null;
        current.messages = [];
        current.transcript = [];
        screen.clearLog();
        recorder.line(kot("Chat-Verlauf zurückgesetzt – frischer Start."));
        persist();
        break;
      case "model":
      case "models":
        openHub("local");
        return;
      case "undo":
        await undoLast();
        return;
      case "check":
        slashBusy = true;
        try {
          await screen.withSuspended(async () => {
            const code = await runCheck({ model: activeModel });
            if (code !== 0) recorder.line(hint(`check ist mit Code ${code} rausgegangen.`));
          });
        } finally {
          slashBusy = false;
        }
        return;
      case "commit":
        slashBusy = true;
        try {
          await screen.withSuspended(async () => {
            const code = await runCommit({ model: activeModel });
            if (code !== 0) recorder.line(hint(`commit ist mit Code ${code} rausgegangen.`));
          });
        } finally {
          slashBusy = false;
        }
        return;
      case "stats":
        recorder.lines(renderStatsReport(stats));
        break;
      case "sidebar": {
        const wanted = screen.toggleSidebar();
        if (wanted && !screen.sidebarEnabled()) {
          recorder.line(
            hint(`· Sidebar braucht mindestens ${SIDEBAR_MIN_COLUMNS} Spalten – das Terminal ist ${term.size().columns} breit.`),
          );
        }
        break;
      }
      default:
        recorder.line(hint(`Unbekannter Befehl: /${name} – /help zeigt, was geht.`));
    }
    updateCompletions();
    screen.renderNow();
  };

  // ── Eingabe senden ──────────────────────────────────────────────────
  const writeUserCard = (text: string): void => {
    // Die Karte selbst zieht der Screen auf die volle Panelbreite.
    recorder.card(text);
  };

  // Bewusst nicht awaiten: Der Key-Loop muss weiterlaufen, damit Ctrl+C den Turn
  // abbrechen und /undo seine Bestätigung bekommen kann.
  const submit = (): void => {
    const line = inputValue.trim();
    setInput("");
    followUp = null;
    updateCompletions();
    historyIndex = -1;
    historyDraft = "";
    if (!line) {
      screen.renderNow();
      return;
    }
    history.push(line);
    screen.resetScroll();
    // Luft zwischen den Turns: eine Leerzeile vor der nächsten User-Karte.
    if (current.transcript.length > 0 && current.transcript.at(-1) !== "") recorder.line("");
    // User-Nachrichten bekommen eine dezente linke Akzentlinie.
    writeUserCard(line);
    recorder.line("");
    screen.renderNow();

    if (line.startsWith("/")) {
      void handleSlash(line);
      return;
    }

    if (current.title === activeTab.autoTitle) {
      current.title = titleFromMessage(line);
      screen.setTitle(current.title);
      activeTab.title = current.title;
      syncTabBar();
    }

    // Smart Context aus @mentions + automatischer Projekt-Kontext.
    const { prompt, attachments } = expandMentions(line, cwd);
    const auto = collectAutoContext(line, cwd);
    if (attachments.length > 0) {
      recorder.line(
        hint(`  ▸ Smart Context: ${attachments.map((a) => `${a.path} (~${formatTokens(a.tokens)} tok)`).join(", ")}`),
      );
    }
    if (auto.parts.length > 0) {
      recorder.line(hint(`  • Auto-Kontext: ${auto.parts.join(", ")} (~${formatTokens(auto.tokens)} tok)`));
    }
    const fullPrompt = [prompt, auto.text].filter(Boolean).join("\n\n");
    void runTurn(fullPrompt);
  };

  // ── Tasten ─────────────────────────────────────────────────────────
  /** Ersetzt eine aktive Auswahl (Ctrl+A) oder fügt am Cursor ein. */
  const insertText = (text: string): void => {
    const range = selectionRange();
    if (range) {
      setInput(inputValue.slice(0, range.start) + text + inputValue.slice(range.end), range.start + text.length, null);
    } else {
      setInput(inputValue.slice(0, cursor) + text + inputValue.slice(cursor), cursor + text.length, null);
    }
  };

  /** Löscht die Auswahl, falls eine aktiv ist – true, wenn etwas gelöscht wurde. */
  const deleteSelection = (): boolean => {
    const range = selectionRange();
    if (!range) return false;
    setInput(inputValue.slice(0, range.start) + inputValue.slice(range.end), range.start, null);
    return true;
  };

  const handleEditKey = async (key: Key): Promise<void> => {
    switch (key.name) {
      case "char":
        insertText(key.text ?? "");
        historyIndex = -1;
        break;
      case "paste": {
        // Mehrzeiliges Einfügen bleibt mehrzeilig – nur CRLF normalisieren.
        insertText((key.text ?? "").replace(/\r\n|\r/g, "\n"));
        break;
      }
      case "enter":
        submit();
        return;
      case "newline":
        insertText("\n");
        break;
      case "backspace": {
        if (deleteSelection()) break;
        if (cursor === 0) break;
        const start = graphemesBefore(inputValue, cursor);
        setInput(inputValue.slice(0, start) + inputValue.slice(cursor), start);
        break;
      }
      case "delete": {
        if (deleteSelection()) break;
        if (cursor >= inputValue.length) break;
        const length = graphemeAt(inputValue, cursor);
        setInput(inputValue.slice(0, cursor) + inputValue.slice(cursor + length), cursor);
        break;
      }
      case "ctrl-backspace": {
        if (deleteSelection()) break;
        const start = previousWordBoundary(inputValue, cursor);
        setInput(inputValue.slice(0, start) + inputValue.slice(cursor), start);
        break;
      }
      case "ctrl-delete": {
        if (deleteSelection()) break;
        const end = nextWordBoundary(inputValue, cursor);
        setInput(inputValue.slice(0, cursor) + inputValue.slice(end), cursor);
        break;
      }
      case "left": {
        const range = selectionRange();
        if (range) setInput(inputValue, range.start, null);
        else if (cursor > 0) setInput(inputValue, graphemesBefore(inputValue, cursor));
        break;
      }
      case "right": {
        const range = selectionRange();
        if (range) setInput(inputValue, range.end, null);
        else if (cursor < inputValue.length) setInput(inputValue, cursor + graphemeAt(inputValue, cursor));
        break;
      }
      case "ctrl-left":
        setInput(inputValue, previousWordBoundary(inputValue, cursor));
        break;
      case "ctrl-right":
        setInput(inputValue, nextWordBoundary(inputValue, cursor));
        break;
      case "home":
        setInput(inputValue, lineStart(inputValue, cursor));
        break;
      case "end":
      case "ctrl-e":
        setInput(inputValue, lineEnd(inputValue, cursor));
        break;
      case "ctrl-a":
        // Alles auswählen – Tippen oder Löschen ersetzt die Auswahl.
        setInput(inputValue, inputValue.length, 0);
        break;
      case "up": {
        // In mehrzeiligen Eingaben erst zwischen den Zeilen wandern,
        // erst am oberen Rand geht es in die Prompt-Historie.
        const target = verticalTarget(inputValue, cursor, -1);
        if (target !== null) {
          setInput(inputValue, target);
          break;
        }
        if (history.length === 0) break;
        if (historyIndex === -1) {
          historyDraft = inputValue;
          historyIndex = history.length - 1;
        } else if (historyIndex > 0) {
          historyIndex--;
        }
        setInput(history[historyIndex] ?? "");
        break;
      }
      case "down": {
        const target = verticalTarget(inputValue, cursor, 1);
        if (target !== null) {
          setInput(inputValue, target);
          break;
        }
        if (historyIndex === -1) break;
        if (historyIndex < history.length - 1) {
          historyIndex++;
          setInput(history[historyIndex] ?? "");
        } else {
          historyIndex = -1;
          setInput(historyDraft);
        }
        break;
      }
      case "ctrl-u": {
        // Aktuelle Zeile leeren (Anfang bis Ende der Zeile).
        const start = lineStart(inputValue, cursor);
        setInput(inputValue.slice(0, start) + inputValue.slice(lineEnd(inputValue, cursor)), start);
        break;
      }
      case "ctrl-k":
        setInput(inputValue.slice(0, cursor), cursor);
        break;
      case "tab": {
        // Priorität: /-Command → @-Datei → Follow-up-Vorschlag.
        const slash = slashCompletion(inputValue);
        if (slash) {
          setInput(slash.completed, slash.completed.length);
          break;
        }
        const mention = mentionCompletion(inputValue, cursor, repoFiles(cwd));
        if (mention) {
          setInput(mention.completed, mention.start + 1 + mention.matches[0].length);
          break;
        }
        if (!inputValue && followUp) {
          setInput(followUp, followUp.length);
          followUp = null;
        }
        break;
      }
      case "ctrl-l":
        screen.invalidate();
        break;
      case "ctrl-p":
        openPalette();
        break;
      case "page-up":
        screen.scrollBy(1);
        return;
      case "page-down":
        screen.scrollBy(-1);
        return;
      case "escape":
        if (selectionRange()) setInput(inputValue, cursor);
        else screen.resetScroll();
        break;
      case "ctrl-c":
        if (inputValue) setInput("");
        else exiting = true;
        break;
      case "ctrl-d":
        if (!inputValue) exiting = true;
        break;
      default:
        break;
    }
    updateCompletions();
    // Tippen wird auf max. 60 FPS gebündelt – nicht jeder Anschlag erzwingt einen Frame.
    screen.scheduleRender();
  };

  // ── Start ──────────────────────────────────────────────────────────
  term.enter();
  // Bei jeder Größenänderung sofort neu layouten und komplett neu zeichnen.
  const offResize = term.onResizeEvent(() => {
    screen.invalidate();
    screen.renderNow();
  });
  updateCompletions();
  screen.renderNow();

  // Dienste-Status im Hintergrund prüfen (Ollama, Git, Ripgrep, MCP).
  void detectServices(config, cwd)
    .then((detected) => {
      services = detected;
      if (!exiting) screen.setServices(detected);
    })
    .catch(() => {
      // Statusprüfung ist optional – niemals den Chat stören.
    });

  // ── Tab-Steuerung: Shortcuts & Maus ────────────────────────────────
  const handleTabShortcut = async (key: Key): Promise<boolean> => {
    if (key.name === "ctrl-t") {
      openNewTabPrompt();
      return true;
    }
    if (key.name === "ctrl-w") {
      closeTab(tabs.indexOf(activeTab));
      return true;
    }
    if (key.name === "ctrl-tab" || key.name === "ctrl-page-down") {
      cycleTab(1);
      return true;
    }
    if (key.name === "ctrl-page-up") {
      cycleTab(-1);
      return true;
    }
    if (key.name === "alt" && key.text && /^[1-9]$/.test(key.text)) {
      const target = tabs[Number(key.text) - 1];
      if (target) switchTab(target);
      return true;
    }
    return false;
  };

  const handleMouse = (key: Key): void => {
    const mouse = key.mouse;
    if (!mouse || mouse.release) return;
    // Rad scrollt den Chat, egal wo die Maus steht (im Startscreen gibt es nichts zu scrollen).
    if (mouse.button === 64) {
      if (!screen.isEmptyState) screen.scrollBy(1);
      return;
    }
    if (mouse.button === 65) {
      if (!screen.isEmptyState) screen.scrollBy(-1);
      return;
    }
    if (mouse.button !== 0) return;

    // Startscreen: Klick auf die Schnellstart-Hints (Befehle, Modelle, Provider, @).
    if (screen.isEmptyState) {
      const action = screen.emptyActionAt(mouse.x - 1, mouse.y - 1);
      if (!action) return;
      if (action === "palette") openPalette();
      else if (action === "models") openHub("cloud");
      else if (action === "connect") void connect();
      else if (action === "mention") {
        setInput(`${inputValue}@`, cursor + 1);
        screen.renderNow();
      }
      return;
    }

    // Tab-Leiste: nur die Beschriftungszeile (Zeile 2 der dreizeiligen Bar) trifft Tabs.
    if (mouse.y !== 2) return;
    const hit = screen.tabAt(mouse.x - 1);
    if (!hit) return;
    if (hit.kind === "tab") switchTab(tabs[hit.index]);
    else if (hit.kind === "close") closeTab(hit.index);
    else openNewTabPrompt();
  };

  const resetTabTitle = (): void => {
    process.stdout.write("\x1b]0;oK\x07");
  };
  const onExit = (): void => {
    resetTabTitle();
    term.leave();
  };
  process.once("exit", onExit);

  try {
    while (!exiting) {
      const key = await term.nextKey();
      if (!key) break;

      if (confirmResolver) {
        if (key.name === "char" && (key.text === "j" || key.text === "y")) resolveConfirm("yes");
        else if (key.name === "char" && key.text === "n") resolveConfirm("no");
        else if (key.name === "char" && key.text === "a" && screen.confirm?.allowAlways) resolveConfirm("always");
        else if (key.name === "enter") resolveConfirm("yes");
        else if (key.name === "escape" || key.name === "ctrl-c") resolveConfirm("no");
        continue;
      }

      // Overlays fangen alle Tasten.
      if (newTabPrompt !== null) {
        handleNewTabPromptKey(key);
        continue;
      }
      if (hub) {
        await handleHubKey(key);
        continue;
      }
      if (palette) {
        await handlePaletteKey(key);
        continue;
      }

      // Maus: Klick auf Tab, [×] oder [+].
      if (key.name === "mouse") {
        handleMouse(key);
        continue;
      }

      // Globale Tab-Shortcuts funktionieren auch, während ein Turn läuft.
      if (await handleTabShortcut(key)) continue;

      if (busy) {
        if (key.name === "ctrl-c" && turnState.controller) {
          screen.setStatus("Bricht ab…");
          screen.renderNow();
          turnState.controller.abort();
        }
        continue;
      }

      if (slashBusy) continue;
      await handleEditKey(key);
    }
  } finally {
    offResize();
    for (const tab of tabs) persistTab(tab);
    process.removeListener("exit", onExit);
    screen.setConfirm(null);
    screen.dispose();
    term.dispose();
    resetTabTitle();
    setUiOutput(null);
    process.stdout.write(`${kot("Bis bald!")}\n`);
  }
}
