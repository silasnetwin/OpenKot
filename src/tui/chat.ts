import { select } from "@clack/prompts";
import {
  experimental_createSteering,
  generateText,
  type Experimental_Steering,
  type LanguageModel,
  type ModelMessage,
  type UserContent,
} from "ai";
import chalk from "chalk";
import { spawn, spawnSync } from "../lib/proc.js";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import {
  apiKeyFor,
  configDir,
  ConfigError,
  DEFAULT_MODELS,
  DEFAULT_OLLAMA_URL,
  describeModel,
  isFreeOpenCodeModel,
  loadConfig,
  ollamaBaseURL,
  opencodeApiKeyFor,
  resolveModel,
  saveConfig,
  setOpenCodeSessionId,
  bestOpenCodeFreeModel,
  thinkEnabled,
  toneMode,
  permissionMode,
  autoCompressEnabled,
  compressThreshold,
  ensureProjectStore,
  effortLevel,
  effortProviderOptions,
  effortThink,
  parseEffortLevel,
  EFFORT_INFO,
  reasoningCapableModel,
  memoryScopeMode,
  memoryScopeText,
  dualModeEnabled,
  modeModelInfo,
  resolveModelForMode,
  PROVIDERS,
  type CkConfig,
  type EffortLevel,
  type PermissionMode,
  type ProviderName,
  type ToneMode,
} from "../agent/config.js";
import { applyTheme, isThemeName, activeThemeName, type ThemeName } from "../ui/themes.js";
import {
  createSettingsState,
  handleSettingsKey,
  renderSettingsBox,
  settingsMouseClick,
  type SettingsAction,
  type SettingsModelOption,
  type SettingsSectionId,
  type SettingsState,
  type SettingsValues,
} from "./settingsView.js";
import {
  createPermissionMenu,
  PERMISSION_OPTIONS,
  permissionMenuHitTest,
  permissionMenuLineCount,
  permissionMenuWidth,
  renderPermissionMenu,
  type PermissionMenuState,
} from "./permissionView.js";
import {
  createEffortMenu,
  EFFORT_OPTIONS,
  effortMenuHitTest,
  effortMenuLineCount,
  effortMenuWidth,
  renderEffortMenu,
  type EffortMenuState,
} from "./effortView.js";
import { fetchCloudModels, GOOGLE_FREE_MODELS, providerPreset } from "../agent/providerPresets.js";
import {
  addMemory,
  buildSpecialContext,
  createProjectAgentsFile,
  createProjectProfile,
  effectiveMemoryScope,
  ensureGlobalMemory,
  ensureGlobalSoul,
  globalMemoryPath,
  loadProjectRules,
  loadSouls,
  memoryEntries,
  projectMemoryPath,
  removeMemory,
  type SpecialContextKind,
} from "../agent/context.js";
import {
  contextEntryCount,
  contextTemplate,
  displayContextPath,
  ensureContextFile,
  mergeContextUpdate,
  readContextFile,
  relativeTime,
  resetContextFile,
  resolveContextLocation,
  writeContextFile,
} from "../agent/contextFile.js";
import { handoffFacts, syncContextFromChat } from "../agent/contextSync.js";
import {
  formatSubAgentResult,
  isSubAgentRole,
  runSubAgent,
  taskTitle,
  type SubAgentEvent,
  type SubAgentRole,
  type SubAgentRun,
} from "../agent/subAgent.js";
import { createSubAgentGate } from "../agent/subAgent.js";
import { AgentSession, stripBinaryContent, runAgentTurn, type AgentMode } from "../agent/engine.js";
import { detectVerifyCommands, hasVerifyCommands, runVerifyCommands } from "../agent/autoVerify.js";
import { CheckpointManager, type RevertSummary } from "../agent/checkpointManager.js";
import {
  createMessagePicker,
  moveMessagePicker,
  renderMessagePicker,
  type MessagePickerState,
  type PickerRow,
} from "./messagePicker.js";
import {
  completeTasksForFiles,
  finishPlan,
  mergeDetectedPlan,
  planFromTool,
  type PlanState,
  type PlanTaskStatus,
} from "../agent/plan.js";
import { describeAgentError, isAbortError } from "../agent/errors.js";
import type { AgentEvent } from "../agent/events.js";
import { detectHarnesses, runHarness, type DetectedHarness, type HarnessId } from "../agent/harness.js";
import { listOllamaModels, pullOllamaModel, PullRateMeter } from "../agent/ollama.js";
import { ollamaCommand, showOllamaModel, switchOllamaModel } from "../agent/ollamaManager.js";
import { rememberModelDetails, rememberVramBytes, supportsThinkingModel } from "../agent/localModelOptimizer.js";
import {
  collectAutoContext,
  currentMention,
  expandAttachments,
  expandMentions,
  type ContextAttachment,
} from "../agent/smartContext.js";
import { ProjectIndex } from "../context/projectIndex.js";
import { mentionPopupItems } from "./mentionPopup.js";
import { baseSystemPrompt } from "../agent/system.js";
import { createAgentTools, type ConfirmChoice, type ToolRuntime } from "../agent/tools.js";
import { createEditFileGuard } from "../agent/editGuard.js";
import { runCheck } from "../commands/check.js";
import { extractCommitMessage } from "../commands/commit.js";
import { executeShip, generateShipPlan } from "../commands/ship.js";
import { hasEnoughDiskSpace, runAutoSetup } from "../lib/autoSetup.js";
import { copyToClipboard } from "../lib/clipboard.js";
import { formatGB, recommendModel, scanHardware } from "../lib/hardwareScan.js";
import { findUvxBinary, globalMcpConfigPath } from "../mcp/config.js";
import { analyzeMediaAttachment, type MediaPart } from "../media/analyze.js";
import { playAudioFile, readClipboardCached } from "../media/clipboard.js";
import {
  extractMediaPaths,
  mediaKindForPath,
  mediaSize,
  mimeTypeForPath,
  resolveMediaPath,
} from "../media/detect.js";
import { extractVideoFrames, hasFfmpeg, probeMedia } from "../media/ffmpeg.js";
import {
  generateAudioMedia,
  generateImageMedia,
  generateVideoMedia,
  mediaOutputDir,
  pickImageProvider,
  pickTtsProvider,
  pickVideoProvider,
  type GeneratedMedia,
} from "../media/generate.js";
import { imagePreview } from "../media/preview.js";
import { mediaLabel, type MediaAttachment, type MediaKind } from "../media/types.js";
import { MCPManager } from "../mcp/manager.js";
import { findPreset } from "../mcp/presets.js";
import {
  changedFiles,
  changedFilesAsync,
  createOrSwitchBranch,
  currentBranch,
  defaultBranchAsync,
  diffForFile,
  discardFile,
  fileStageStatuses,
  gitOutput,
  invalidateGitCache,
  isInsideGitRepo,
  pushCurrentBranch,
  runGit,
  stageFile,
  unstageFile,
  workingDiff,
  type FileChange,
} from "../lib/git.js";
import { bold, brand, fail, hint, kot, setUiOutput } from "../lib/ui.js";
import {
  checkForUpdate,
  detectInstallKind,
  runUpdate,
  updateCheckEnabled,
  updateStepsFor,
} from "../lib/updater.js";
import {
  createSession,
  deleteSession,
  listSessions,
  saveSession,
  sessionsDir,
  titleFromMessage,
  type SessionRecord,
} from "../session/store.js";
import { padAnsi, truncateAnsi } from "./ansi.js";
import { renderBox } from "./box.js";
import { installConsoleGuard } from "./consoleGuard.js";
import { mentionCompletion, slashCompletion, suggestFollowUp, SLASH_COMMANDS, type TurnFacts } from "./completion.js";
import { moveSlashIndex, renderSlashMenu, slashMenuItems, type SlashMenuItem } from "./slashMenu.js";
import {
  applyAskHit,
  createAskState,
  formatAskResult,
  handleAskKey,
  type AskState,
} from "./askView.js";
import { renderContextMenu, type ContextItem } from "./contextPicker.js";
import { renderContextBox, type ContextViewState } from "./contextView.js";
import { createMcpViewState, handleMcpKey, renderMcpHub, type McpViewState } from "./mcpView.js";
import { createDiffView, diffVisibleRows, renderDiffView, scrollDiffView, setDiffContent, type DiffFileEntry, type DiffViewState } from "./diffView.js";
import {
  extendSelection,
  lineEnd,
  lineStart,
  nextWordBoundary,
  previousWordBoundary,
  verticalTarget,
  visualVerticalTarget,
} from "./editor.js";
import { InputUndoStack } from "./inputUndo.js";
import { testConnection } from "./connect.js";
import {
  connectFieldValue,
  createConnectState,
  handleConnectKey,
  renderConnectModal,
  type ConnectState,
} from "./connectModal.js";
import { revertFileWrites, WriteJournal } from "./journal.js";
import { createMediaViewState, handleMediaKey, renderMediaBox, type MediaSettingKey, type MediaViewState } from "./mediaView.js";
import { createHubState, formatBytes, hubEntries, renderModelHub, type HubState, type HubTab } from "./modelHub.js";
import { fetchOpenCodeModels, listOpenCodeModels, readOpenCodeSources } from "./opencodeImport.js";
import { filterPaletteActions, renderPaletteBox, type PaletteAction } from "./palette.js";
import { moveQueueIndex, removeQueueIndex } from "./queueBar.js";
import { renderQueueBox, type QueueViewState } from "./queueView.js";
import { createStreamRenderer, highlightCode, warmRenderer } from "./render.js";
import { Screen, type ScreenPill } from "./screen.js";
import { checkOllama, detectServices, type ServiceStatus } from "./services.js";
import { needsFirstRunSetup, prepareOllama } from "./setup.js";
import { createProjectOkFile } from "../agent/projectProfile.js";
import {
  createOnboardingState,
  handleOnboardingKey,
  onboardingHitTest,
  renderOnboarding,
  selectedTone,
  type OnboardingAction,
  type OnboardingState,
  type OnboardingStatus,
} from "./onboarding.js";
import {
  applyHardwareScan,
  createSetupWizardState,
  renderSetupWizard,
  setupWizardKey,
  type SetupWizardState,
} from "./setupWizard.js";
import { renderStatsReport, shortenHome, SIDEBAR_MIN_COLUMNS } from "./sidebar.js";
import { isTabBarRow } from "./tabs.js";
import { isInstantSlashCommand, isSlashCommand } from "./slash.js";
import { renderHarnessBox, type HarnessViewState } from "./harnessView.js";
import { renderMemoryBox, type MemoryViewState } from "./memoryView.js";
import { createShipView, renderShipBox, type ShipViewState } from "./shipView.js";
import { renderSoulBox, type SoulViewState } from "./soulView.js";
import { contextLimit, formatDuration, formatTokens, SessionStats } from "./stats.js";
import { Terminal, readTerminalSize, wheelDirection, type Key } from "./term.js";

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Zuletzt gerenderter Codeblock – Ziel für den /copy-Shortcut. */
let lastCodePayload: string | null = null;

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
  card(text: string, ref?: number): void;
  /** Meta-Zeile mit klickbaren Pills (Kopieren/Neu). */
  actions(text: string, pills: ScreenPill[]): void;
  /** Codeblock als Box im Screen, als Fence im Transkript (replaybar). */
  codeBlock(language: string, code: string, highlighted: string[]): void;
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
  /**
   * Schließt die offene Textzeile im Transkript. Karten und Tool-Zeilen dürfen
   * nie mitten in einem Satz stehen – sonst klebt späterer Text daran.
   */
  const flushPartial = (): void => {
    if (!partial) return;
    record.transcript.push(partial);
    partial = "";
  };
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
      flushPartial();
      target()?.writeLine(text);
      record.transcript.push(text);
    },
    lines(texts) {
      for (const text of texts) this.line(text);
    },
    card(text, ref) {
      flushPartial();
      target()?.writeCard(text, ref);
      for (const line of text.split("\n")) record.transcript.push(`┃ ${line}`);
    },
    actions(text, pills) {
      flushPartial();
      target()?.writeActions(text, pills);
      record.transcript.push(text);
    },
    codeBlock(language, code, highlighted) {
      flushPartial();
      target()?.writeCodeBlock(language, code, highlighted);
      lastCodePayload = code;
      record.transcript.push(`\`\`\`${language}`, ...code.split("\n"), "```");
    },
  };
}

/** Ein abgeschickter Turn: Ankerpunkte, um ihn editieren/löschen/neu generieren zu können. */
interface TurnRecord {
  id: number;
  /** Roher Eingabetext (vor Smart-Context-Erweiterung). */
  text: string;
  /** Log-Index im Screen vor Leerzeile/User-Karte. */
  logIndex: number;
  /** transcript.length vor dem Turn. */
  transcriptIndex: number;
  /** session.history.length vor dem Turn. */
  historyIndex: number;
  /** Gestreamte Antwort (für [Kopieren]). */
  answer: string;
  /** Persistierter Datei-Checkpoint dieses Turns (für /rewind). */
  checkpointId: string | null;
}

/** Angehängter Kontext oder Medien-Anhang mit stabiler ID für die entfernbare Pill. */
interface TabAttachment extends ContextAttachment {
  id: number;
  /** Gesetzt bei Bild/Audio/Video – dann gehen die Daten als Message-Parts raus. */
  media?: { kind: MediaKind; mimeType: string; size: number; source: MediaAttachment["source"] };
}

/** Eine eingereihte Nachricht – lebt pro Tab, bis sie abgearbeitet ist. */
interface QueuedPrompt {
  id: number;
  text: string;
  createdAt: number;
}

/** Ein Workspace-Tab: eigener Verlauf, cwd, Branch, Stats, Eingabe und Turn-Zustand. */
interface ChatTab {
  /** Turns dieses Tabs (in Absende-Reihenfolge) für Bearbeiten/Löschen/Neu. */
  turns: TurnRecord[];
  id: number;
  title: string;
  /** Titel, den die erste Nachricht ersetzen darf (Auto-Titel). */
  autoTitle: string;
  cwd: string;
  branch: string | null;
  /** Thread-Branch: eigener Git-Branch pro Tab (/branch). */
  engine: HarnessId | null;
  /** Arbeitsmodus des Tabs: build (Default) oder plan (nur Analyse). */
  mode: AgentMode;
  /** Automatische Verify-Läufe in diesem Nutzer-Auftrag (max. 1). */
  autoVerifyRuns: number;
  /** Angehängte Kontext-Pills (@datei, @diff …) für die nächste Nachricht. */
  attachments: TabAttachment[];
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
  /** Handoff: Verlaufslänge beim letzten CONTEXT.md-Sync (0 = noch nie). */
  contextSyncIndex: number;
  contextSyncing: boolean;
  /** Eingereihte Prompts während eines laufenden Turns. */
  queue: QueuedPrompt[];
  /** Markierter Queue-Eintrag für Alt+↑/↓. */
  queueIndex: number;
  queuePaused: boolean;
  /** Nach Abbruch angehalten, bis der User weiter macht. */
  queueHold: boolean;
  /** Abbruch kam von /steer – Queue soll direkt weiterlaufen. */
  queueSteer: boolean;
  /** Sub-Agent-Läufe dieses Tabs (aktiv + abgeschlossen). */
  subAgents: SubAgentRun[];
  /** Erkannte Task-Liste für die Sidebar (updatePlan oder Stream-Heuristik). */
  plan: PlanState | null;
  /** Persistente Datei-Snapshots pro Turn (Rollback ohne Git). */
  checkpoints: CheckpointManager;
  /** Tool-Runtime des Tabs (Bestätigungen, Journal, Sub-Agents). */
  runtime: ToolRuntime;
  /** Aktives natives Steering des laufenden Turns (Alt+Enter / /steer). */
  steering: Experimental_Steering | null;
  /** Medien-Bibliothek für /media und [Öffnen]-Pills (nur Pfade, keine Bytes). */
  mediaLibrary: MediaAttachment[];
}

export interface ChatTuiOptions {
  /** Setup-Assistent direkt beim Start öffnen (ok setup). */
  openSetup?: boolean;
}

/** Interaktive Vollbild-TUI mit Sidebar, Sessions, Palette, Ghost-Text und Smart Context. */
export async function runChatTui(options: ChatTuiOptions = {}): Promise<void> {
  let cwd = process.cwd();
  let config: CkConfig = loadConfig();
  // Theme vor dem ersten Render aktivieren – Banner, Borders, Badges folgen ihm.
  applyTheme(config.theme);
  await prepareOllama(config);

  // Ohne nutzbares Modell (kein Key, kein lokales Modell) startet die TUI
  // trotzdem – das Onboarding übernimmt dann direkt nach dem Startscreen.
  let setupAfterStart = options.openSetup ?? false;
  /** Offener Erststart-Assistent (Willkommens-Karte). */
  let onboarding: OnboardingState | null = null;
  let activeModel: LanguageModel;
  try {
    activeModel = resolveModel(config);
  } catch (error) {
    if (error instanceof ConfigError) {
      config = { ...config, provider: "ollama", model: DEFAULT_MODELS.ollama };
      activeModel = resolveModel(config);
      setupAfterStart = true;
    } else {
      throw error;
    }
  }

  // Maus-Tracking bleibt durchgehend aktiv, damit alle Buttons klickbar sind.
  // Text markieren geht in Windows Terminal jederzeit mit Shift+Maus.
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
  /** Offener „Neuer Tab“-Prompt: Pfad, gewählte Suggestion und Validierungsfehler. */
  let newTabPrompt: { value: string; index: number; error: string | null; initProfile: boolean; initGit: boolean | null } | null = null;
  /** Offenes /init-Menü: Profil oder AGENTS.md im Projekt anlegen. */
  let initPrompt: { index: number; status: string | null } | null = null;
  /** Offenes Zugriffs-Popup (Klick auf den Pill oder Alt+A). */
  let permissionMenu: PermissionMenuState | null = null;
  /** Kurzes In-App-Feld für einen echten OpenCode-Zen-Key (nur wenn nötig). */
  let keyPrompt: { model: string; value: string } | null = null;
  let lastActivationError: string | null = null;
  /** Offenes /connect-Modal (Provider + Key/Endpoint eintippen). */
  let connectState: ConnectState | null = null;
  /** Offener Setup-Assistent (Hardware-Scan & Auto-Installer). */
  let setupWizard: SetupWizardState | null = null;
  let setupController: AbortController | null = null;
  /** Offene /soul-Vorschau (global + lokal, Editor-Option). */
  let soulView: SoulViewState | null = null;
  /** Offene /memory-Verwaltung (Einträge, Hinzufügen, Löschen). */
  let memoryView: MemoryViewState | null = null;
  /** Offenes /context-Modal (CONTEXT.md ansehen, syncen, zurücksetzen). */
  let contextView: ContextViewState | null = null;
  /** Offener MCP-Hub (/mcp): Server, Presets, Tools). */
  let mcpView: McpViewState | null = null;
  /** Offenes Kontext-Menü an einer User-Nachricht. */
  let userMenu: { turnId: number; index: number } | null = null;
  let flashTimer: NodeJS.Timeout | null = null;
  /** Entprellt die Resize-Flut beim Maximieren unter Windows Terminal. */
  let resizeTimer: NodeJS.Timeout | null = null;
  /** Zweiter Nachlauf: Windows Terminal meldet die neue Größe oft erst spät. */
  let resizeLateTimer: NodeJS.Timeout | null = null;

  /** Turns des aktiven Tabs (für Edit/Löschen/Neu) + stabile IDs. */
  let turns: TurnRecord[] = [];
  let turnCounter = 0;
  /** Laufende /btw-Nebenfragen (parallel zum Haupt-Turn, read-only). */
  let btwCounter = 0;
  const btwControllers = new Map<number, AbortController>();
  /** Prompt-Queue-UI und Sub-Agent-Zähler. */
  let queueCounter = 0;
  let subAgentCounter = 0;
  /**
   * Cloud-Provider (Groq & Co.) mögen keine parallelen Requests – dort laufen
   * Subagenten gestaffelt/seriell. Lokal (Ollama) dürfen bis zu 3 parallel.
   */
  const subAgentGate = createSubAgentGate(() => (config.provider === "ollama" ? 3 : 1));
  let subAgentTimer: NodeJS.Timeout | null = null;
  let queueView: QueueViewState | null = null;
  /** Offenes /media-Modal (Bibliothek + Provider-Settings). */
  let mediaView: MediaViewState | null = null;
  /** ffmpeg-Erkennung einmal pro Lauf cachen (spawnSync ist nicht gratis). */
  let ffmpegReady: boolean | null = null;
  const ffmpegAvailable = (): boolean => {
    if (ffmpegReady === null) ffmpegReady = hasFfmpeg();
    return ffmpegReady;
  };

  let inputValue = "";
  let cursor = 0;
  let selectionAnchor: number | null = null;
  /**
   * Gemerkte Ziel-Spalte für aufeinanderfolgende Hoch/Runter-Bewegungen
   * (VS Code / Notepad): bleibt über mehrere Pfeildrücke stabil und wird
   * bei horizontaler Bewegung oder Texteingabe zurückgesetzt.
   */
  let desiredColumn: number | null = null;
  /** Chat-Markieren per Maus – standardmäßig AUS (Umschalter im Footer, Alt+S, /select). */
  let chatSelectMode = false;
  /**
   * Mausrad-Fallback: kurze Pfeilfolgen am Textfeld-Rand (< 60 ms) oder direkt
   * nach einem Wheel-Event (< 150 ms) scrollen den Chat, statt die
   * Eingabe-History zu öffnen.
   */
  let lastEdgeArrowAt = 0;
  let lastWheelAt = 0;
  let edgeArrowTimer: NodeJS.Timeout | null = null;
  let edgeArrowDirection: -1 | 1 = -1;
  let followUp: string | null = null;
  /** @-Context-Dropdown über der Eingabe (null = geschlossen). */
  let mentionMenu: { token: string; index: number; items: ContextItem[] } | null = null;
  /** Slash-Menü über der Eingabe (null = geschlossen). */
  let slashMenu: { items: SlashMenuItem[]; index: number } | null = null;
  /** Angehängte Kontext-Pills des aktiven Tabs. */
  let attachments: TabAttachment[] = [];
  let attachmentCounter = 0;
  /** Erkannte Harness-CLIs (gecacht) + Engine-Auswahl-Overlay. */
  let harnessCache: DetectedHarness[] | null = null;
  let harnessView: HarnessViewState | null = null;
  /** Offener Diff-Viewer (/diff). */
  let diffView: DiffViewState | null = null;
  let commitView: {
    message: string;
    files: FileChange[];
    status: string | null;
    editing: boolean;
    draft: string;
    busy: boolean;
    pushAfter: boolean;
  } | null = null;
  /** Offene Ship-Vorschau (/pr). */
  let shipView: ShipViewState | null = null;
  let shipController: AbortController | null = null;
  let raceCounter = 0;
  const raceControllers = new Set<AbortController>();
  /** Live-Änderungen für die Sidebar. */
  let repoChanges: FileChange[] = [];
  let changesBase: string | null = null;
  /** null = noch nie berechnet (erzwingt auch bei leerem Repo ein Update). */
  let changesKey: string | null = null;
  let changesTimer: NodeJS.Timeout | null = null;
  let changesInterval: NodeJS.Timeout | null = null;
  let servicesInterval: NodeJS.Timeout | null = null;
  /** Watchdog für stille Größenänderungen (Windows Terminal ohne resize-Event). */
  let sizeWatchdog: NodeJS.Timeout | null = null;
  let history: string[] = [];  let historyIndex = -1;
  let historyDraft = "";
  /** Doppeltes Esc (leere Eingabe) öffnet die Nachrichten-Auswahl. */
  let lastEscapeAt = 0;
  /** Undo/Redo-Stapel für den Text in der Eingabebox. */
  const inputUndoStack = new InputUndoStack();
  /** Nachrichten-Auswahlmodus (Ctrl+E, /rewind, Esc Esc). */
  let messagePicker: MessagePickerState | null = null;

  const selectionRange = (): { start: number; end: number } | null => {
    if (selectionAnchor === null || selectionAnchor === cursor) return null;
    return { start: Math.min(selectionAnchor, cursor), end: Math.max(selectionAnchor, cursor) };
  };

  /** Nativer Projekt-Index pro Ordner: @-Popup ohne Git-Subprozess. */
  const projectIndexes = new Map<string, ProjectIndex>();
  const projectIndexFor = (folder: string): ProjectIndex => {
    let index = projectIndexes.get(folder);
    if (!index) {
      index = new ProjectIndex(folder);
      projectIndexes.set(folder, index);
    }
    return index;
  };

  const setInput = (
    value: string,
    nextCursor = value.length,
    anchor: number | null = null,
    keepDesiredColumn = false,
  ): void => {
    inputValue = value;
    cursor = Math.max(0, Math.min(nextCursor, value.length));
    selectionAnchor = anchor === null ? null : Math.max(0, Math.min(anchor, value.length));
    // Jede andere Bewegung/Texteingabe beendet die vertikale Spalten-Merke.
    if (!keepDesiredColumn) desiredColumn = null;
    if (activeTab) {
      activeTab.input = inputValue;
      activeTab.cursor = cursor;
      activeTab.selectionAnchor = selectionAnchor;
    }
    screen.setInput(inputValue, cursor, selectionRange());
  };

  /** Markieren-Modus umschalten: Footer-Anzeige aktualisieren, Auswahl ggf. aufheben. */
  const setChatSelectMode = (on: boolean): void => {
    chatSelectMode = on;
    screen.setChatSelectMode(on);
    if (!on) screen.clearChatSelection();
    screen.scheduleRender();
  };

  /** Arbeitsmodus (Build/Plan) umschalten: Pill unter der Eingabe + kurzer Hinweis. */
  const setAgentMode = (mode: AgentMode): void => {
    if (!activeTab || activeTab.mode === mode) {
      screen.setAgentMode(mode);
      screen.scheduleRender();
      return;
    }
    activeTab.mode = mode;
    screen.setAgentMode(mode);
    // Smart-Dual: jeder Modus kann sein eigenes Modell haben (Planer/Coder).
    applyModeModel(activeTab, { announce: dualModeEnabled(config) });
    flash(mode === "plan" ? "Plan Mode: nur Analyse, keine Datei-Änderungen" : "Build Mode: setzt Änderungen um");
  };

  // ── Bestätigungen (pro Tab, fair in einer Queue) ────────────────────
  interface ConfirmRequest {
    tab: ChatTab;
    message: string;
    options: { allowAlways?: boolean; tool?: string };
    resolve: (choice: ConfirmChoice) => void;
  }
  const confirmQueue: ConfirmRequest[] = [];
  let confirmResolver: ((choice: ConfirmChoice) => void) | null = null;

  // ── Rückfragen des Agenten (askUser) ────────────────────────────────
  /** Offene Rückfrage-Karte (null = keine) und die wartende Antwort. */
  type AskInput = Parameters<NonNullable<ToolRuntime["askUser"]>>[0];
  let askState: AskState | null = null;
  let askAnswer: ((answer: string) => void) | null = null;
  const askQueue: Array<{ request: AskInput; resolve: (answer: string) => void }> = [];

  const showNextConfirm = (): void => {
    if (confirmResolver || confirmQueue.length === 0) return;
    // Erst wenn kein Overlay im Weg ist – die Bestätigung geht sonst verloren.
    if (
      hub ||
      palette ||
      settingsView ||
      permissionMenu ||
      messagePicker ||
      sessionPicker ||
      newTabPrompt !== null ||
      initPrompt !== null ||
      keyPrompt !== null ||
      connectState !== null ||
      setupWizard !== null ||
      userMenu
    ) {
      return;
    }
    const request = confirmQueue[0];
    // Der Tab, der fragt, bekommt den Fokus – auch wenn er im Hintergrund lief.
    if (request.tab !== activeTab) switchTab(request.tab);
    confirmResolver = request.resolve;
    // Sidebar hebt hervor, dass ein Tool auf Ja/Nein wartet.
    request.tab.stats.noteConfirmWait(request.options.tool);
    screen.setConfirm({ message: request.message, allowAlways: request.options.allowAlways ?? false });
    screen.renderNow();
  };

  const askConfirm = (
    tab: ChatTab,
    message: string,
    options: { allowAlways?: boolean; tool?: string } = {},
  ): Promise<ConfirmChoice> =>
    new Promise((resolvePromise) => {
      confirmQueue.push({ tab, message, options, resolve: resolvePromise });
      showNextConfirm();
    });

  const resolveConfirm = (choice: ConfirmChoice): void => {
    const request = confirmQueue.shift();
    confirmResolver = null;
    request?.tab.stats.noteConfirmDone();
    screen.setConfirm(null);
    request?.resolve(choice);
    screen.renderNow();
    showNextConfirm();
  };

  /** Nächste Rückfrage-Karte direkt über der Eingabe zeigen. */
  const showNextAsk = (): void => {
    if (askState || askQueue.length === 0) return;
    const next = askQueue.shift()!;
    askAnswer = next.resolve;
    askState = createAskState(next.request.questions, next.request.allowCustom !== false);
    screen.setAskState(askState);
    screen.renderNow();
  };

  /** Rückfrage abschließen: Antworten dokumentieren und den Tool-Aufruf auflösen. */
  const finishAsk = (answers: Array<string | null> | null): void => {
    const resolve = askAnswer;
    const state = askState;
    askState = null;
    askAnswer = null;
    screen.setAskState(null);
    if (resolve && state) {
      if (answers === null) {
        recorder.line(hint("  ▸ Rückfrage abgebrochen – ich entscheide selbst."));
        resolve("(Rückfrage abgebrochen – entscheide selbst)");
      } else {
        const answered = answers.filter((answer) => answer !== null).length;
        recorder.line(`${brand.amber("▸")} Rückfragen beantwortet (${answered}/${state.questions.length}):`);
        state.questions.forEach((question, index) => {
          recorder.line(
            hint(
              `  ${index + 1}. ${question.question.replace(/\s+/g, " ").slice(0, 70)} → ${answers[index] ?? "übersprungen"}`,
            ),
          );
        });
        resolve(formatAskResult(state.questions, answers));
      }
    }
    showNextAsk();
    screen.renderNow();
  };

  /** askUser aus einem Tool: Karte zeigen und auf die Antworten warten. */
  const askInTui = (input: AskInput): Promise<string> =>
    new Promise((resolve) => {
      askQueue.push({ request: input, resolve });
      showNextAsk();
    });

  /** Maus auf der Rückfrage-Karte auswerten (Optionen, Feld, Buttons). */
  const handleAskMouse = (key: Key): void => {
    const mouse = key.mouse;
    if (!mouse || mouse.release || mouse.button !== 0 || !askState) return;
    const hit = screen.askHitAt(mouse.x - 1, mouse.y - 1);
    if (!hit) return;
    const action = applyAskHit(askState, hit);
    if (action?.type === "done") finishAsk(action.answers);
    else if (action?.type === "cancel") finishAsk(null);
    else screen.renderNow();
  };

  // ── MCP: Server, Tools & Bestätigungen ──────────────────────────────
  // Verbindet im Hintergrund – die TUI startet nie blockierend auf einen Server.
  const mcpManager = new MCPManager({
    cwd,
    approve: async ({ server, tool }) => {
      const choice = await askConfirm(activeTab, `MCP-Tool ${server} · ${tool} ausführen?`, {
        allowAlways: true,
      });
      return choice === "always" ? "always" : choice === "yes" ? "yes" : "no";
    },
    onChange: () => {
      const tools = mcpManager.getTools();
      // Viele MCP-Tools nur nach Relevanz mitschicken – callMcpTool bleibt immer da.
      for (const tab of tabs) tab.session.setExtraTools(tools, { lazy: true });
      refreshMcpUi();
    },
  });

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
    // Projekt-Store (~/.openkot/projects/<slug>/) sicherstellen und die
    // Handoff-Datei am aufgelösten Ort anlegen (Profil > Repo > Store).
    ensureProjectStore(folder);
    ensureContextFile(resolveContextLocation(folder));
    // Smart-Dual: neue Tabs starten im Build Mode – also mit dem Coder-Modell.
    const buildModel = modeModelInfo(config, "build");
    const record = createSession({ provider: buildModel.provider, model: buildModel.model });
    const tabStats = new SessionStats(buildModel);
    tabStats.setThink(thinkEnabled(config));
    tabStats.setEffort(effortLevel(config));
    const tabJournal = new WriteJournal();
    const tab: ChatTab = {
      turns: [],
      id: ++tabCounter,
      title: record.title,
      autoTitle: record.title,
      cwd: folder,
      branch: currentBranch(folder),
      engine: null,
      mode: "build",
      autoVerifyRuns: 0,
      attachments: [],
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
      contextSyncIndex: 0,
      contextSyncing: false,
      queue: [],
      queueIndex: 0,
      queuePaused: false,
      queueHold: false,
      queueSteer: false,
      subAgents: [],
      plan: null,
      checkpoints: new CheckpointManager({ cwd: folder, sessionId: record.id }),
      runtime: null as unknown as ToolRuntime,
      steering: null,
      mediaLibrary: [],
    };
    tab.recorder = createRecorder(() => (tab === activeTab ? screen : null), record);
    const runtime: ToolRuntime = {
      cwd: folder,
      // Pro-Turn-Bremse gegen editFile-Endlosschleifen (wird je Turn zurückgesetzt).
      editGuard: createEditFileGuard(),
      // Getter statt fester Wert: Settings-Änderungen greifen sofort, auch in alten Tabs.
      get permissionMode() {
        return permissionMode(config);
      },
      get memoryScopeMode() {
        return memoryScopeMode(config);
      },
      // [A] „Immer erlauben“ in einem Prompt: dauerhaft auf Vollzugriff.
      onPermissionEscalate: () => {
        config = { ...config, permissionMode: "full" };
        saveConfig(config);
        tab.recorder.line(kot("Vollzugriff gespeichert – keine Rückfragen mehr."));
      },
      confirm: (message, options) => askConfirm(tab, message, options),
      notify: (message) => {
        tab.recorder.line(message);
        if (tab === activeTab) screen.scheduleRender();
      },
      onFileWrite: (path, before) => {
        tabJournal.record({ path, before });
        // Shadow-Backup für /rewind – unabhängig von Git und Session-Ende.
        tab.checkpoints.record(path, before);
        // Task-Liste: Schritte, deren Zieldatei gerade geändert wurde, direkt erledigen.
        if (tab.plan) {
          const completed = completeTasksForFiles(tab.plan, [path]);
          if (completed !== tab.plan) applyPlan(tab, completed);
        }
        scheduleChangesRefresh();
        // Frisch geschriebene Dateien sofort in Status/Diff sehen.
        invalidateGitCache();
      },
      onCommandDone: () => {
        // Ein Kommando kann Terminal-Modus (Alt-Screen, Maus, Raw Mode) und
        // Bildschirminhalt verändert haben – beides sofort wiederherstellen.
        term.ensureTerminalMode();
        screen.resetView();
        // Ein Kommando kann Dateien/Branch geändert haben – Git-Cache verwerfen.
        invalidateGitCache();
      },
      // Rückfragen des Agenten (askUser) laufen als modale Karte in der TUI.
      askUser: (input) => askInTui(input),
      // Ollama-Verwaltung: nichts schreibend im Projekt, daher auch im Plan Mode erlaubt.
      manageOllama: async ({ action, model }) => {
        try {
          const command =
            action === "warm" ? `warm ${model ?? ""}` : action === "stop" && model ? `stop ${model}` : action;
          return (await ollamaCommand(command, ollamaBaseURL(config))).join("\n");
        } catch (error) {
          return `Ollama nicht erreichbar: ${error instanceof Error ? error.message : String(error)}`;
        }
      },
      // Der Agent hat CONTEXT.md selbst gepflegt – Auto-Sync-Anker nachziehen.
      onContextUpdate: () => {
        tab.contextSyncIndex = tab.session.history.length;
        if (tab === activeTab) {
          syncContextNotice();
          refreshContextServices();
          if (contextView) screen.scheduleRender();
        }
      },
      // updatePlan-Tool: strukturierte Task-Liste für die Sidebar.
      onPlanUpdate: (tasks) => {
        applyPlan(tab, planFromTool(tasks as Array<{ title: string; status?: PlanTaskStatus }>));
      },
      // MCP-Server direkt aus dem Chat einrichten – Tools sind danach sofort da.
      configureMcpServer: async (input) => {
        const result = await mcpManager.configureServer(input);
        refreshMcpUi();
        if (!result.ok) {
          return `MCP-Server "${input.name}" fehlgeschlagen: ${result.message}\nConfig: ${result.path}`;
        }
        return [
          `MCP-Server "${input.name}" verbunden · ${result.tools.length} Tools:`,
          ...(result.tools.length > 0 ? result.tools.map((toolName) => `- ${toolName}`) : ["- (keine Tools)"]),
          `Config: ${result.path}`,
          "In diesem Turn über callMcpTool({name, input}) nutzbar, ab dem nächsten Turn direkt.",
        ].join("\n");
      },
      callMcpTool: async (name, input) => {
        const definition = mcpManager.getTools()[name];
        if (!definition) return `Fehler: MCP-Tool ${name} ist nicht verbunden – /mcp zeigt den Status.`;
        if (!definition.execute) return `Fehler: ${name} hat keine ausführbare Funktion.`;
        try {
          const result = await definition.execute(input as never, {} as never);
          return typeof result === "string" ? result : JSON.stringify(result).slice(0, 20_000);
        } catch (error) {
          return `Fehler beim MCP-Tool ${name}: ${error instanceof Error ? error.message : String(error)}`;
        }
      },
      // Medien-Generierung: Datei speichern, Vorschau-Karte zeigen, Pfad zurückgeben.
      // Fehler werden als klare Meldung zurückgegeben statt als Absturz.
      generateImage: async ({ prompt, inputImagePath }) => {
        try {
          const result = await generateImageMedia({
            config,
            cwd: folder,
            prompt,
            inputImagePath,
            onStatus: (message) => {
              tab.recorder.line(hint(`  ▸ ${message}`));
              if (tab === activeTab) screen.scheduleRender();
            },
            signal: tab.controller?.signal,
          });
          void showMediaCard(tab, registerGeneratedMedia(tab, result));
          return `Bild erzeugt: ${result.path} (${result.backend})`;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          tab.recorder.line(fail(`  ▸ Bild-Erzeugung fehlgeschlagen: ${message}`));
          return `Bild-Erzeugung fehlgeschlagen: ${message} – /connect (Google/OpenAI) oder /media einrichten.`;
        }
      },
      generateAudio: async ({ text, voice }) => {
        try {
          const result = await generateAudioMedia({
            config,
            cwd: folder,
            prompt: text,
            voice,
            onStatus: (message) => {
              tab.recorder.line(hint(`  ▸ ${message}`));
              if (tab === activeTab) screen.scheduleRender();
            },
            signal: tab.controller?.signal,
          });
          void showMediaCard(tab, registerGeneratedMedia(tab, result));
          return `Audio erzeugt: ${result.path} (${result.backend})`;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          tab.recorder.line(fail(`  ▸ Audio-Erzeugung fehlgeschlagen: ${message}`));
          return `Audio-Erzeugung fehlgeschlagen: ${message} – /connect (OpenAI/Google) oder /media einrichten.`;
        }
      },
      generateVideo: async ({ prompt, imagePath }) => {
        try {
          const result = await generateVideoMedia({
            config,
            cwd: folder,
            prompt,
            inputImagePath: imagePath,
            onStatus: (message) => {
              tab.recorder.line(hint(`  ▸ ${message}`));
              if (tab === activeTab) screen.scheduleRender();
            },
            signal: tab.controller?.signal,
          });
          void showMediaCard(tab, registerGeneratedMedia(tab, result));
          return `Video erzeugt: ${result.path} (${result.backend})`;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          tab.recorder.line(fail(`  ▸ Video-Erzeugung fehlgeschlagen: ${message}`));
          return `Video-Erzeugung fehlgeschlagen: ${message} – /connect (Google) oder ein MCP-Tool nutzen.`;
        }
      },
      // Sub-Agent mit isoliertem Verlauf; Ergebnis geht kompakt an den Haupt-Agenten.
      runSubAgent: async ({ role, task, model }) => {
        const resolvedRole: SubAgentRole = isSubAgentRole(role) ? role : "general";
        const id = ++subAgentCounter;
        let resolvedModel = activeModel;
        if (model) {
          try {
            resolvedModel = resolveModel({ ...config, model });
          } catch {
            // Unbekanntes Modell: beim aktiven bleiben.
          }
        }
        // Gestaffelt: Cloud-Anbieter seriell, lokal parallel – mit derselben
        // gefilterten Fallback-Kette wie der Hauptagent.
        const result = await subAgentGate.run(() =>
          runSubAgent({
            id,
            role: resolvedRole,
            task,
            model: resolvedModel,
            cwd: folder,
            runtime,
            mcpTools: mcpManager.getTools(),
            signal: tab.controller?.signal,
            contextWindow: config.provider === "ollama" ? 8192 : contextLimit(config.provider, model ?? config.model),
            maxRetries: config.provider === "ollama" ? 0 : undefined,
            onEvent: (event) => handleSubAgentEvent(tab, event),
          }),
        );
        return formatSubAgentResult(result);
      },
    };
    let tabModel = activeModel;
    try {
      tabModel = resolveModelForMode(config, "build");
    } catch {
      // Modus-Modell nicht verfügbar: beim aktiven Modell bleiben.
    }
    tab.session = new AgentSession({
      model: tabModel,
      system: baseSystemPrompt(folder, { think: thinkEnabled(config), tone: toneMode(config), memoryMode: memoryScopeMode(config), effort: effortLevel(config) }),
      tools: createAgentTools("full", runtime),
      maxSteps: 15,
    });
    tab.runtime = runtime;
    // MCP-Tools sind global (ein Manager) – hier das aktuelle Set einhängen.
    tab.session.setExtraTools(mcpManager.getTools(), { lazy: true });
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
    activeTab.turns = turns;
    activeTab.attachments = attachments;
  };

  const installTab = (tab: ChatTab): void => {
    activeTab = tab;
    cwd = tab.cwd;
    turns = tab.turns;
    stats = tab.stats;
    current = tab.current;
    journal = tab.journal;
    recorder = tab.recorder;
    session = tab.session;
    // Smart-Dual: jeder Tab kann ein anderes Modell haben – das aktive folgt dem Tab.
    activeModel = tab.session.model;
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
    attachments = tab.attachments;
    mentionMenu = null;
    // x-opencode-session: eigener Header pro Tab für OpenCode-Requests.
    setOpenCodeSessionId(`tab-${tab.id}-${process.pid}`);
    // Projektlokale mcp.json gehört zum cwd des Tabs.
    void mcpManager.setCwd(tab.cwd);
  };

  /**
   * Replay des Transkripts beim Tab-Wechsel – Karten bleiben Karten,
   * Codeblöcke werden wieder zu klickbaren Boxen, und die Turn-Anker
   * (logIndex) werden an die neu aufgebaute Anzeige angepasst.
   */
  const replayTranscript = (tab: ChatTab): void => {
    screen.clearLog();
    const lines = tab.current.transcript.slice(-500);
    const cardCount = lines.filter((line) => line.startsWith("┃ ")).length;
    // Von hinten zuordnen: die letzten Karten gehören den letzten Turns –
    // ältere Karten (vor dem Turn-Tracking) bleiben ohne Referenz.
    const firstTrackedCard = Math.max(0, cardCount - tab.turns.length);
    const firstTurn = Math.max(0, tab.turns.length - cardCount);
    let cardSeen = 0;
    let codeLang: string | null = null;
    let codeLines: string[] = [];
    const flushCode = (): void => {
      if (codeLang === null) return;
      const code = codeLines.join("\n");
      if (code.trim()) screen.writeCodeBlock(codeLang, code, highlightCode(code, codeLang).split("\n"));
      codeLang = null;
      codeLines = [];
    };
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      if (codeLang !== null) {
        if (/^```/.test(line)) flushCode();
        else codeLines.push(line);
        continue;
      }
      const fence = /^```(\S*)$/.exec(line);
      if (fence) {
        codeLang = fence[1] ?? "";
        codeLines = [];
        continue;
      }
      if (line.startsWith("┃ ")) {
        const card = [line.slice(2)];
        while (index + 1 < lines.length && lines[index + 1].startsWith("┃ ")) card.push(lines[++index].slice(2));
        const turn =
          cardSeen >= firstTrackedCard ? tab.turns[firstTurn + (cardSeen - firstTrackedCard)] : undefined;
        if (turn) turn.logIndex = screen.logSize;
        screen.writeCard(card.join("\n"), turn?.id);
        cardSeen++;
      } else {
        screen.writeLine(line);
      }
    }
    flushCode();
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

  // ── Live-Änderungen, Harness-Erkennung & Kontext-Pills ─────────────
  const detectedHarnesses = (force = false): DetectedHarness[] => {
    if (!harnessCache || force) harnessCache = detectHarnesses();
    return harnessCache;
  };

  /**
   * Aktualisiert ▸ ÄNDERUNGEN in der Sidebar – vollständig asynchron.
   * Git läuft im Hintergrundprozess, die Eingabe bleibt frei; nur echte
   * Änderungen erzeugen einen neuen Frame.
   */
  let changesInFlight = false;
  const refreshChanges = (): void => {
    if (exiting || !activeTab || changesInFlight) return;
    const tab = activeTab;
    changesInFlight = true;
    void (async () => {
      try {
        const [files, base] = await Promise.all([
          changedFilesAsync(tab.cwd),
          changesBase !== null ? Promise.resolve(changesBase) : defaultBranchAsync(tab.cwd),
        ]);
        if (exiting || tab !== activeTab) return;
        changesBase = base;
        const key = files.map((file) => `${file.status}:${file.path}:${file.added}:${file.removed}`).join("|");
        if (changesKey !== null && key === changesKey) return;
        changesKey = key;
        repoChanges = files;
        screen.setChanges(files, changesBase);
        screen.scheduleRender();
      } catch {
        // Die Sidebar ist optional – ein Git-Fehler darf den Chat nie stören.
      } finally {
        changesInFlight = false;
        // Während des Requests wurde der Tab gewechselt: neuen Tab nachziehen.
        if (tab !== activeTab) refreshChanges();
      }
    })();
  };

  /** Kurz entprellt – Datei-Writes des Agenten dürfen die TUI nicht ausbremsen. */
  const scheduleChangesRefresh = (): void => {
    if (exiting || changesTimer) return;
    changesTimer = setTimeout(() => {
      changesTimer = null;
      refreshChanges();
    }, 350);
  };

  /** Prüft im Hintergrund auf Updates – der Startscreen zeigt den Hinweis. */
  let updateCheckRunning = false;
  const refreshUpdateInfo = (force = false): void => {
    // Abschaltbar per OPENKOT_NO_UPDATE_CHECK=1 oder Einstellungen (config.updateCheck).
    if (updateCheckRunning || exiting || !updateCheckEnabled(config)) return;
    updateCheckRunning = true;
    void checkForUpdate({ useCache: !force })
      .then((info) => {
        if (exiting) return;
        screen.setUpdateNotice(
          info.available ? `▸ Neue Version verfügbar (v${info.latest}) · /update zum Aktualisieren` : null,
        );
        screen.setUpdateVersion(info.available ? info.latest : null);
        screen.scheduleRender();
      })
      .catch(() => {
        // Offline ist kein Fehler – einfach keinen Hinweis zeigen.
      })
      .finally(() => {
        updateCheckRunning = false;
      });
  };

  /** Dezenter Startscreen-Hinweis: geladener CONTEXT.md-Stand samt Alter. */
  const syncContextNotice = (): void => {
    if (exiting || !screen) return;
    const location = resolveContextLocation(cwd);
    const info = readContextFile(location);
    screen.setContextNotice(
      info.hasContent
        ? `▸ Kontext geladen: ${displayContextPath(location, cwd)} (aktualisiert ${relativeTime(info.updatedAt ?? Date.now())})`
        : null,
    );
  };

  /**
   * Sichert vor verlustbehafteter Verdichtung Dateipfade und offene Punkte in
   * CONTEXT.md – gedrosselt, damit die Step-Diät nicht bei jedem Step schreibt.
   */
  const lastHandoffSave = new Map<number, number>();
  const saveHandoffBeforeCompress = (tab: ChatTab, messages: readonly ModelMessage[]): void => {
    const now = Date.now();
    if (now - (lastHandoffSave.get(tab.id) ?? 0) < 15_000) return;
    lastHandoffSave.set(tab.id, now);
    try {
      const facts = handoffFacts(messages);
      if (facts.files.length === 0 && facts.notes.length === 0) return;
      const location = resolveContextLocation(tab.cwd);
      let content = readContextFile(location).content;
      if (!content.trim()) content = contextTemplate();
      for (const file of facts.files) {
        content = mergeContextUpdate(content, { section: "files", text: file, mode: "append" }).content;
      }
      for (const note of facts.notes) {
        content = mergeContextUpdate(content, { section: "next", text: note, mode: "append" }).content;
      }
      writeContextFile(location, content);
    } catch {
      // Sichern ist best effort – der Turn darf nie daran scheitern.
    }
  };

  const syncContextPills = (): void => {
    screen.setContextPills(
      attachments.map((attachment) => ({
        id: attachment.id,
        label: attachment.label,
        tokens: attachment.tokens,
        meta: attachment.media ? "" : undefined,
      })),
    );
  };

  const rebuildView = (): void => {
    screen = new Screen(term, stats, {
      title: current.title,
      branch: activeTab.branch,
      folder: cwd,
      sidebar: true,
      mode: activeTab.mode,
    });
    screen.setPermissionMode(permissionMode(config));
    screen.setChatSelectMode(chatSelectMode);
    screen.setServices([...services, ...contextServiceEntries()]);
    screen.setChanges(repoChanges, changesBase);
    // Leere Tabs zeigen automatisch den zentrierten Startscreen (Screen.isEmptyState).
    replayTranscript(activeTab);
    screen.setInput(inputValue, cursor, selectionRange());
    syncContextPills();
    updateCompletions();
    screen.setStatus(busy ? stats.status : "Bereit");
    screen.setBusy(busy);
    syncTabBar();
    syncContextNotice();
    syncQueueUi();
    syncSubAgentUi();
    syncTaskUi();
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
    // Branch/Änderungen gehören zum Repo des Tabs – neu berechnen.
    changesBase = null;
    changesKey = null;
    rebuildView();
    refreshChanges();
    // Tab mit gefüllter Queue wird beim Aktivieren direkt weiter abgearbeitet.
    processQueue();
  };

  const cycleTab = (delta: number): void => {
    if (tabs.length < 2) return;
    const index = tabs.indexOf(activeTab);
    switchTab(tabs[(index + delta + tabs.length) % tabs.length]);
  };

  /**
   * Modellwechsel gilt für alle offenen Tabs (eine Config, viele Workspaces) –
   * im Smart-Dual-Modus behält jeder Tab das Modell seines Arbeitsmodus.
   */
  const applyModelToTabs = (model: LanguageModel, info: { provider: ProviderName; model: string }): void => {
    for (const tab of tabs) {
      const target = modeModelInfo(config, tab.mode);
      if (target.provider === info.provider && target.model === info.model) {
        tab.session.setModel(model);
        tab.stats.setModel(info);
        continue;
      }
      try {
        tab.session.setModel(resolveModelForMode(config, tab.mode));
        tab.stats.setModel(target);
      } catch {
        // Modus-Modell nicht auflösbar: beim soeben aktivierten Modell bleiben.
        tab.session.setModel(model);
        tab.stats.setModel(info);
      }
    }
    if (activeTab) activeModel = activeTab.session.model;
  };

  /**
   * Smart-Dual + VRAM: Bevor der andere Modus ein anderes lokales Modell lädt,
   * das bisherige aus dem Speicher geben – Planer und Coder teilen sich das
   * VRAM-Budget. Cloud-Modelle brauchen kein VRAM, dort passiert nichts.
   */
  const releaseDualVram = (from: { provider: string; model: string }, to: { provider: string; model: string }): void => {
    if (!dualModeEnabled(config) || from.provider !== "ollama" || to.provider !== "ollama") return;
    void switchOllamaModel(ollamaBaseURL(config), from.model, to.model)
      .then((unloaded) => {
        if (unloaded.length === 0) return;
        recorder.line(hint(`VRAM freigegeben: ${unloaded.join(", ")} entladen`));
        screen.scheduleRender();
      })
      .catch(() => {
        // Ollama offline: der nächste Turn lädt ohnehin selbst nach Bedarf.
      });
  };

  /**
   * Wendet das Modell des Tab-Arbeitsmodus an (Smart-Dual): Session, Stats und
   * – bei lokalem Wechsel – die VRAM-Freigabe des vorherigen Modells.
   */
  const applyModeModel = (tab: ChatTab, options: { announce?: boolean } = {}): void => {
    const target = modeModelInfo(config, tab.mode);
    const previous = tab.stats.model;
    if (previous.provider === target.provider && previous.model === target.model) return;
    let next: LanguageModel;
    try {
      next = resolveModelForMode(config, tab.mode);
    } catch (error) {
      if (options.announce) {
        recorder.line(hint(`Modell für ${tab.mode === "plan" ? "Plan" : "Build"} Mode nicht verfügbar: ${describeAgentError(error)}`));
        screen.scheduleRender();
      }
      return;
    }
    tab.session.setModel(next);
    tab.stats.setModel(target);
    if (tab === activeTab) activeModel = next;
    releaseDualVram(previous, target);
    if (options.announce) {
      recorder.line(hint(`Modell (${tab.mode === "plan" ? "Planer" : "Coder"}): ${target.provider} · ${target.model}`));
      screen.scheduleRender();
    }
  };

  /**
   * /think: Thinking global umschalten (persistiert), Modell neu auflösen und
   * die Sidebar aktualisieren. Sub-Agents bleiben unabhängig davon kurz.
   */
  const setThinkMode = (next: boolean): void => {
    config = { ...config, think: next };
    saveConfig(config);
    for (const tab of tabs) tab.stats.setThink(next);
    try {
      const nextModel = resolveModel(config);
      activeModel = nextModel;
      applyModelToTabs(nextModel, { provider: config.provider, model: config.model });
    } catch {
      // Modell bleibt aktiv – der Modus greift beim nächsten Start.
    }
    recorder.line(
      kot(`Think: ${next ? "AN (Tief)" : "AUS (Schnell)"}${next ? "" : " · Sub-Agents denken immer kurz"}`),
    );
    screen.scheduleRender();
  };

  /**
   * /effort: Denktiefe setzen (persistiert). Lokale Modelle bekommen passend
   * num_ctx/think, Cloud-Provider ihre providerOptions, alle Tabs dieselbe
   * Anzeige und einen frischen System-Prompt.
   */
  const setEffortMode = (next: EffortLevel): void => {
    applySettings({ effort: next });
    recorder.line(kot(`✓ Denktiefe gesetzt: ${EFFORT_INFO[next].label} (${next})`));
    screen.renderNow();
  };

  /** Installierte Ollama- und verbundene Cloud-Modelle für den Modell-Reiter. */
  let settingsModels: { local: string[]; cloud: SettingsModelOption[] } = { local: [], cloud: [] };

  const refreshSettingsModels = async (): Promise<void> => {
    const local: string[] = [];
    try {
      local.push(...(await listOllamaModels(ollamaBaseURL(config))).map((entry) => entry.name));
    } catch {
      // Ollama offline: der Reiter zeigt dann nur Cloud-Modelle.
    }
    const cloud: SettingsModelOption[] = [];
    for (const provider of PROVIDERS) {
      if (provider === "ollama") continue;
      const settings = config.providers[provider];
      const connected = provider === "opencode" || Boolean(settings?.apiKey) || Boolean(settings?.baseURL);
      if (!connected) continue;
      const models = settings?.models?.length ? settings.models.slice(0, 4) : [provider === "opencode" ? bestOpenCodeFreeModel() : DEFAULT_MODELS[provider]];
      for (const model of models) cloud.push({ provider, model });
    }
    settingsModels = { local, cloud };
    if (settingsView) {
      refreshSettingsOverlay();
      screen.renderNow();
    }
  };

  /** Frische Einstellungs-Werte aus der Config (für das Settings-Modal). */
  const settingsValues = (): SettingsValues => ({
    theme: isThemeName(config.theme ?? "") ? (config.theme as ThemeName) : activeThemeName(),
    tone: toneMode(config),
    permissionMode: permissionMode(config),
    autoCompress: autoCompressEnabled(config),
    memoryScope: memoryScopeMode(config),
    provider: config.provider,
    model: config.model,
    plannerModel: config.planner?.model ?? "",
    coderModel: config.coder?.model ?? "",
    updateCheck: updateCheckEnabled(config),
    effort: effortLevel(config),
    localModels: settingsModels.local,
    cloudModels: settingsModels.cloud,
  });

  /**
   * Wendet Einstellungen sofort an und persistiert sie. Theme wird live
   * umgeschaltet, Tonfall zieht die System-Prompts aller Tabs nach.
   */
  const applySettings = (patch: Partial<SettingsValues>): void => {
    if (patch.theme) {
      applyTheme(patch.theme);
      config = { ...config, theme: patch.theme };
    }
    if (patch.tone) config = { ...config, tone: patch.tone };
    if (patch.permissionMode) {
      config = { ...config, permissionMode: patch.permissionMode };
      // Zugriffs-Pill an der Eingabebox im gleichen Moment aktualisieren.
      screen.setPermissionMode(patch.permissionMode);
    }
    if (patch.autoCompress !== undefined) config = { ...config, autoCompress: patch.autoCompress };
    if (patch.memoryScope) config = { ...config, memoryScope: patch.memoryScope };
    if (patch.updateCheck !== undefined) config = { ...config, updateCheck: patch.updateCheck };
    if (patch.effort) {
      // Denktiefe und Thinking bleiben zusammen konsistent: high/max schalten
      // Think bei Reasoning-Modellen an (auch gegen ein altes think:false),
      // low schaltet es aus. Die Sidebar zeigt danach nie wieder "AUS" neben
      // "maximum".
      const canReason = reasoningCapableModel(config.model) || supportsThinkingModel(config.model);
      const nextThink = effortThink(patch.effort, thinkEnabled(config), canReason);
      config = { ...config, effort: patch.effort, think: nextThink };
    }
    saveConfig(config);
    // Update-Hinweis sofort nachziehen bzw. ausblenden.
    if (patch.updateCheck !== undefined) {
      if (patch.updateCheck) refreshUpdateInfo();
      else {
        screen.setUpdateNotice(null);
        screen.setUpdateVersion(null);
      }
    }
    // Gedächtnis-Label und Dienste in der Sidebar sofort nachziehen.
    if (patch.memoryScope !== undefined) refreshContextServices();
    if (patch.tone) {
      for (const tab of tabs) {
        tab.session.setSystem(
          baseSystemPrompt(tab.cwd, { think: thinkEnabled(config), tone: toneMode(config), memoryMode: memoryScopeMode(config), effort: effortLevel(config) }),
        );
      }
    }
    // Denktiefe: Anzeige, System-Prompt und Modell (Ollama num_ctx/think) sofort nachziehen.
    if (patch.effort) {
      for (const tab of tabs) {
        tab.stats.setEffort(patch.effort);
        tab.stats.setThink(thinkEnabled(config));
        tab.session.setSystem(
          baseSystemPrompt(tab.cwd, { think: thinkEnabled(config), tone: toneMode(config), memoryMode: memoryScopeMode(config), effort: patch.effort }),
        );
      }
      try {
        const nextModel = resolveModel(config);
        activeModel = nextModel;
        applyModelToTabs(nextModel, { provider: config.provider, model: config.model });
      } catch {
        // Modell bleibt aktiv – die Stufe greift beim nächsten Start.
      }
    }
    screen.invalidate();
  };

  /** /tone: Umgangston wechseln (pro/balanced/wurst), persistiert und sofort aktiv. */
  const setToneMode = (next: ToneMode): void => {
    applySettings({ tone: next });
    const label = next === "wurst" ? "WURST – locker, mit Humor" : next === "balanced" ? "AUSGEWOGEN – freundlich" : "PRO – sachlich, seriös";
    recorder.line(kot(`Tonfall: ${label}`));
    screen.renderNow();
  };

  /** /theme: Theme wechseln (Argument oder durchschalten), sofort sichtbar. */
  const setThemeMode = (next: ThemeName): void => {
    applySettings({ theme: next });
    recorder.line(kot(`Theme: ${next}`));
    screen.renderNow();
  };

  const closeTab = (index: number): void => {
    const tab = tabs[index];
    if (!tab) return;
    if (tabs.length <= 1) {
      recorder.line(hint("Letzter Tab bleibt offen – /exit beendet ok."));
      screen.renderNow();
      return;
    }
    // Vor dem Schließen den Arbeitsstand ins Handoff retten.
    if (!tab.busy) maybeSyncContext(tab, "Tab geschlossen");
    persistTab(tab);
    tab.controller?.abort();
    if (tab.liveTimer) clearInterval(tab.liveTimer);
    tabs.splice(index, 1);
    if (tab === activeTab) {
      screen.dispose();
      installTab(tabs[Math.min(index, tabs.length - 1)]);
      activeTab.branch = currentBranch(activeTab.cwd);
      changesBase = null;
      changesKey = null;
      rebuildView();
      refreshChanges();
      return;
    }
    syncTabBar();
    screen.renderNow();
  };

  // Der erste Tab ist der aktuelle Workspace.
  const firstTab = createTab(cwd);
  tabs = [firstTab];
  installTab(firstTab);
  screen = new Screen(term, stats, {
    title: current.title,
    branch: firstTab.branch,
    folder: cwd,
    sidebar: true,
    mode: firstTab.mode,
  });
  screen.setPermissionMode(permissionMode(config));
  syncTabBar();
  syncContextNotice();
  refreshChanges();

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
      cachedInputTokens: tab.stats.sessionCachedInputTokens,
      // Aufgelaufene Kosten mitnehmen, damit sie beim Laden erhalten bleiben.
      costEur: tab.stats.costEur(),
    };
    // Niemals Base64/Binärdaten in das Session-JSON schreiben.
    tab.current.messages = stripBinaryContent(tab.session.history) as ModelMessage[];
    tab.current.provider = config.provider;
    tab.current.model = config.model;
    tab.current.cwd = tab.cwd;
    try {
      saveSession(tab.current, sessionsDir(tab.cwd));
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
    const mention = mentionCompletion(inputValue, cursor, projectIndexFor(cwd).files());
    if (mention) {
      screen.setGhost(mention.ghost || null);
      return;
    }
    screen.setGhost(null);
  };

  /** Kompaktes @-Dropdown: Dateien/Ordner + Spezial-Pills (@diff, @log …). */
  const renderMentionMenu = (): string[] =>
    mentionMenu ? renderContextMenu(mentionMenu.items, mentionMenu.index) : [];

  const closeMentionMenu = (): void => {
    mentionMenu = null;
    screen.setInputMenu(null);
  };

  const updateHint = (): void => {
    if (inputValue.startsWith("/") && !inputValue.includes(" ")) {
      // Slash-Vorschläge stehen kompakt über der Eingabe (updateSlashMenu).
      screen.setInputHint(null);
      closeMentionMenu();
      return;
    }
    const mention = currentMention(inputValue, cursor);
    if (!mention) {
      screen.setInputHint(null);
      closeMentionMenu();
      return;
    }
    // Schon ein nacktes @ öffnet das Dropdown – Spezial-Pills zuerst.
    const matches = mentionPopupItems(projectIndexFor(cwd), { token: mention.token, cwd, limit: 8 });
    if (matches.length === 0) {
      screen.setInputHint(`@${mention.token} – keine Treffer`);
      closeMentionMenu();
      return;
    }
    // Auswahl behalten, solange das Token gleich bleibt – sonst oben starten.
    const keep = mentionMenu && mentionMenu.token === mention.token ? mentionMenu.index : 0;
    mentionMenu = {
      token: mention.token,
      index: Math.min(keep, matches.length - 1),
      items: matches,
    };
    screen.setInputMenu(renderMentionMenu());
    screen.setInputHint(null);
  };

  /**
   * Kompakte Slash-Vorschläge als eine Zeile über der Eingabe – nicht
   * blockierend, kein Modal, Tab vervollständigt weiterhin.
   */
  const updateSlashMenu = (): void => {
    if (mentionMenu) {
      slashMenu = null;
      return;
    }
    if (!inputValue.startsWith("/") || inputValue.includes(" ")) {
      slashMenu = null;
      screen.setInputMenu(null);
      return;
    }
    const items = slashMenuItems(SLASH_COMMANDS, inputValue);
    slashMenu =
      items.length > 0
        ? { items, index: Math.min(slashMenu?.index ?? 0, items.length - 1) }
        : null;
    screen.setInputMenu(slashMenu ? renderSlashMenu(slashMenu.items, slashMenu.index) : null);
  };

  const updateCompletions = (): void => {
    updateGhost();
    updateHint();
    updateSlashMenu();
  };

  // ── Angehängte Kontext-Pills ────────────────────────────────────────
  const mcpStatusText = (): string => {
    const states = mcpManager.getStates();
    if (states.length === 0) return "Keine MCP-Server konfiguriert.";
    return states
      .map((state) => {
        const target = state.config.transport === "stdio"
          ? [state.config.command, ...(state.config.args ?? [])].join(" ")
          : state.config.url ?? "";
        const toolNames = state.tools.length > 0 ? `\n  Tools: ${state.tools.join(", ")}` : "";
        const error = state.error ? `\n  Fehler: ${state.error}` : "";
        return `- ${state.name} [${state.config.transport}] ${state.status}${target ? `\n  Ziel: ${target}` : ""}${toolNames}${error}`;
      })
      .join("\n");
  };

  const attachContext = (attachment: Omit<ContextAttachment, "id">): void => {
    if (attachments.some((existing) => existing.kind === attachment.kind && existing.value === attachment.value)) {
      flash(`@${attachment.value} hängt schon an`);
      return;
    }
    attachments.push({ ...attachment, id: ++attachmentCounter });
    activeTab.attachments = attachments;
    syncContextPills();
  };

  const detachContext = (id: number): void => {
    attachments = attachments.filter((attachment) => attachment.id !== id);
    activeTab.attachments = attachments;
    syncContextPills();
    screen.renderNow();
  };

  /** Tab/Enter im @-Dropdown: Datei/Pill anhängen, Ordner öffnet weiter. */
  const acceptContextItem = (): void => {
    const mention = currentMention(inputValue, cursor);
    const item = mentionMenu?.items[mentionMenu.index];
    if (!mention || !item) return;
    if (item.kind === "dir") {
      const value = `${inputValue.slice(0, mention.start)}@${item.value}${inputValue.slice(mention.end)}`;
      setInput(value, mention.start + 1 + item.value.length);
      updateCompletions();
      return;
    }
    if (item.kind === "special") {
      const content = buildSpecialContext(item.value as SpecialContextKind, cwd, {
        mcpText: item.value === "mcp" ? mcpStatusText() : undefined,
      });
      attachContext({ kind: "special", value: item.value, label: `@${item.value}`, tokens: content.tokens });
    } else if (mediaKindForPath(item.value)) {
      // Medien werden als Message-Parts angehängt, nicht als Text-Kontext.
      attachMedia(item.value, "file");
    } else {
      attachContext({ kind: "file", value: item.value, label: `@${item.value}`, tokens: item.tokens });
    }
    // Das @-Token verschwindet – der Kontext lebt als Pill weiter.
    setInput(inputValue.slice(0, mention.start) + inputValue.slice(mention.end));
    closeMentionMenu();
    updateCompletions();
  };

  // ── Statistik-Events ────────────────────────────────────────────────
  const noteStatsEvent = (target: SessionStats, event: AgentEvent): void => {
    switch (event.type) {
      case "text":
        target.noteText(event.text);
        break;
      case "step-start":
        target.noteStep(event.step);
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
  const runTurn = async (prompt: string, turn: TurnRecord, mediaList: MediaAttachment[] = []): Promise<void> => {
    // Alles, was zum startenden Tab gehört, festhalten: während der Turn
    // läuft, darf der Nutzer in einen anderen Tab wechseln.
    const turnTab = activeTab;
    const turnSession = session;
    const turnStats = stats;
    const turnRecorder = recorder;
    const turnJournal = journal;
    const controller = new AbortController();
    // Natives Steering: Alt+Enter / /steer schiebt User-Nachrichten am Step-Ende ein.
    const steering = experimental_createSteering();
    turnTab.steering = steering;
    const isActive = (): boolean => turnTab === activeTab;

    turnTab.busy = true;
    busy = true;
    turnTab.controller = controller;
    turnState.controller = controller;
    screen.setBusy(true);
    screen.setGhost(null);
    syncTabBar();
    turnJournal.begin();
    // Datei-Snapshot für diesen Turn: alles, was Tools ändern, ist danach per
    // /rewind oder Bearbeiten/Löschen der Nachricht exakt zurückrollbar.
    turnTab.checkpoints.begin(turn.id, turn.text);
    // Frischer Turn = frische editFile-Bremse (Endlosschleifen-Schutz).
    turnTab.runtime.editGuard?.reset();
    turnStats.beginTurn(turnSession.stepBudget);
    screen.setStatus("Denkt nach…");
    const timer = setInterval(() => {
      if (isActive()) screen.scheduleRender();
    }, 250);
    turnTab.liveTimer = timer;
    liveTimer = timer;
    const renderer = createStreamRenderer({
      sink: (chunk) => turnRecorder.write(chunk),
      spinner: false,
      indent: 2,
      // Codeblöcke werden als edle, klickbare Box mit Copy-Pill gerendert.
      onCodeBlock: ({ language, code, highlighted }) => {
        turnRecorder.codeBlock(language, code, highlighted);
        return true;
      },
    });
    const facts: TurnFacts = { wroteFiles: 0, ranCommands: 0, toolCalls: 0, hadError: false };
    let aborted = false;
    let contextUpdated = false;

    // Bei konfigurierter Auslastung (Default 80 %) alte Turns zusammenfassen.
    const compression = autoCompressEnabled(config)
      ? turnSession.compressHistory(turnStats.contextMax, compressThreshold(config))
      : null;
    if (compression) {
      // Turn-Anker verschieben sich, wenn alte Nachrichten zusammengefasst werden.
      const shift = Math.max(0, compression.removed - 1);
      for (const record of turnTab.turns) record.historyIndex = Math.max(1, record.historyIndex - shift);
      turnRecorder.line(
        hint(
          `  ─ Kontext komprimiert: ${compression.removed} Nachrichten (${compression.turns} Turns) entfernt – ~${formatTokens(compression.before)} → ~${formatTokens(compression.after)} Tokens`,
        ),
      );
    }

    try {
      // Layer 4 vor jedem Request frisch einlesen: CONTEXT.md, Projektregeln & MCP-Server.
      turnSession.setSystem(
        `${baseSystemPrompt(turnTab.cwd, { think: thinkEnabled(config), tone: toneMode(config), memoryMode: memoryScopeMode(config), effort: effortLevel(config) })}${mcpManager.promptBlock()}`,
      );

      // Multimodale Anhänge: nativ, per Media-Provider oder per Keyframes zerlegen.
      let userInput: string | UserContent = prompt;
      if (mediaList.length > 0) {
        turnRecorder.line(hint(`  ▸ Analysiere ${mediaList.length} Medien-Anhang${mediaList.length === 1 ? "" : "e"} …`));
        if (isActive()) screen.scheduleRender();
        const parts: MediaPart[] = [];
        const descriptions: string[] = [];
        for (const media of mediaList) {
          try {
            const analyzed = await analyzeMediaAttachment({
              attachment: media,
              provider: config.provider,
              model: config.model,
              config,
              resolveModel: (nextConfig) => resolveModel(nextConfig),
              tmpDir: join(configDir(), "tmp", `media-${Date.now()}-${media.id}`),
            });
            if (analyzed.part) parts.push(analyzed.part);
            if (analyzed.description) descriptions.push(analyzed.description);
            turnRecorder.line(hint(`  ▸ ${analyzed.note}`));
          } catch (error) {
            turnRecorder.line(
              hint(`  ▸ ${media.name}: ${error instanceof Error ? error.message : String(error)}`),
            );
          }
        }
        const combined = [prompt, ...descriptions].filter(Boolean).join("\n\n");
        userInput = parts.length > 0 ? [{ type: "text", text: combined }, ...parts] : combined;
      }

      await turnSession.runTurn(userInput, {
        abortSignal: controller.signal,
        steering,
        contextWindow: turnStats.contextMax,
        compressThreshold: compressThreshold(config),
        mode: turnTab.mode,
        // Denktiefe: Reasoning-Effort bzw. Thinking-Budget der Cloud-Provider.
        providerOptions: effortProviderOptions(config),
        // Ollama: kein blinder Retry – bei VRAM-Fehlern startet sonst llama-server neu.
        maxRetries: config.provider === "ollama" ? 0 : undefined,
        onEvent: (event) => {
          noteStatsEvent(turnStats, event);
          if (event.type === "tool-start") {
            facts.toolCalls++;
            // Jede Datei-Änderung zählt – nicht nur neue Dateien –, damit
            // Auto-Verify auch nach editFile/deleteFile greift.
            if (event.name === "writeFile" || event.name === "editFile" || event.name === "deleteFile") {
              facts.wroteFiles++;
            }
            if (event.name === "runCommand") facts.ranCommands++;
          }
          if (event.type === "tool-end" && event.name === "updateContext") contextUpdated = true;
          if (event.type === "error") facts.hadError = true;
          // Neue Merk-Einträge sofort in der Sidebar zeigen.
          if (event.type === "tool-end" && event.name === "remember") refreshContextServices();
          if (event.type === "text") {
            turn.answer += event.text;
            // Mehrstufige Pläne aus nummerierten Schritten erkennen – nur an
            // Zeilengrenzen und nie gegen einen strukturierten updatePlan.
            if (event.text.includes("\n") && turnTab.plan?.source !== "tool") {
              const merged = mergeDetectedPlan(turnTab.plan, turn.answer.slice(-6000));
              if (merged !== turnTab.plan) applyPlan(turnTab, merged);
            }
          }
          renderer.handle(event);
          if (isActive()) {
            screen.setStatus(turnStats.status);
            screen.scheduleRender();
          }
        },
        onBeforeCompress: (messages) => saveHandoffBeforeCompress(turnTab, messages),
        // Fängt Modelle ab, die Rückfragen nur als Text schreiben.
        askUser: (input) => askInTui(input),
      });
    } catch (error) {
      if (isAbortError(error)) {
        aborted = true;
        // Bei /steer läuft gleich der eingeschobene Hinweis – keine Abbruch-Meldung.
        if (!turnTab.queueSteer) turnRecorder.line(hint("Abgebrochen – sag einfach, was stattdessen kommen soll."));
      } else {
        facts.hadError = true;
        turnRecorder.line(fail(`Ups, da ist was schiefgelaufen: ${describeAgentError(error)}`));
      }
    } finally {
      renderer.finish();
      clearInterval(timer);
      turnTab.liveTimer = null;
      if (liveTimer === timer) liveTimer = null;
      if (turnTab.steering === steering) turnTab.steering = null;
      turnStats.endTurn();
      // Kontext-Diät: alten Ballast sofort aus dem Verlauf werfen.
      turnSession.pruneHistory();
      // Erfolgreicher Run ohne offene Tool-Calls: hängengebliebene Task-Reste
      // automatisch abschließen (100 %), statt auf ein finales updatePlan zu warten.
      if (!aborted && !facts.hadError && turnTab.plan && !turnTab.plan.finishedAt) {
        applyPlan(turnTab, finishPlan(turnTab.plan));
      }
      // Dezente Meta-Zeile unter jeder Agenten-Antwort, danach Luft bis zum nächsten Turn.
      if (!aborted) {
        const speed = turnStats.liveTokensPerSecond();
        const meta = [
          `▸ ${config.model}`,
          formatDuration(turnStats.lastTurnDurationMs),
          ...(speed !== null && speed > 0 ? [`${Math.round(speed)} tok/s`] : []),
        ].join(" · ");
        // Meta-Zeile mit klickbaren Pills: Antwort kopieren oder neu generieren.
        turnRecorder.actions(`  ${meta}`, [
          { action: "copy-answer", ref: turn.id, label: "Kopieren" },
          { action: "regen-answer", ref: turn.id, label: "Neu" },
          { action: "delete-answer", ref: turn.id, label: "Löschen" },
          ...(turnTab.mode === "plan" && turn.answer.trim()
            ? [{ action: "run-plan" as const, ref: turn.id, label: "Plan umsetzen" }]
            : []),
        ]);
        turnRecorder.line("");
      }
      turnJournal.commit();
      // Checkpoint persistieren (nur wenn dieser Turn wirklich Dateien geändert hat).
      turn.checkpointId = turnTab.checkpoints.commit()?.id ?? null;
      turnTab.busy = false;
      turnTab.controller = null;
      syncTabBar();
      const nextFollowUp = suggestFollowUp(facts);
      if (isActive()) {
        busy = false;
        turnState.controller = null;
        screen.setStatus(aborted ? "Abgebrochen" : "Bereit");
        screen.setBusy(false);
        // Eingabe nicht löschen: der Nutzer kann während des Turns /btw getippt haben.
        followUp = nextFollowUp;
        updateCompletions();
        screen.renderNow();
      } else {
        turnTab.followUp = nextFollowUp;
      }
      // Der Agent hat den Handoff selbst gepflegt: erst jetzt ist der
      // komplette Turn im Verlauf – Auto-Sync-Anker exakt nachziehen.
      if (contextUpdated) turnTab.contextSyncIndex = turnTab.session.history.length;
      // Binärdaten raus aus RAM/Verlauf – gespeichert wird nur der Pfad-Hinweis.
      turnSession.stripMediaParts();
      persistTab(turnTab);
      if (turnTab === activeTab) refreshChanges();

      // Auto-Verify im Build Mode: nach Datei-Änderungen einmal prüfen und bei
      // Fehlern einen Reparatur-Turn einreihen (max. 1 pro Nutzer-Auftrag).
      if (
        !aborted &&
        !facts.hadError &&
        turnTab.mode === "build" &&
        facts.wroteFiles > 0 &&
        turnTab.autoVerifyRuns < 1
      ) {
        const commands = detectVerifyCommands(turnTab.cwd);
        if (commands && hasVerifyCommands(commands)) {
          turnTab.autoVerifyRuns++;
          const verifyTab = turnTab;
          void runVerifyCommands(verifyTab.cwd, commands).then((result) => {
            if (result.ok || verifyTab !== activeTab) return;
            verifyTab.queue.push({
              id: ++queueCounter,
              text: `Auto-Verify hat Fehler gefunden. Bitte behebe sie und prüfe erneut:\n\n${result.report}`,
              createdAt: Date.now(),
            });
            syncQueueUi();
            processQueue();
          });
        }
      }

      // Queue: nach Abbruch anhalten (Ideen nicht verlieren), bei /steer oder
      // normalem Ende direkt den nächsten Eintrag starten – nur im aktiven Tab.
      if (aborted && turnTab.queue.length > 0) {
        if (turnTab.queueSteer) {
          turnTab.queueSteer = false;
          turnTab.queueHold = false;
        } else {
          turnTab.queueHold = true;
        }
      } else {
        turnTab.queueSteer = false;
      }
      if (isActive()) {
        if (aborted && turnTab.queueHold && turnTab.queue.length > 0) {
          turnRecorder.line(
            hint(
              `  ▸ Lauf abgebrochen · ${turnTab.queue.length} Nachricht${turnTab.queue.length === 1 ? "" : "en"} noch in Queue (/queue clear zum Leeren)`,
            ),
          );
        }
        syncQueueUi();
        processQueue();
      }
    }
  };

  // ── Harness-Engine: Prompt an eine Abo-CLI ─────────────────────────
  const runHarnessTurn = async (prompt: string, turn: TurnRecord, harness: DetectedHarness): Promise<void> => {
    const turnTab = activeTab;
    const turnRecorder = recorder;
    const controller = new AbortController();
    const isActive = (): boolean => turnTab === activeTab;

    turnTab.busy = true;
    busy = true;
    turnTab.controller = controller;
    turnState.controller = controller;
    screen.setBusy(true);
    screen.setGhost(null);
    syncTabBar();
    screen.setStatus(`Tool: ${harness.name}`);
    const timer = setInterval(() => {
      if (isActive()) screen.scheduleRender();
    }, 250);
    turnTab.liveTimer = timer;
    liveTimer = timer;

    let streamed = "";
    try {
      const result = await runHarness({
        harness,
        prompt,
        cwd,
        signal: controller.signal,
        onOutput: (chunk) => {
          streamed += chunk;
          turn.answer += chunk;
          turnRecorder.write(chunk);
          if (isActive()) screen.scheduleRender();
        },
      });
      if (result.code !== 0) {
        if (!streamed.trim()) turnRecorder.line(fail(`${harness.name} ist mit Code ${result.code ?? "?"} rausgegangen.`));
        else turnRecorder.line(hint(`· ${harness.name} · Exit-Code ${result.code}`));
      }
      if (!streamed.trim() && result.code === 0) turnRecorder.line(hint(`· ${harness.name} hat nichts ausgegeben.`));
    } catch (error) {
      turnRecorder.line(fail(`Harness-Fehler: ${error instanceof Error ? error.message : String(error)}`));
    } finally {
      clearInterval(timer);
      turnTab.liveTimer = null;
      if (liveTimer === timer) liveTimer = null;
      turnRecorder.line("");
      turnTab.busy = false;
      turnTab.controller = null;
      syncTabBar();
      if (isActive()) {
        busy = false;
        turnState.controller = null;
        screen.setStatus("Bereit");
        screen.setBusy(false);
        updateCompletions();
        screen.renderNow();
      }
      persistTab(turnTab);
      if (turnTab === activeTab) {
        refreshChanges();
        processQueue();
      }
    }
  };

  /** /race: aktives Modell und eine Harness-CLI parallel, Ergebnisse nebeneinander. */
  const runRace = async (task: string, requested?: string): Promise<void> => {
    const detected = detectedHarnesses();
    const harness = requested
      ? detected.find(
          (entry) =>
            entry.id === requested.toLowerCase() ||
            entry.name.toLowerCase().includes(requested.toLowerCase()),
        )
      : detected.find((entry) => entry.installed);
    if (!harness || !harness.installed) {
      recorder.line(
        hint(
          requested
            ? `${requested} ist nicht installiert – /harnesses zeigt, was da ist.`
            : "Keine Harness-CLI installiert – /harnesses zeigt die Optionen.",
        ),
      );
      screen.renderNow();
      return;
    }

    const id = ++raceCounter;
    const controller = new AbortController();
    raceControllers.add(controller);
    screen.writeRace(id, `openKot · ${config.model}`, harness.name, task);
    screen.renderNow();

    const auto = collectAutoContext(task, cwd);
    const left = generateText({
      model: activeModel,
      system: baseSystemPrompt(cwd, { think: thinkEnabled(config), memoryMode: memoryScopeMode(config), effort: effortLevel(config) }),
      prompt: [task, auto.text].filter(Boolean).join("\n\n"),
      maxOutputTokens: 900,
      abortSignal: controller.signal,
    })
      .then((result) => screen.updateRace(id, "left", result.text.trim() || "(keine Antwort)", true))
      .catch((error) =>
        screen.updateRace(id, "left", isAbortError(error) ? "(abgebrochen)" : `Fehler: ${describeAgentError(error)}`, true),
      );

    const right = runHarness({ harness, prompt: task, cwd, signal: controller.signal })
      .then((result) => screen.updateRace(id, "right", result.output.trim() || `(Exit ${result.code ?? "?"} ohne Ausgabe)`, true))
      .catch((error) => screen.updateRace(id, "right", `Fehler: ${error instanceof Error ? error.message : String(error)}`, true));

    await Promise.allSettled([left, right]);
    raceControllers.delete(controller);
    screen.scheduleRender();
  };

  // ── /btw: parallele, read-only Nebenfrage ───────────────────────────

  /** Alle BTW-Karten entfernen und laufende Requests abbrechen. */
  const closeAllBtw = (): void => {
    for (const controller of btwControllers.values()) controller.abort();
    btwControllers.clear();
    screen.clearBtw();
  };

  /**
   * Startet einen eigenen, leichten Read-only-Request mit Repo-Kontext.
   * Die Haupt-Session bleibt unangetastet – kein Push in ihre Messages.
   */
  const runBtw = async (question: string): Promise<void> => {
    const id = ++btwCounter;
    const controller = new AbortController();
    btwControllers.set(id, controller);
    screen.writeBtw(id, question, true);
    screen.renderNow();

    const auto = collectAutoContext(question, cwd);
    try {
      const result = await generateText({
        model: activeModel,
        system: `${baseSystemPrompt(cwd, { think: thinkEnabled(config), memoryMode: memoryScopeMode(config), effort: effortLevel(config) })}

BTW-Modus: Beantworte nur diese kurze Nebenfrage knapp und read-only.
Ändere keine Dateien, starte keine Befehle und fasse dich kurz (max. ~120 Wörter).`,
        prompt: [question, auto.text].filter(Boolean).join("\n\n"),
        maxOutputTokens: 700,
        abortSignal: controller.signal,
      });
      screen.updateBtw(id, result.text.trim() || "(keine Antwort)");
    } catch (error) {
      screen.updateBtw(id, isAbortError(error) ? "(abgebrochen)" : `Fehler: ${describeAgentError(error)}`);
    } finally {
      btwControllers.delete(id);
      screen.scheduleRender();
    }
  };

  // ── Sessions ────────────────────────────────────────────────────────
  const providerOf = (record: SessionRecord): ProviderName =>
    (PROVIDERS as readonly string[]).includes(record.provider) ? (record.provider as ProviderName) : config.provider;

  /** In-App Session-Auswahl: laden, löschen, umbenennen – ohne clack-Prompt. */
  let sessionPicker: {
    items: SessionRecord[];
    index: number;
    /** Projektordner-Session-Dir, aus der die Liste stammt. */
    dir: string;
    /** Aktiver Inline-Umbenennen-Modus (null = Liste). */
    rename: { value: string } | null;
    status: string | null;
  } | null = null;

  const renderSessionPicker = (width: number): string[] => {
    const boxWidth = Math.min(84, Math.max(52, width - 12));
    const inner = boxWidth - 2;
    const picker = sessionPicker ?? { items: [], index: 0, dir: "", rename: null, status: null };
    const budget = Math.max(4, term.size().rows - 12);
    const start = Math.max(0, Math.min(picker.index - Math.floor(budget / 2), Math.max(0, picker.items.length - budget)));
    const rows: string[] = [];
    for (const [offset, record] of picker.items.slice(start, start + budget).entries()) {
      const index = start + offset;
      const active = index === picker.index;
      const marker = active ? brand.amber("▸") : " ";
      const title = active ? bold(brand.white(record.title)) : brand.white(record.title);
      const when = new Date(record.updatedAt).toLocaleString("de-DE");
      rows.push(padAnsi(` ${marker} ${title}`, inner));
      rows.push(
        padAnsi(
          `     ${chalk.gray(`${when} · ${record.model}${record.cwd ? ` · ${shortenHome(record.cwd)}` : ""}`)}`,
          inner,
        ),
      );
    }
    if (picker.items.length === 0) rows.push(padAnsi(chalk.gray(" Keine Sessions mehr – Esc schließt."), inner));

    if (picker.rename) {
      rows.push(brand.hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
      rows.push(
        padAnsi(
          ` ${brand.amber("›")} ${brand.white(picker.rename.value)}${brand.amber("▏")} ${chalk.gray("Enter speichert · Esc bricht ab")}`,
          inner,
        ),
      );
    }
    if (picker.status) {
      rows.push(brand.hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
      rows.push(padAnsi(` ${brand.amber("✓")} ${brand.sand(picker.status)}`, inner));
    }

    rows.push(brand.hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
    rows.push(
      padAnsi(
        chalk.gray(" ↑↓ wählen · Enter laden · d löschen · r umbenennen · Esc schließt"),
        inner,
      ),
    );
    return renderBox(" SESSIONS ", rows, boxWidth);
  };

  const refreshSessionPicker = (): void => {
    screen.setOverlay(
      (width) => (sessionPicker ? renderSessionPicker(width) : []),
      null,
      // Nur die Karte ist deckend – der Chat bleibt dahinter sichtbar.
      { background: null },
    );
    screen.renderNow();
  };

  const closeSessionPicker = (): void => {
    sessionPicker = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  const openSession = (): void => {
    // Sessions sind projektisoliert – der aktive Tab bestimmt das Projekt.
    const dir = sessionsDir(activeTab.cwd);
    const all = listSessions(dir);
    if (all.length === 0) {
      recorder.line(hint("Noch keine gespeicherten Sessions – starte einfach einen Chat."));
      screen.renderNow();
      return;
    }
    sessionPicker = { items: all.slice(0, 40), index: 0, dir, rename: null, status: null };
    refreshSessionPicker();
  };

  /** Löscht die ausgewählte Session inklusive JSON-Datei und aktualisiert die Liste. */
  const deletePickedSession = (): void => {
    if (!sessionPicker) return;
    const record = sessionPicker.items[sessionPicker.index];
    if (!record) return;
    const removed = deleteSession(record.id, sessionPicker.dir);
    sessionPicker.items.splice(sessionPicker.index, 1);
    if (sessionPicker.index >= sessionPicker.items.length) {
      sessionPicker.index = Math.max(0, sessionPicker.items.length - 1);
    }
    sessionPicker.status = removed
      ? `Session gelöscht: ${record.title}`
      : `Session konnte nicht gelöscht werden: ${record.title}`;
    if (sessionPicker.items.length === 0) sessionPicker.status += " – Esc schließt.";
  };

  const handleSessionPickerKey = (key: Key): void => {
    if (!sessionPicker) return;

    // Inline-Umbenennen: Textfeld mit Enter/Esc.
    if (sessionPicker.rename) {
      switch (key.name) {
        case "escape":
        case "ctrl-c":
          sessionPicker.rename = null;
          break;
        case "enter": {
          const record = sessionPicker.items[sessionPicker.index];
          const title = sessionPicker.rename.value.trim();
          sessionPicker.rename = null;
          if (record && title) {
            record.title = title;
            record.updatedAt = Date.now();
            try {
              saveSession(record, sessionPicker.dir);
              sessionPicker.status = `Umbenannt: ${title}`;
            } catch {
              sessionPicker.status = "Umbenennen fehlgeschlagen.";
            }
          }
          break;
        }
        case "char":
          sessionPicker.rename.value += key.text ?? "";
          break;
        case "paste":
          sessionPicker.rename.value += (key.text ?? "").replace(/\r\n|\r|\n/g, " ");
          break;
        case "backspace":
          sessionPicker.rename.value = sessionPicker.rename.value.slice(0, -1);
          break;
        case "ctrl-u":
          sessionPicker.rename.value = "";
          break;
        default:
          return;
      }
      refreshSessionPicker();
      return;
    }

    switch (key.name) {
      case "escape":
      case "ctrl-c":
        closeSessionPicker();
        return;
      case "up":
        if (sessionPicker.items.length === 0) return;
        sessionPicker.index =
          (sessionPicker.index - 1 + sessionPicker.items.length) % sessionPicker.items.length;
        sessionPicker.status = null;
        break;
      case "down":
        if (sessionPicker.items.length === 0) return;
        sessionPicker.index = (sessionPicker.index + 1) % sessionPicker.items.length;
        sessionPicker.status = null;
        break;
      case "delete":
        deletePickedSession();
        break;
      case "enter": {
        const record = sessionPicker.items[sessionPicker.index];
        closeSessionPicker();
        if (record) void loadSessionRecord(record);
        return;
      }
      case "char": {
        const text = (key.text ?? "").toLowerCase();
        if (text === "d") deletePickedSession();
        else if (text === "r") {
          const record = sessionPicker.items[sessionPicker.index];
          if (record) {
            sessionPicker.rename = { value: record.title };
            sessionPicker.status = null;
          }
        } else return;
        break;
      }
      default:
        return;
    }
    refreshSessionPicker();
  };

  /** Lädt eine gespeicherte Session in den aktiven Tab (ggf. neuer Tab fürs Projekt). */
  const loadSessionRecord = async (record: SessionRecord): Promise<void> => {
    // Projekt der Session behalten: bei anderem Ordner in einen neuen Tab öffnen.
    if (record.cwd && isDirectory(record.cwd) && record.cwd !== activeTab.cwd) {
      persist();
      const tab = createTab(record.cwd);
      tabs.push(tab);
      switchTab(tab);
    } else {
      persist();
    }
    current = record;
    session.restore(record.messages);
    // Checkpoints gehören zur geladenen Session, nicht zur frisch erzeugten.
    activeTab.checkpoints.setSessionId(record.id);
    journal.clear();
    followUp = null;
    // Geladene Session: alte Pills und Turn-Anker gelten nicht mehr, neu aufbauen.
    attachments = [];
    activeTab.attachments = attachments;
    syncContextPills();
    closeMentionMenu();
    turns = [];
    activeTab.turns = turns;
    lastCodePayload = null;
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

  // ── /connect als In-App-Modal (kein clack, kein Screen-Clear) ───────
  const closeConnectModal = (): void => {
    connectState = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
    if (hubResumeAfterConnect) {
      hubResumeAfterConnect = false;
      openHub("cloud");
    }
  };

  /**
   * OpenCode-Formular aus lokalen Credentials vorbelegen: gefundener Key +
   * bestes Free-Modell – der User muss nichts suchen oder tippen.
   */
  const seedOpenCodeConnect = (state: ConnectState): void => {
    if (state.provider !== "opencode" || state.step !== "form") return;
    const sources = readOpenCodeSources();
    const keyField = state.fields.find((field) => field.id === "apiKey");
    if (keyField && !keyField.value && sources.token) keyField.value = sources.token;
    const modelField = state.fields.find((field) => field.id === "model");
    if (modelField && (!modelField.value || modelField.value === DEFAULT_MODELS.opencode)) {
      modelField.value = bestOpenCodeFreeModel();
    }
  };

  const openConnectModal = (provider?: ProviderName): void => {
    connectState = createConnectState(config, provider);
    if (connectState.provider === "opencode") seedOpenCodeConnect(connectState);
    screen.setOverlay((width) => (connectState ? renderConnectModal(connectState, width) : []));
    screen.renderNow();
  };

  /** Baut aus den Modal-Feldern die Config, testet live und aktiviert ohne Neustart. */
  const submitConnect = async (): Promise<void> => {
    if (!connectState) return;
    const modal = connectState;
    const provider = modal.provider;
    let model = connectFieldValue(modal, "model") || DEFAULT_MODELS[provider];
    const key = connectFieldValue(modal, "apiKey");
    const base = connectFieldValue(modal, "baseURL");
    const settings = { ...(config.providers[provider] ?? {}) };
    if (key) settings.apiKey = key;
    if (base) settings.baseURL = base;
    else if (provider === "ollama") settings.baseURL = DEFAULT_OLLAMA_URL;

    modal.testing = true;
    // OpenCode: EIN Key genügt – die Modellliste kommt automatisch aus dem Katalog.
    if (provider === "opencode") {
      if (key) {
        // Key sofort sichern, damit ein fehlgeschlagener Test ihn nicht verliert.
        config = { ...config, providers: { ...config.providers, opencode: settings } };
        try {
          saveConfig(config);
        } catch {
          // Speichern darf das Modal nie blockieren.
        }
      }
      modal.status = "Lade OpenCode-Modelle …";
      screen.renderNow();
      const catalog = await fetchOpenCodeModels(settings.apiKey);
      const available = catalog.models.map((entry) => entry.model);
      if (!connectFieldValue(modal, "model") || model === DEFAULT_MODELS.opencode) {
        model = bestOpenCodeFreeModel(available);
        const field = modal.fields.find((entry) => entry.id === "model");
        if (field) field.value = model;
      }
    }
    // Free-Tier-Presets (Groq, OpenRouter, Google AI Studio): Ein Key genügt –
    // Base-URL, Modellliste und Startmodell kommen automatisch aus dem Katalog.
    const preset = providerPreset(provider);
    if (preset) {
      if (preset.baseURL) settings.baseURL = base || preset.baseURL;
      if (provider === "google") {
        // AI Studio Free Tier: Flash und Flash Lite können Bild, Audio und Video
        // nativ lesen – beide Modelle stehen nach der Key-Eingabe sofort bereit.
        settings.models = [...GOOGLE_FREE_MODELS];
        if (!connectFieldValue(modal, "model") || model === DEFAULT_MODELS.google) {
          model = GOOGLE_FREE_MODELS[0];
          const field = modal.fields.find((entry) => entry.id === "model");
          if (field) field.value = model;
        }
      } else if (preset.modelsURL) {
        modal.status = `Lade ${preset.label}-Modelle …`;
        screen.renderNow();
        try {
          const catalog = await fetchCloudModels(provider, settings.apiKey);
          settings.models = catalog.map((entry) => entry.model);
          if (!connectFieldValue(modal, "model") || model === DEFAULT_MODELS[provider]) {
            model = catalog[0].model;
            const field = modal.fields.find((entry) => entry.id === "model");
            if (field) field.value = model;
          }
        } catch {
          // Katalog offline: Der Key bleibt nutzbar, das Modell bleibt editierbar.
        }
      }
      if (key || settings.models) {
        // Key und erkannte Modelle sofort sichern – ein fehlgeschlagener Test verliert sie nicht.
        config = { ...config, providers: { ...config.providers, [provider]: settings } };
        try {
          saveConfig(config);
        } catch {
          // Speichern darf das Modal nie blockieren.
        }
      }
    }
    const next: CkConfig = {
      ...config,
      provider,
      model,
      providers: { ...config.providers, [provider]: settings },
    };

    modal.status = `Teste Verbindung zu ${provider} · ${model} …`;
    screen.renderNow();
    try {
      if (provider === "ollama") await prepareOllama(next, false);
      await testConnection(next);
      const nextModel = resolveModel(next);
      saveConfig(next);
      config = next;
      activeModel = nextModel;
      applyModelToTabs(nextModel, { provider, model });
      current.provider = provider;
      current.model = model;
      persist();
      recorder.line(kot(`Verbunden & aktiv: ${describeModel(next)}`));
      closeConnectModal();
    } catch (error) {
      modal.testing = false;
      modal.status = `Fehlgeschlagen: ${describeAgentError(error)}`;
      screen.renderNow();
    }
  };

  const handleConnectModalKey = async (key: Key): Promise<void> => {
    if (!connectState) return;
    const wasProviderStep = connectState.step === "provider";
    const result = handleConnectKey(connectState, key, config);
    if (result === "cancel") {
      closeConnectModal();
      return;
    }
    if (result === "submit") {
      await submitConnect();
      return;
    }
    // Provider gewählt: OpenCode-Felder direkt sinnvoll vorbelegen.
    if (wasProviderStep && connectState.step === "form") seedOpenCodeConnect(connectState);
    screen.renderNow();
  };

  // ── /setup: Hardware-Scan & Auto-Installer als In-App-Modal ────────
  const closeSetupWizard = (): void => {
    setupController?.abort();
    setupController = null;
    setupWizard = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  /**
   * Erststart-Assistent: Willkommens-Karte mit Live-Status, drei Startwegen
   * und Schreibstil. Die Aktionen führen in die bestehenden Flows.
   */
  const openOnboarding = async (): Promise<void> => {
    const status: OnboardingStatus = { ollamaRunning: null, ollamaModels: [], cloudProviders: [] };
    onboarding = createOnboardingState(status, toneMode(config));
    screen.setOverlay((width) => (onboarding ? renderOnboarding(onboarding, width).lines : []));
    screen.renderNow();

    const cloudProviders: string[] = [];
    if (process.env.GROQ_API_KEY) cloudProviders.push("Groq");
    if (process.env.OPENROUTER_API_KEY) cloudProviders.push("OpenRouter");
    if (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY) cloudProviders.push("Google");
    if (process.env.OPENAI_API_KEY) cloudProviders.push("OpenAI");
    if (process.env.ANTHROPIC_API_KEY) cloudProviders.push("Anthropic");

    let running = false;
    let models: string[] = [];
    try {
      models = (await listOllamaModels(ollamaBaseURL(config))).map((entry) => entry.name);
      running = true;
    } catch {
      running = false;
    }
    if (!onboarding) return;
    onboarding.status = { ollamaRunning: running, ollamaModels: models, cloudProviders };
    screen.scheduleRender();
  };

  const closeOnboarding = (): void => {
    onboarding = null;
    screen.setOverlay(null);
    screen.renderNow();
  };

  /** Aktion der Willkommens-Karte ausführen. */
  const applyOnboarding = (action: OnboardingAction): void => {
    if (!action) {
      screen.renderNow();
      return;
    }
    if (action.type === "tone") {
      applySettings({ tone: action.tone });
      screen.renderNow();
      return;
    }
    const localModels = onboarding?.status.ollamaModels ?? [];
    closeOnboarding();
    if (action.type === "local") {
      // Installierte Modelle: Hub lokal öffnen; sonst der Auto-Installer.
      if (localModels.length > 0) openHub("local");
      else openSetupWizard();
    } else if (action.type === "cloud") {
      openConnectModal();
    }
  };

  /** Maus auf der Willkommens-Karte. */
  const handleOnboardingMouse = (key: Key): void => {
    const mouse = key.mouse;
    if (!onboarding || !mouse || mouse.release || mouse.button !== 0) return;
    const size = term.size();
    const hit = onboardingHitTest(onboarding, mouse.x - 1, mouse.y - 1, size.columns, size.rows);
    if (!hit) return;
    onboarding.index = hit.target === "option" ? hit.index : 3;
    if (hit.target === "tone") {
      onboarding.toneIndex = hit.index;
      applyOnboarding({ type: "tone", tone: selectedTone(onboarding) });
      return;
    }
    applyOnboarding(handleOnboardingKey(onboarding, { name: "enter" }));
  };

  const openSetupWizard = (): void => {
    if (setupWizard) return;
    setupWizard = createSetupWizardState();
    screen.setOverlay((width) => (setupWizard ? renderSetupWizard(setupWizard, width) : []));
    screen.renderNow();
    void scanHardware(ollamaBaseURL(config))
      .then((hardware) => {
        // VRAM für den Local-Model-Optimizer merken (num_ctx-Wahl).
        rememberVramBytes(hardware.gpu.vramBytes);
        if (!setupWizard) return;
        applyHardwareScan(setupWizard, hardware, recommendModel(hardware));
        screen.scheduleRender();
      })
      .catch((error) => {
        if (!setupWizard) return;
        setupWizard.phase = "choose";
        setupWizard.error = `Scan fehlgeschlagen: ${describeAgentError(error)}`;
        screen.scheduleRender();
      });
  };

  /** 1-Klick: Ollama installieren, starten, Modell laden, Config speichern. */
  const startAutoSetup = async (): Promise<void> => {
    const wizard = setupWizard;
    if (!wizard || !wizard.hardware || !wizard.recommendation) return;
    if (["installing", "starting", "pulling", "saving"].includes(wizard.phase)) return;
    if (!hasEnoughDiskSpace(wizard.hardware.freeDisk, wizard.recommendation.sizeGB)) {
      wizard.error = `Zu wenig Speicherplatz: ${formatGB(wizard.hardware.freeDisk)} frei, ~${wizard.recommendation.sizeGB} GB nötig.`;
      screen.renderNow();
      return;
    }
    const controller = new AbortController();
    setupController = controller;
    wizard.error = null;
    wizard.progress = null;
    wizard.status = "Bereite die Einrichtung vor …";
    wizard.phase = "installing";
    wizard.steps = wizard.hardware.ollama.installed ? 3 : 4;
    wizard.step = 1;
    screen.renderNow();
    try {
      await runAutoSetup({
        model: wizard.recommendation.model,
        baseURL: ollamaBaseURL(config),
        signal: controller.signal,
        onStep: (step) => {
          if (setupWizard !== wizard) return;
          wizard.step = step.index;
          wizard.steps = step.total;
          wizard.status = step.message;
          wizard.phase =
            step.kind === "install"
              ? "installing"
              : step.kind === "start"
                ? "starting"
                : step.kind === "pull"
                  ? "pulling"
                  : "saving";
          screen.scheduleRender();
        },
        onPull: (pull) => {
          if (setupWizard !== wizard) return;
          wizard.phase = "pulling";
          wizard.progress = pull;
          screen.scheduleRender();
        },
        // winget/brew-Ausgabe live in der Statuszeile des Modals zeigen.
        onLine: (line) => {
          if (setupWizard !== wizard) return;
          wizard.status = line;
          screen.scheduleRender();
        },
      });
      if (setupWizard !== wizard) return;
      const next: CkConfig = {
        ...config,
        provider: "ollama",
        model: wizard.recommendation.model,
        providers: {
          ...config.providers,
          ollama: { ...(config.providers.ollama ?? {}), baseURL: ollamaBaseURL(config) },
        },
      };
      saveConfig(next);
      config = next;
      const nextModel = resolveModel(next);
      activeModel = nextModel;
      applyModelToTabs(nextModel, { provider: "ollama", model: next.model });
      current.provider = next.provider;
      current.model = next.model;
      persist();
      if (setupWizard !== wizard) return;
      wizard.phase = "done";
      wizard.step = wizard.steps;
      wizard.status = `${wizard.recommendation.model} ist eingerichtet und aktiv.`;
      wizard.progress = null;
      screen.renderNow();
      // Kurz den Erfolg zeigen, dann von selbst in den Chat gleiten.
      setTimeout(() => {
        if (setupWizard !== wizard || wizard.phase !== "done") return;
        closeSetupWizard();
        recorder.line(kot(`Alles bereit: ${wizard.recommendation?.model} ist aktiv. Viel Spaß beim Koten!`));
        screen.renderNow();
      }, 1200);
    } catch (error) {
      if (setupWizard !== wizard) return;
      wizard.phase = "choose";
      wizard.progress = null;
      wizard.status = isAbortError(error)
        ? "Abgebrochen – Enter startet neu, C nutzt Cloud-Modelle."
        : `Fehlgeschlagen: ${describeAgentError(error)}`;
      screen.renderNow();
    } finally {
      if (setupController === controller) setupController = null;
    }
  };

  const handleSetupWizardKey = async (key: Key): Promise<void> => {
    if (!setupWizard) return;
    const action = setupWizardKey(setupWizard, key);
    switch (action) {
      case "close": {
        const finished = setupWizard.phase === "done";
        const model = setupWizard.recommendation?.model;
        closeSetupWizard();
        if (finished && model) recorder.line(kot(`Alles bereit: ${model} ist aktiv. Viel Spaß beim Koten!`));
        screen.renderNow();
        return;
      }
      case "start":
        await startAutoSetup();
        return;
      case "cloud":
        closeSetupWizard();
        openConnectModal("opencode");
        return;
      case "abort":
        setupController?.abort();
        if (setupWizard) setupWizard.status = "Bricht ab …";
        screen.renderNow();
        return;
      default:
        return;
    }
  };

  // ── /soul: SOUL.md-Vorschau, Editor & lokale Datei ──────────────────
  const localSoulPath = (): string => join(cwd, "SOUL.md");

  /** SOUL.md/AGENTS.md als dezente Einträge unter DIENSTE (ohne Zeichnen). */
  const contextServiceEntries = (): ServiceStatus[] => {
    const souls = loadSouls(cwd);
    const rules = loadProjectRules(cwd);
    const entries: ServiceStatus[] = [];
    if (souls.length > 0) {
      const hasGlobal = souls.some((soul) => soul.scope === "global");
      const hasLocal = souls.some((soul) => soul.scope === "local");
      entries.push({ name: "Soul", ok: true, detail: hasGlobal && hasLocal ? "global + lokal" : hasLocal ? "lokal" : "global" });
    }
    if (rules.length > 0) {
      entries.push({
        name: "Agents",
        ok: true,
        detail: rules.length > 1 ? `${rules.length} Dateien` : basename(rules[0].source),
      });
    }
    const memories = memoryEntries(cwd, undefined, memoryScopeMode(config));
    entries.push({
      name: "Gedächtnis",
      ok: true,
      detail: `${memoryScopeText(config)} · ${memories.length} Einträge`,
    });
    // Handoff-Status: goldener Punkt bei geladenem Stand, gedimmt wenn leer.
    const contextLocation = resolveContextLocation(cwd);
    const contextInfo = readContextFile(contextLocation);
    const contextCount = contextEntryCount(contextInfo.content);
    entries.push({
      name: "Context",
      ok: contextInfo.hasContent,
      tone: contextInfo.hasContent ? "ok" : "muted",
      detail: contextInfo.hasContent
        ? `${contextLocation.scope === "global" ? "global" : "projekt"} · ${contextCount} Einträge`
        : "leer · /context",
    });
    // MCP: verbundene Server + geladene Tools, gedimmt ohne Konfiguration.
    const mcpSummary = mcpManager.summary();
    entries.push({
      name: "MCP",
      ok: mcpSummary.connected > 0,
      tone:
        mcpSummary.configured === 0
          ? "muted"
          : mcpSummary.failed > 0
            ? "warn"
            : mcpSummary.connected > 0
              ? "ok"
              : "muted",
      detail:
        mcpSummary.configured === 0
          ? "(0)"
          : `(${mcpSummary.connected}/${mcpSummary.enabled} · ${mcpSummary.tools} Tools)`,
    });
    // Media: Vision/TTS/Video-Backends, ffmpeg und Clipboard-Paste auf einen Blick.
    const mediaBackends = [
      pickImageProvider(config) ? "img" : null,
      pickTtsProvider(config) ? "tts" : null,
      pickVideoProvider(config) ? "vid" : null,
    ]
      .filter(Boolean)
      .join("/");
    entries.push({
      name: "Media",
      ok: Boolean(mediaBackends),
      tone: mediaBackends ? "ok" : "muted",
      detail: `${mediaBackends || "nur Text"}${ffmpegAvailable() ? " · ffmpeg" : ""}${
        process.platform === "win32" ? " · clip" : ""
      }`,
    });
    if (activeTab.engine) {
      const harness = detectedHarnesses().find((entry) => entry.id === activeTab.engine);
      entries.push({ name: "Engine", ok: true, detail: harness?.name ?? activeTab.engine });
    }
    return entries;
  };

  const refreshContextServices = (): void => {
    if (exiting) return;
    screen.setServices([...services, ...contextServiceEntries()]);
  };

  // ── Task-Liste (updatePlan / Stream-Erkennung) in der Sidebar ──────
  const planHideTimers = new Map<number, NodeJS.Timeout>();

  const syncTaskUi = (): void => {
    if (!screen || !activeTab) return;
    screen.setTasks(activeTab.plan?.tasks ?? []);
    screen.scheduleRender();
  };

  /**
   * Setzt den Plan eines Tabs. Ein fertiger Plan bleibt 8 Sekunden als
   * „✓ n/n erledigt“ sichtbar und klappt dann sauber ein.
   */
  const applyPlan = (tab: ChatTab, plan: PlanState | null): void => {
    tab.plan = plan;
    const existing = planHideTimers.get(tab.id);
    if (existing) {
      clearTimeout(existing);
      planHideTimers.delete(tab.id);
    }
    if (plan?.finishedAt) {
      const finishedAt = plan.finishedAt;
      const timer = setTimeout(() => {
        planHideTimers.delete(tab.id);
        if (tab.plan?.finishedAt === finishedAt) {
          tab.plan = null;
          if (tab === activeTab) syncTaskUi();
        }
      }, 8000);
      timer.unref?.();
      planHideTimers.set(tab.id, timer);
    }
    if (tab === activeTab) syncTaskUi();
  };

  // ── Sub-Agent-Anzeige (Chat-Karten + Sidebar) ──────────────────────
  const syncSubAgentUi = (): void => {
    if (!screen || !activeTab) return;
    screen.setSubAgents(
      activeTab.subAgents
        .filter((run) => run.status === "running")
        .map((run) => ({ role: run.role, task: taskTitle(run.task), tool: run.tool, startedAt: run.startedAt })),
    );
    screen.scheduleRender();
  };

  /** Spinner in der Sidebar animieren, solange Worker laufen. */
  const ensureSubAgentTicker = (): void => {
    const running = activeTab?.subAgents.some((run) => run.status === "running") ?? false;
    if (running && !subAgentTimer) {
      subAgentTimer = setInterval(() => {
        if (!exiting) screen.scheduleRender();
      }, 150);
    } else if (!running && subAgentTimer) {
      clearInterval(subAgentTimer);
      subAgentTimer = null;
    }
  };

  const subAgentStartLine = (run: SubAgentRun): string =>
    `${brand.amber("┃")} ${brand.amber("▸")} ${brand.white(`Sub-Agent [${run.role}]`)} ${chalk.gray("·")} ${brand.sand(taskTitle(run.task))}`;

  const subAgentEndLine = (run: SubAgentRun, message?: string): string => {
    const seconds = (((run.endedAt ?? Date.now()) - run.startedAt) / 1000).toFixed(1);
    const files =
      run.changedFiles.length > 0
        ? ` · ${run.changedFiles.length} Datei${run.changedFiles.length === 1 ? "" : "en"}`
        : "";
    if (run.status === "done") {
      return `${brand.amber("┃")} ${chalk.green("✓")} ${brand.white(`Sub-Agent [${run.role}] abgeschlossen`)} ${chalk.gray(`· ${seconds}s · ${run.toolCalls} Tools${files}`)}`;
    }
    if (run.status === "aborted") {
      return `${brand.amber("┃")} ${chalk.gray("▪")} ${brand.white(`Sub-Agent [${run.role}] abgebrochen`)} ${chalk.gray(`· ${seconds}s`)}`;
    }
    return `${brand.amber("┃")} ${brand.coral("✗")} ${brand.white(`Sub-Agent [${run.role}] fehlgeschlagen`)} ${chalk.gray(`· ${message ?? "Fehler"}`)}`;
  };

  const handleSubAgentEvent = (tab: ChatTab, event: SubAgentEvent): void => {
    if (event.type === "start") {
      tab.subAgents.push(event.run);
      if (tab === activeTab) tab.recorder.line(subAgentStartLine(event.run));
    } else if (event.type === "tool") {
      const run = tab.subAgents.find((entry) => entry.id === event.id);
      if (run) run.tool = event.tool;
    } else if (event.type === "tool-end") {
      const run = tab.subAgents.find((entry) => entry.id === event.id);
      if (run) run.tool = null;
    } else {
      const index = tab.subAgents.findIndex((entry) => entry.id === event.run.id);
      if (index >= 0) tab.subAgents[index] = event.run;
      else tab.subAgents.push(event.run);
      if (tab === activeTab) {
        tab.recorder.line(subAgentEndLine(event.run, event.type === "error" ? event.message : undefined));
        tab.recorder.line("");
      }
    }
    if (tab === activeTab) {
      syncSubAgentUi();
      ensureSubAgentTicker();
    }
  };

  /** /subagent: manueller Worker mit demselben Runner wie das Tool. */
  const startManualSubAgent = async (role: SubAgentRole, task: string): Promise<void> => {
    const tab = activeTab;
    const id = ++subAgentCounter;
    const result = await subAgentGate.run(() =>
      runSubAgent({
        id,
        role,
        task,
        model: activeModel,
        cwd,
        runtime: tab.runtime,
        mcpTools: mcpManager.getTools(),
        signal: tab.controller?.signal,
        contextWindow: config.provider === "ollama" ? 8192 : contextLimit(config.provider, config.model),
        maxRetries: config.provider === "ollama" ? 0 : undefined,
        onEvent: (event) => handleSubAgentEvent(tab, event),
      }),
    );
    if (tab !== activeTab) return;
    recorder.line(
      result.ok
        ? kot(`Sub-Agent [${role}] fertig · ${(result.durationMs / 1000).toFixed(1)}s`)
        : fail(`Sub-Agent [${role}] ${result.aborted ? "abgebrochen" : "fehlgeschlagen"}.`),
    );
    for (const line of result.summary.split("\n").slice(0, 20)) recorder.line(hint(`  ${line}`));
    if (result.changedFiles.length > 0) recorder.line(hint(`  Dateien: ${result.changedFiles.join(", ")}`));
    screen.renderNow();
  };

  // ── Medien: Anhänge, Vorschau & /media-Modal ──────────────────────
  const openExternally = (path: string): void => {
    const [command, args] =
      process.platform === "win32"
        ? ["cmd", ["/c", "start", "", path]]
        : process.platform === "darwin"
          ? ["open", [path]]
          : ["xdg-open", [path]];
    try {
      const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
      child.unref();
    } catch {
      // Kein Öffner verfügbar – der Pfad steht weiter in der Karte.
    }
  };

  const playMedia = (media: MediaAttachment): void => {
    if (media.kind === "audio") {
      void (async () => {
        if (!playAudioFile(media.path)) openExternally(media.path);
      })();
      return;
    }
    openExternally(media.path);
  };

  const mediaMetaText = (media: MediaAttachment): string => {
    const parts = [formatBytes(media.size)];
    if (media.kind !== "image") {
      const probe = probeMedia(media.path);
      if (probe?.width && probe?.height) parts.push(`${probe.width}x${probe.height}`);
      if (probe?.durationSeconds) parts.push(`${probe.durationSeconds.toFixed(1)}s`);
    }
    return parts.join(" · ");
  };

  /** Chat-Karte: optionale ANSI-Vorschau, Metadaten und [Öffnen]/[Abspielen]. */
  const showMediaCard = async (tab: ChatTab, media: MediaAttachment): Promise<void> => {
    const record = tab.recorder;
    if (media.kind === "image") {
      const preview = await imagePreview(media.path, 40, 14);
      if (preview) for (const line of preview.lines) record.line(`  ${line}`);
    }
    if (media.kind === "audio") {
      record.line(`  ${brand.amber("▁▃▆█▄▂▅▇ ▁▃▆█▄▂▅▇ ▁▃▆▄▂")} ${chalk.gray("Wellenform")}`);
    }
    // Video-Thumbnail: ein Keyframe, wenn ffmpeg da ist.
    if (media.kind === "video" && ffmpegAvailable()) {
      const frame = extractVideoFrames(media.path, join(configDir(), "tmp", `thumb-${media.id}`), 1)[0];
      if (frame) {
        const preview = await imagePreview(frame, 36, 10);
        if (preview) for (const line of preview.lines) record.line(`  ${line}`);
      }
    }
    const tag = media.kind === "image" ? "IMG" : media.kind === "audio" ? "AUD" : "VID";
    record.line(
      `  ${brand.amber("▸")} ${brand.white(`${tag} ${media.name}`)} ${chalk.gray(`· ${mediaMetaText(media)}`)}`,
    );
    record.actions(`  ${chalk.gray(media.path)}`, [
      { action: "open-media", ref: media.id, label: "Öffnen" },
      ...(media.kind !== "image"
        ? [
            { action: "play-media" as const, ref: media.id, label: "Abspielen" },
            { action: "open-folder" as const, ref: media.id, label: "Ordner" },
          ]
        : []),
    ]);
    if (tab === activeTab) screen.scheduleRender();
  };

  /** Clipboard: Bild als PNG anhängen, sonst Text/Medien-Pfade einfügen. */
  const pasteFromClipboard = (): void => {
    // Kurz gecacht: schnelle Ctrl+V-Wiederholungen starten nicht jedes Mal PowerShell.
    const { image, text } = readClipboardCached(join(configDir(), "tmp"));
    if (image) {
      attachMedia(image, "clipboard");
      return;
    }
    if (!text) return;
    const extracted = extractMediaPaths(text, { cwd });
    for (const path of extracted.paths) attachMedia(path, "file");
    if (extracted.remaining) insertText(extracted.remaining);
  };

  /** Hängt eine Bild-/Audio-/Video-Datei an die nächste Nachricht an. */
  const attachMedia = (path: string, source: MediaAttachment["source"] = "file"): MediaAttachment | null => {
    const absolute = resolveMediaPath(path, cwd);
    const kind = mediaKindForPath(absolute);
    if (!kind || !existsSync(absolute)) return null;
    const media: MediaAttachment = {
      id: ++attachmentCounter,
      kind,
      path: absolute,
      name: basename(absolute),
      mimeType: mimeTypeForPath(absolute),
      size: mediaSize(absolute),
      source,
      createdAt: Date.now(),
    };
    attachments.push({
      id: media.id,
      kind: "file",
      value: absolute,
      label: mediaLabel(kind, media.name),
      tokens: 0,
      media: { kind, mimeType: media.mimeType, size: media.size, source },
    });
    activeTab.attachments = attachments;
    activeTab.mediaLibrary = [media, ...activeTab.mediaLibrary.filter((entry) => entry.id !== media.id)].slice(0, 100);
    syncContextPills();
    void showMediaCard(activeTab, media);
    return media;
  };

  /** Vom Generator erzeugte Datei in die Tab-Bibliothek übernehmen. */
  const registerGeneratedMedia = (tab: ChatTab, result: GeneratedMedia): MediaAttachment => {
    const media: MediaAttachment = {
      id: ++attachmentCounter,
      kind: result.kind,
      path: result.path,
      name: basename(result.path),
      mimeType: result.mimeType,
      size: mediaSize(result.path),
      source: "generated",
      createdAt: Date.now(),
    };
    tab.mediaLibrary = [media, ...tab.mediaLibrary].slice(0, 100);
    return media;
  };

  const mediaViewSettings = () => ({
    imageProvider: config.media?.imageProvider,
    ttsProvider: config.media?.ttsProvider,
    ttsVoice: config.media?.ttsVoice,
    videoProvider: config.media?.videoProvider,
    outputDir: mediaOutputDir(config, cwd),
  });

  const openMediaView = (): void => {
    mediaView = createMediaViewState();
    screen.setOverlay((width) =>
      mediaView
        ? renderMediaBox({
            entries: activeTab.mediaLibrary,
            settings: mediaViewSettings(),
            state: mediaView,
            width,
            height: term.size().rows,
          })
        : [],
    );
    screen.renderNow();
  };

  const closeMediaView = (): void => {
    mediaView = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  /** Provider/Stimme im /media-Modal durchschalten und sofort speichern. */
  const cycleMediaSetting = (setting: MediaSettingKey, delta: number): void => {
    const media = { ...(config.media ?? {}) };
    if (setting === "ttsVoice") {
      const voices = ["alloy", "ash", "echo", "fable", "nova", "onyx", "shimmer"];
      const current = Math.max(0, voices.indexOf(media.ttsVoice ?? "alloy"));
      media.ttsVoice = voices[(current + delta + voices.length) % voices.length];
    } else {
      const values: Array<ProviderName | undefined> = [undefined, ...PROVIDERS];
      const current = Math.max(0, values.indexOf(media[setting]));
      const next = values[(current + delta + values.length) % values.length];
      if (next) media[setting] = next;
      else delete media[setting];
    }
    config = { ...config, media };
    saveConfig(config);
    if (mediaView) mediaView.status = `${setting}: ${media[setting] ?? "auto"}`;
  };

  /** /image, /audio und /video teilen sich den Weg über die Tab-Runtime. */
  const runMediaGeneration = async (kind: MediaKind, prompt: string): Promise<void> => {
    const runtime = activeTab.runtime;
    recorder.line(hint(`  ▸ ${kind === "image" ? "Bild" : kind === "audio" ? "Audio" : "Video"} wird erzeugt …`));
    screen.renderNow();
    try {
      const result =
        kind === "image"
          ? await runtime.generateImage?.({ prompt })
          : kind === "audio"
            ? await runtime.generateAudio?.({ text: prompt })
            : await runtime.generateVideo?.({ prompt });
      if (!result) recorder.line(fail("Media-Generierung ist in diesem Modus nicht verfügbar."));
    } catch (error) {
      recorder.line(fail(`Fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`));
    }
    screen.renderNow();
  };

  const handleMediaViewKey = (key: Key): void => {
    if (!mediaView) return;
    const action = handleMediaKey(mediaView, key, activeTab.mediaLibrary);
    switch (action.type) {
      case "close":
        closeMediaView();
        return;
      case "open": {
        const media = activeTab.mediaLibrary.find((entry) => entry.id === action.id);
        if (media) openExternally(media.path);
        break;
      }
      case "play": {
        const media = activeTab.mediaLibrary.find((entry) => entry.id === action.id);
        if (media) playMedia(media);
        break;
      }
      case "remove":
        activeTab.mediaLibrary = activeTab.mediaLibrary.filter((entry) => entry.id !== action.id);
        mediaView.index = Math.max(0, mediaView.index - 1);
        break;
      case "cycle":
        cycleMediaSetting(action.setting, action.delta);
        break;
    }
    screen.renderNow();
  };

  const openSoulView = (): void => {
    // Beim ersten Aufruf sicherstellen, dass die globale Seele da ist.
    ensureGlobalSoul();
    soulView = { scroll: 0, status: null };
    screen.setOverlay((width) =>
      soulView ? renderSoulBox(loadSouls(cwd), soulView, width, term.size().rows) : [],
    );
    screen.renderNow();
  };

  const closeSoulView = (): void => {
    soulView = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  /** Lokale SOUL.md im Projekt-Root anlegen (ergänzt/überschreibt die globale). */
  const createLocalSoul = (): void => {
    const path = localSoulPath();
    if (existsSync(path)) {
      if (soulView) soulView.status = "Lokale SOUL.md existiert bereits – [o] öffnet sie.";
      return;
    }
    try {
      writeFileSync(
        path,
        `# SOUL.md – lokal

Ergänzt die globale Seele aus ~/.openkot/SOUL.md.
Bei Konflikten gilt diese Datei.

## Projekt-spezifisch
- …
`,
        "utf8",
      );
      if (soulView) soulView.status = "Lokale SOUL.md angelegt – [o] öffnet sie im Editor.";
      refreshContextServices();
    } catch (error) {
      if (soulView) soulView.status = `Konnte nicht anlegen: ${describeAgentError(error)}`;
    }
  };

  /** Öffnet eine Datei im Standard-Editor (code / notepad / $EDITOR). */
  const openPathInEditor = async (target: string): Promise<void> => {
    await screen.withSuspended(async () => {
      const envEditor = process.env.VISUAL ?? process.env.EDITOR;
      const candidates: Array<[string, string[]]> = envEditor
        ? [[envEditor, [target]]]
        : process.platform === "win32"
          ? [
              ["code", ["--wait", target]],
              ["notepad", [target]],
            ]
          : [
              ["code", ["--wait", target]],
              ["nano", [target]],
            ];
      for (const [command, args] of candidates) {
        const result = spawnSync(command, args, { stdio: "inherit", interactive: true });
        if (result.error && (result.error as NodeJS.ErrnoException).code === "ENOENT") continue;
        break;
      }
    });
  };

  /** Öffnet die Seele im Editor und lädt danach neu. */
  const editSoul = async (): Promise<void> => {
    const local = localSoulPath();
    const target = existsSync(local) ? local : ensureGlobalSoul();
    await openPathInEditor(target);
    refreshContextServices();
    if (soulView) soulView.status = `Neu geladen: ${target}`;
    screen.renderNow();
  };

  const handleSoulKey = async (key: Key): Promise<void> => {
    if (!soulView) return;
    switch (key.name) {
      case "escape":
      case "ctrl-c":
        closeSoulView();
        return;
      case "up":
        soulView.scroll = Math.max(0, soulView.scroll - 1);
        break;
      case "down":
        soulView.scroll++;
        break;
      case "page-up":
        soulView.scroll = Math.max(0, soulView.scroll - 8);
        break;
      case "page-down":
        soulView.scroll += 8;
        break;
      case "char": {
        const text = (key.text ?? "").toLowerCase();
        if (text === "o") {
          await editSoul();
          return;
        }
        if (text === "l") createLocalSoul();
        else if (text === "r") {
          soulView.status = "SOUL.md neu geladen.";
          refreshContextServices();
        } else return;
        break;
      }
      default:
        return;
    }
    screen.renderNow();
  };

  // ── /memory: Langzeitgedächtnis verwalten ───────────────────────────
  const memoryPaths = (): { global: string; project: string | null } => {
    const mode = memoryScopeMode(config);
    const project = projectMemoryPath(cwd);
    return {
      global: mode === "project-only" ? "" : globalMemoryPath(),
      project: mode === "global-only" ? null : existsSync(project) ? project : projectMemoryPath(cwd),
    };
  };

  /** Aktuelle Memory-Einträge nach Scope-Modus (project-only blendet global aus). */
  const currentMemoryEntries = () => memoryEntries(cwd, undefined, memoryScopeMode(config));

  const openMemoryView = (): void => {
    // project-only isoliert komplett: globale MEMORY.md wird nicht angelegt/gelesen.
    if (memoryScopeMode(config) !== "project-only") ensureGlobalMemory();
    memoryView = { index: 0, mode: "list", draft: "", draftScope: "global", status: null };
    screen.setOverlay((width) =>
      memoryView ? renderMemoryBox(currentMemoryEntries(), memoryPaths(), memoryView, width, term.size().rows) : [],
    );
    screen.renderNow();
  };

  const closeMemoryView = (): void => {
    memoryView = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  const handleMemoryKey = async (key: Key): Promise<void> => {
    if (!memoryView) return;
    const entries = currentMemoryEntries();

    if (memoryView.mode === "add") {
      switch (key.name) {
        case "escape":
          memoryView.mode = "list";
          memoryView.draft = "";
          break;
        case "tab":
          memoryView.draftScope = memoryView.draftScope === "global" ? "project" : "global";
          break;
        case "enter": {
          const fact = memoryView.draft.trim();
          if (fact) {
            const result = addMemory(fact, memoryView.draftScope, cwd, undefined, memoryScopeMode(config));
            memoryView.status = result.ok
              ? `✓ Gemerkt (${memoryView.draftScope === "global" ? "global" : "projekt"}): ${fact}`
              : "Konnte MEMORY.md nicht schreiben.";
            refreshContextServices();
          }
          memoryView.mode = "list";
          memoryView.draft = "";
          break;
        }
        case "char":
          memoryView.draft += key.text ?? "";
          break;
        case "paste":
          memoryView.draft += (key.text ?? "").replace(/\r\n|\r|\n/g, " ");
          break;
        case "backspace":
          memoryView.draft = memoryView.draft.slice(0, -1);
          break;
        case "ctrl-u":
          memoryView.draft = "";
          break;
        default:
          return;
      }
      screen.renderNow();
      return;
    }

    switch (key.name) {
      case "escape":
      case "ctrl-c":
        closeMemoryView();
        return;
      case "up":
        memoryView.index = Math.max(0, memoryView.index - 1);
        break;
      case "down":
        memoryView.index = Math.min(Math.max(0, entries.length - 1), memoryView.index + 1);
        break;
      case "char": {
        const text = (key.text ?? "").toLowerCase();
        if (text === "a") {
          memoryView.mode = "add";
          memoryView.draft = "";
          memoryView.status = null;
        } else if (text === "d") {
          const entry = entries[memoryView.index];
          if (entry) {
            const result = removeMemory(entry.fact, entry.scope, cwd, undefined, memoryScopeMode(config));
            memoryView.status = result.removed ? `✓ Vergessen: ${entry.fact}` : "Eintrag nicht gefunden.";
            memoryView.index = Math.max(0, Math.min(memoryView.index, entries.length - 2));
            refreshContextServices();
          }
        } else if (text === "o") {
          const paths = memoryPaths();
          const target = entries[memoryView.index]?.source ?? paths.project ?? paths.global;
          if (!target) return;
          await openPathInEditor(target);
          memoryView.status = `Neu geladen: ${target}`;
          refreshContextServices();
        } else return;
        break;
      }
      default:
        return;
    }
    screen.renderNow();
  };

  // ── /context: CONTEXT.md ansehen, syncen, zurücksetzen ─────────────
  const contextLocation = () => resolveContextLocation(cwd);
  const contextDisplayPath = (): string => displayContextPath(contextLocation(), cwd);

  const openContextView = (): void => {
    ensureContextFile(contextLocation());
    contextView = { scroll: 0, status: null, syncing: false };
    screen.setOverlay((width) =>
      contextView
        ? renderContextBox(readContextFile(contextLocation()), contextDisplayPath(), contextView, width, term.size().rows)
        : [],
    );
    screen.renderNow();
  };

  const closeContextView = (): void => {
    contextView = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  const refreshContextUi = (): void => {
    syncContextNotice();
    refreshContextServices();
    screen.scheduleRender();
  };

  /** /context sync: aktuellen Chat sofort ins Handoff übernehmen. */
  const syncContextNow = async (): Promise<void> => {
    if (!contextView || contextView.syncing) return;
    const messages = [...session.history];
    if (messages.length === 0) {
      contextView.status = "Der Chat ist noch leer – nichts zu übernehmen.";
      screen.renderNow();
      return;
    }
    contextView.syncing = true;
    contextView.status = null;
    screen.renderNow();
    try {
      const result = await syncContextFromChat({ model: activeModel, messages, cwd });
      contextView.status = result.ok
        ? result.added > 0
          ? `${result.added} Einträge übernommen → ${contextDisplayPath()}`
          : "Schon aktuell – keine neuen Einträge."
        : `Nichts übernommen: ${result.reason ?? "leer"}`;
      if (result.ok) activeTab.contextSyncIndex = session.history.length;
    } catch (error) {
      contextView.status = `Fehlgeschlagen: ${describeAgentError(error)}`;
    } finally {
      if (contextView) contextView.syncing = false;
      refreshContextUi();
      screen.renderNow();
    }
  };

  const resetContextNow = (): void => {
    resetContextFile(contextLocation());
    if (contextView) contextView.status = "CONTEXT.md auf die leere Vorlage zurückgesetzt.";
    refreshContextUi();
    screen.renderNow();
  };

  const editContextFile = async (): Promise<void> => {
    ensureContextFile(contextLocation());
    await openPathInEditor(contextLocation().path);
    if (contextView) {
      contextView.status = `Neu geladen: ${contextDisplayPath()}`;
      refreshContextUi();
      screen.renderNow();
    }
  };

  const handleContextKey = async (key: Key): Promise<void> => {
    if (!contextView) return;
    switch (key.name) {
      case "escape":
      case "ctrl-c":
        closeContextView();
        return;
      case "up":
        contextView.scroll = Math.max(0, contextView.scroll - 1);
        break;
      case "down":
        contextView.scroll += 1;
        break;
      case "page-up":
        contextView.scroll = Math.max(0, contextView.scroll - 10);
        break;
      case "page-down":
        contextView.scroll += 10;
        break;
      case "char": {
        const text = (key.text ?? "").toLowerCase();
        if (text === "e") {
          await editContextFile();
          return;
        }
        if (text === "u") {
          await syncContextNow();
          return;
        }
        if (text === "r") {
          resetContextNow();
          return;
        }
        if (text === "i") {
          ensureContextFile(contextLocation());
          contextView.status = "Initial-Vorlage liegt bereit.";
          refreshContextUi();
          break;
        }
        return;
      }
      default:
        return;
    }
    screen.renderNow();
  };

  /**
   * Hintergrund-Handoff: fasst den Tab-Verlauf in CONTEXT.md zusammen – nur
   * wenn seit dem letzten Sync neue Messages/Tool-Calls dazugekommen sind.
   */
  const maybeSyncContext = (tab: ChatTab, reason: string): void => {
    if (tab.contextSyncing) return;
    const messageCount = tab.session.history.length;
    if (messageCount < 2 || messageCount <= tab.contextSyncIndex) return;
    tab.contextSyncing = true;
    const snapshot = [...tab.session.history];
    void syncContextFromChat({ model: activeModel, messages: snapshot, cwd: tab.cwd })
      .then((result) => {
        if (!result.ok) return;
        tab.contextSyncIndex = Math.max(tab.contextSyncIndex, snapshot.length);
        if (tab === activeTab && result.added > 0) {
          recorder.line(hint(`  ▸ CONTEXT.md aktualisiert · ${result.added} Einträge (${reason})`));
          refreshContextUi();
          screen.renderNow();
        }
      })
      .catch(() => {
        // Handoff-Sync ist Komfort – niemals den Chat stören.
      })
      .finally(() => {
        tab.contextSyncing = false;
      });
  };

  // ── /mcp: MCP-Hub (Server, Presets, Tools) ──────────────────────────
  const openMcpHub = (): void => {
    mcpView = createMcpViewState();
    screen.setOverlay((width) =>
      mcpView
        ? renderMcpHub({
            servers: mcpManager.getStates(),
            summary: mcpManager.summary(),
            sources: mcpManager.sources,
            errors: mcpManager.errors,
            state: mcpView,
            width,
            height: term.size().rows,
          })
        : [],
    );
    screen.renderNow();
  };

  const closeMcpHub = (): void => {
    mcpView = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  /** Sidebar/DIENSTE und ein offenes Hub-Modal aktuell halten. */
  const refreshMcpUi = (): void => {
    if (exiting || !screen) return;
    screen.setServices([...services, ...contextServiceEntries()]);
    if (mcpView) screen.scheduleRender();
  };

  const handleMcpViewKey = async (key: Key): Promise<void> => {
    if (!mcpView) return;
    const action = handleMcpKey(mcpView, key, mcpManager.getStates());
    if (action.type === "none") {
      screen.renderNow();
      return;
    }
    if (action.type === "close") {
      closeMcpHub();
      return;
    }
    // Während eines Turns keine Server trennen/neu verbinden.
    if (busy) {
      mcpView.status = "Antwort läuft – MCP-Aktionen erst danach.";
      screen.renderNow();
      return;
    }

    switch (action.type) {
      case "toggle": {
        const state = mcpManager.getState(action.name);
        if (!state) break;
        const wasEnabled = state.config.enabled;
        mcpView.status = `${action.name} wird ${wasEnabled ? "deaktiviert" : "aktiviert"} …`;
        screen.renderNow();
        const ok = await mcpManager.setEnabled(action.name, !wasEnabled);
        mcpView.status = ok
          ? `${action.name}: ${wasEnabled ? "deaktiviert" : "aktiv"}.`
          : "Konnte mcp.json nicht schreiben.";
        break;
      }
      case "reconnect":
        mcpView.status = `Verbinde ${action.name} neu …`;
        screen.renderNow();
        await mcpManager.reconnect(action.name);
        mcpView.status = `${action.name}: ${mcpManager.getState(action.name)?.status ?? "unbekannt"}.`;
        break;
      case "delete": {
        const ok = await mcpManager.removeServer(action.name);
        mcpView.status = ok ? `${action.name} aus der Config entfernt.` : "Löschen fehlgeschlagen.";
        mcpView.index = Math.max(0, mcpView.index - 1);
        break;
      }
      case "edit-config": {
        const path = action.name ? mcpManager.getState(action.name)?.config.source : undefined;
        await openPathInEditor(path ?? globalMcpConfigPath());
        await mcpManager.reload();
        mcpView.status = "mcp.json neu geladen.";
        break;
      }
      case "connect-blender":
      case "add-preset": {
        const preset = action.type === "add-preset" ? findPreset(action.presetId) : findPreset("blender");
        if (!preset) break;
        // Blender braucht uvx: PATH plus übliche Installationsorte prüfen.
        if (preset.id === "blender") {
          const uvx = findUvxBinary();
          if (!uvx) {
            mcpView.status =
              "uvx nicht gefunden – installiere uv (https://docs.astral.sh/uv/) oder nutze einen Custom-Server mit eigenem Befehl.";
            break;
          }
          mcpView.status = `Verbinde Blender MCP über ${uvx} …`;
          screen.renderNow();
          const result = await mcpManager.configureServer({
            name: "blender",
            command: uvx,
            args: ["blender-mcp"],
            autoApprove: false,
          });
          mcpView.status = result.ok
            ? `Blender verbunden · ${result.tools.length} Tools geladen.`
            : `Blender fehlgeschlagen: ${result.message}`;
          break;
        }
        mcpView.status = `Füge ${preset.label} hinzu …`;
        screen.renderNow();
        const name = await mcpManager.addPreset(preset);
        mcpView.status = name ? `${name} angelegt – verbindet im Hintergrund …` : "Konnte mcp.json nicht schreiben.";
        break;
      }
      case "add-custom": {
        const name = await mcpManager.addCustom(action.draft);
        mcpView.status = name
          ? `${name} angelegt – verbindet im Hintergrund …`
          : "Ungültig: name command [args…] oder name https://host/mcp";
        if (name) mcpView.mode = "list";
        break;
      }
    }
    if (!mcpView) return;
    mcpView.index = Math.min(mcpView.index, Math.max(0, mcpManager.getStates().length - 1));
    screen.renderNow();
  };

  // ── /diff: schwebender Unified-Diff der Arbeitskopie ───────────────

  const renderCommitBox = (view: NonNullable<typeof commitView>, width: number): string[] => {
    const boxWidth = Math.min(Math.max(60, width - 8), 100);
    const inner = boxWidth - 2;
    const rows = [];
    rows.push(padAnsi(chalk.gray(" Commit-Message (Conventional Commit):"), inner));
    const msgLine = view.editing ? view.draft + "▌" : view.message;
    rows.push(padAnsi(" " + brand.white(truncateAnsi(msgLine, inner - 2)), inner));
    rows.push(padAnsi(brand.hairline("─".repeat(inner)), inner));
    rows.push(padAnsi(chalk.gray(" Betroffene Dateien:"), inner));
    const maxFiles = 8;
    const files = view.files.slice(0, maxFiles);
    for (const file of files) {
      const line = "  " + brand.sand(file.status.padEnd(2)) + " " + brand.white(truncateAnsi(file.path, inner - 10)) + " " + chalk.green("+" + file.added) + " " + brand.coral("-" + file.removed);
      rows.push(padAnsi(truncateAnsi(line, inner), inner));
    }
    if (view.files.length === 0) rows.push(padAnsi(chalk.gray("  (keine Änderungen gefunden)"), inner));
    if (view.files.length > maxFiles) rows.push(padAnsi(chalk.gray("  +" + (view.files.length - maxFiles) + " weitere"), inner));
    rows.push(padAnsi(brand.hairline("─".repeat(inner)), inner));
    if (view.busy) rows.push(padAnsi(brand.amber("  Arbeite..."), inner));
    else if (view.editing) rows.push(padAnsi(chalk.gray(" Enter: übernehmen  Esc: abbrechen"), inner));
    else rows.push(padAnsi(chalk.gray(" [Enter] Commit  [P] Commit+Push  [E] Bearbeiten  [Esc] Abbrechen"), inner));
    if (view.status) rows.push(padAnsi(brand.sand(" " + truncateAnsi(view.status, inner - 2)), inner));
    return renderBox(" COMMIT ", rows, boxWidth);
  };

  const closeCommitView = (): void => {
    commitView = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  const generateCommitMessage = async (files: FileChange[]): Promise<string> => {
    const diff = (() => { try { return gitOutput(["diff", "--staged"], cwd); } catch { return ""; } })() || workingDiff(cwd);
    const prompt = [
      "Erzeuge genau EINE prägnante Conventional-Commit-Message (feat/fix/refactor/docs/chore/test/build/ci).",
      "Nur die Message in einer Zeile, keine Erklärungen, keine Backticks.",
      "Dateien:",
      files.map((f) => f.status + " " + f.path + " (+" + f.added + "/-" + f.removed + ")").join("\n"),
      "Diff:",
      diff.slice(0, 12000),
    ].join("\n\n");
    try {
      const result = await runAgentTurn({
        model: activeModel,
        system: baseSystemPrompt(cwd, { memoryMode: memoryScopeMode(config) }),
        messages: [{ role: "user", content: prompt }],
        tools: {},
        maxSteps: 1,
      });
      return extractCommitMessage(result.text) ?? "chore: update";
    } catch {
      return "chore: update";
    }
  };

  const openCommitView = async (): Promise<void> => {
    if (!isInsideGitRepo(cwd)) {
      recorder.line(hint("Kein Git-Repo - /commit braucht eins."));
      screen.renderNow();
      return;
    }
    const files = changedFiles(cwd);
    if (files.length === 0) {
      recorder.line(hint("Keine Änderungen - nichts zu committen."));
      screen.renderNow();
      return;
    }
    commitView = { message: "chore: update", files, status: "Erzeuge Commit-Message...", editing: false, draft: "", busy: true, pushAfter: false };
    screen.setOverlay((width) => (commitView ? renderCommitBox(commitView, width) : []));
    screen.renderNow();
    const message = await generateCommitMessage(files);
    if (!commitView) return;
    commitView.message = message;
    commitView.busy = false;
    commitView.status = null;
    screen.renderNow();
  };

  const executeCommit = async (pushAfter: boolean): Promise<void> => {
    if (!commitView || commitView.busy) return;
    commitView.busy = true;
    commitView.status = pushAfter ? "Committe und pushe..." : "Committe...";
    screen.renderNow();
    const message = commitView.message.trim();
    if (!message) { commitView.busy = false; commitView.status = "Leere Commit-Message."; screen.renderNow(); return; }
    // Stage all tracked/untracked changes if nothing staged? Keep simple: stage all.
    const staged = (() => { try { return gitOutput(["diff", "--staged", "--name-only"], cwd).trim(); } catch { return ""; } })();
    if (!staged) {
      const add = runGit(["add", "-A"], cwd);
      if (!add.ok) { commitView.busy = false; commitView.status = "git add fehlgeschlagen: " + add.output; screen.renderNow(); return; }
    }
    const commitRes = runGit(["commit", "-m", message], cwd);
    if (!commitRes.ok) { commitView.busy = false; commitView.status = "Commit fehlgeschlagen: " + commitRes.output; screen.renderNow(); return; }
    if (pushAfter) {
      const pushRes = pushCurrentBranch(cwd);
      if (!pushRes.ok) { commitView.busy = false; commitView.status = "Commit ok, Push fehlgeschlagen: " + pushRes.output; refreshChanges(); screen.renderNow(); return; }
      commitView.status = "Commit + Push erledigt.";
    } else {
      commitView.status = "Commit erledigt.";
    }
    refreshChanges();
    // kurz anzeigen, dann schließen
    screen.renderNow();
    setTimeout(() => {
      if (commitView && commitView.status && /erledigt/.test(commitView.status)) closeCommitView();
    }, 700);
  };

  const handleCommitKey = async (key: Key): Promise<void> => {
    if (!commitView) return;
    if (commitView.busy) {
      if (key.name === "escape" || key.name === "ctrl-c") closeCommitView();
      return;
    }
    if (commitView.editing) {
      if (key.name === "escape") { commitView.editing = false; commitView.draft = ""; screen.renderNow(); return; }
      if (key.name === "enter") { commitView.message = commitView.draft.trim() || commitView.message; commitView.editing = false; commitView.draft = ""; screen.renderNow(); return; }
      if (key.name === "backspace") { commitView.draft = commitView.draft.slice(0, -1); screen.renderNow(); return; }
      if (key.name === "char" && key.text) { commitView.draft += key.text; screen.renderNow(); return; }
      if (key.name === "char" && key.text === " ") { commitView.draft += " "; screen.renderNow(); return; }
      return;
    }
    const text = (key.text ?? "").toLowerCase();
    if (key.name === "escape" || key.name === "ctrl-c") { closeCommitView(); return; }
    if (key.name === "enter") { await executeCommit(false); return; }
    if (text === "p") { await executeCommit(true); return; }
    if (text === "e") { commitView.editing = true; commitView.draft = commitView.message; screen.renderNow(); return; }
  };

  const openDiffView = (): void => {
    if (!isInsideGitRepo(cwd)) {
      recorder.line(hint("Kein Git-Repo - /diff braucht eins."));
      screen.renderNow();
      return;
    }
    const files = buildDiffEntries();
    const selected = files[0];
    const diff = selected ? diffForFile(selected.path, cwd, selected.unstaged ? false : selected.staged) : workingDiff(cwd);
    diffView = createDiffView(files, diff, activeTab.branch ?? "Arbeitskopie", 0);
    screen.setOverlay((width) => (diffView ? renderDiffView(diffView, width, term.size().rows) : []));
    screen.renderNow();
  };

  const closeDiffView = (): void => {
    diffView = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  const buildDiffEntries = (): DiffFileEntry[] => {
    const statuses = fileStageStatuses(cwd);
    const changes = changedFiles(cwd);
    const byPath = new Map(changes.map((change) => [change.path, change]));
    return statuses.map((status) => {
      const change = byPath.get(status.path);
      return {
        path: status.path,
        status: status.status,
        added: change?.added ?? 0,
        removed: change?.removed ?? 0,
        staged: status.staged,
        unstaged: status.unstaged,
        untracked: status.untracked,
      };
    });
  };

  const refreshDiffView = (keepPath?: string): void => {
    if (!diffView) return;
    const previousPath = keepPath ?? diffView.files[diffView.index]?.path;
    const files = buildDiffEntries();
    diffView.files = files;
    if (files.length === 0) {
      diffView.index = 0;
      setDiffContent(diffView, "(keine Änderungen)");
      diffView.status = "Keine offenen Änderungen.";
      return;
    }
    const nextIndex = previousPath ? Math.max(0, files.findIndex((file) => file.path === previousPath)) : diffView.index;
    diffView.index = Math.min(nextIndex === -1 ? 0 : nextIndex, files.length - 1);
    const file = diffView.files[diffView.index];
    const stagedOnly = file.staged && !file.unstaged;
    setDiffContent(diffView, diffForFile(file.path, cwd, stagedOnly), activeTab.branch ?? "Arbeitskopie");
  };

  const handleDiffKey = (key: Key): void => {
    if (!diffView) return;
    const height = term.size().rows;

    if (diffView.confirmDiscard) {
      const text = (key.text ?? "").toLowerCase();
      if (text === "j" || text === "y") {
        const file = diffView.files[diffView.index];
        if (file) {
          const result = discardFile(file.path, cwd, file.untracked);
          diffView.status = result.ok ? "Änderungen verworfen: " + file.path : "Verwerfen fehlgeschlagen: " + result.output;
          refreshChanges();
          refreshDiffView(file.path);
        }
        diffView.confirmDiscard = false;
        screen.renderNow();
        return;
      }
      if (text === "n" || key.name === "escape" || key.name === "ctrl-c") {
        diffView.confirmDiscard = false;
        diffView.status = "Verwerfen abgebrochen.";
        screen.renderNow();
        return;
      }
      return;
    }

    switch (key.name) {
      case "escape":
      case "ctrl-c":
        closeDiffView();
        return;
      case "up": {
        if (diffView.files.length === 0) return;
        diffView.index = Math.max(0, diffView.index - 1);
        refreshDiffView();
        break;
      }
      case "down": {
        if (diffView.files.length === 0) return;
        diffView.index = Math.min(diffView.files.length - 1, diffView.index + 1);
        refreshDiffView();
        break;
      }
      case "page-up":
        scrollDiffView(diffView, -diffVisibleRows(diffView, height).budget, height);
        break;
      case "page-down":
        scrollDiffView(diffView, diffVisibleRows(diffView, height).budget, height);
        break;
      case "char": {
        const text = (key.text ?? "").toLowerCase();
        if (text === "s") {
          const file = diffView.files[diffView.index];
          if (!file) return;
          const result = file.staged && !file.unstaged ? unstageFile(file.path, cwd) : stageFile(file.path, cwd);
          diffView.status = result.ok ? (file.staged && !file.unstaged ? "Unstaged: " : "Staged: ") + file.path : result.output;
          refreshChanges();
          refreshDiffView(file.path);
          break;
        }
        if (text === "x") {
          if (diffView.files[diffView.index]) {
            diffView.confirmDiscard = true;
            diffView.status = null;
          }
          break;
        }
        if (text === "c") {
          closeDiffView();
          void openCommitView();
          return;
        }
        if (text === "r") {
          refreshDiffView();
          diffView.status = "Diff aktualisiert.";
          break;
        }
        return;
      }
      default:
        return;
    }
    screen.renderNow();
  };

  // ── /harnesses: Abo-CLIs als Engine wählen ─────────────────────────
  const openHarnessView = (): void => {
    detectedHarnesses(true);
    harnessView = { index: 0, status: null };
    screen.setOverlay((width) =>
      harnessView ? renderHarnessBox(detectedHarnesses(), activeTab.engine, harnessView, width) : [],
    );
    screen.renderNow();
  };

  const closeHarnessView = (): void => {
    harnessView = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  const handleHarnessKey = (key: Key): void => {
    if (!harnessView) return;
    const all = detectedHarnesses();
    const count = all.length + 1; // openKot zuerst
    switch (key.name) {
      case "escape":
      case "ctrl-c":
        closeHarnessView();
        return;
      case "up":
        harnessView.index = (harnessView.index - 1 + count) % count;
        break;
      case "down":
        harnessView.index = (harnessView.index + 1) % count;
        break;
      case "enter": {
        if (harnessView.index === 0) {
          activeTab.engine = null;
          harnessView.status = "Engine: openKot (eingebaut).";
        } else {
          const harness = all[harnessView.index - 1];
          if (!harness) return;
          if (!harness.installed) {
            harnessView.status = `${harness.name} ist nicht installiert.`;
            break;
          }
          activeTab.engine = harness.id;
          harnessView.status = `Engine: ${harness.name} – nächste Prompts laufen darüber.`;
        }
        refreshContextServices();
        break;
      }
      default:
        return;
    }
    screen.renderNow();
  };

  // ── /pr: Commit, Push & Pull Request ───────────────────────────────
  const threadText = (): string => {
    const lines: string[] = [];
    for (const message of session.history.slice(-12)) {
      const content = typeof message.content === "string" ? message.content : JSON.stringify(message.content);
      lines.push(`${message.role}: ${content}`);
    }
    return lines.join("\n").slice(0, 8000);
  };

  const openShip = async (): Promise<void> => {
    if (shipView) return;
    if (!isInsideGitRepo(cwd)) {
      recorder.line(hint("Kein Git-Repo – /pr braucht eins."));
      screen.renderNow();
      return;
    }
    if (changedFiles(cwd).length === 0) {
      recorder.line(hint("Keine Änderungen – nichts zu committen."));
      screen.renderNow();
      return;
    }
    shipView = createShipView();
    shipController = new AbortController();
    screen.setOverlay((width) => (shipView ? renderShipBox(shipView, width, term.size().rows) : []));
    screen.renderNow();
    slashBusy = true;
    try {
      const plan = await generateShipPlan({
        model: activeModel,
        cwd,
        thread: threadText(),
        signal: shipController.signal,
      });
      if (!shipView) return;
      if (plan) {
        shipView.plan = plan;
        shipView.phase = "preview";
        shipView.status = null;
      } else {
        shipView.phase = "done";
        shipView.status = "Konnte keinen Plan erzeugen – nochmal versuchen?";
      }
    } catch (error) {
      if (shipView) {
        shipView.phase = "done";
        shipView.status = isAbortError(error) ? "Abgebrochen." : `Fehler: ${describeAgentError(error)}`;
      }
    } finally {
      slashBusy = false;
      shipController = null;
      screen.renderNow();
    }
  };

  const closeShip = (): void => {
    shipController?.abort();
    shipController = null;
    shipView = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  const handleShipKey = (key: Key): void => {
    if (!shipView) return;
    if (shipView.phase === "generating" || shipView.phase === "running") {
      if (key.name === "escape" || key.name === "ctrl-c") closeShip();
      return;
    }
    if (key.name === "escape" || key.name === "ctrl-c") {
      closeShip();
      return;
    }
    if (key.name === "char" && (key.text ?? "").toLowerCase() === "c" && shipView.plan) {
      const text = `# ${shipView.plan.title}\n\n${shipView.plan.body}`;
      shipView.status = copyToClipboard(text) ? "PR-Text kopiert." : "Zwischenablage nicht erreichbar.";
      screen.renderNow();
      return;
    }
    if (key.name !== "enter") return;
    if (shipView.phase === "done") {
      closeShip();
      return;
    }
    const plan = shipView.plan;
    if (!plan) {
      closeShip();
      return;
    }
    shipView.phase = "running";
    shipView.status = "Führe git commit, push & PR aus …";
    screen.renderNow();
    const result = executeShip(plan);
    shipView.phase = "done";
    shipView.result = result;
    shipView.status = result.prUrl
      ? `PR erstellt: ${result.prUrl}`
      : result.copied
        ? "gh fehlt – PR-Text liegt in der Zwischenablage."
        : result.steps.some((step) => step.ok)
          ? "Fertig – Details unten."
          : "Fehlgeschlagen – Details unten.";
    refreshChanges();
    screen.renderNow();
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
    if (models !== null) {
      target.opencode.models = models;
      target.opencode.status = "ready";
    } else {
      // CLI nicht installiert: offizieller HTTP-Katalog mit vorhandenem Key.
      const catalog = await fetchOpenCodeModels(sources.token ?? config.providers.opencode?.apiKey);
      if (hub !== target) return;
      target.opencode.models = catalog.models;
      target.opencode.status = catalog.source === "fallback" ? "offline" : "ready";
    }
    screen.scheduleRender();
  };

  /**
   * Free-Tier-Kataloge von Groq/OpenRouter/Google parallel laden – mit Fallback
   * auf gespeicherte Modelle aus /connect. Google braucht keinen Netzaufruf.
   */
  const refreshHubCloud = async (): Promise<void> => {
    if (!hub) return;
    const target = hub;
    const providers: ProviderName[] = ["groq", "openrouter", "google"];
    await Promise.all(
      providers.map(async (provider) => {
        if (!providerPreset(provider)) return;
        const key = apiKeyFor(config, provider);
        if (provider === "google") {
          target.cloud[provider] = {
            status: key ? "ready" : "nokey",
            models: GOOGLE_FREE_MODELS.map((model) => ({ model, label: model, free: true })),
          };
          return;
        }
        if (!key) {
          target.cloud[provider] = { status: "nokey", models: [] };
          return;
        }
        target.cloud[provider] = { status: "loading", models: [] };
        screen.scheduleRender();
        try {
          const models = await fetchCloudModels(provider, key);
          if (hub !== target) return;
          target.cloud[provider] = { status: "ready", models };
        } catch {
          if (hub !== target) return;
          const stored = config.providers[provider]?.models ?? [];
          target.cloud[provider] = {
            status: "offline",
            models: stored.map((model) => ({ model, label: model, free: true })),
          };
        }
      }),
    );
    if (hub === target) screen.scheduleRender();
  };

  /** Smart-Dual: gewähltes Modell in den Planer-/Coder-Slot übernehmen. */
  const assignDualModel = (slot: "planner" | "coder", provider: ProviderName, model: string): void => {
    config =
      slot === "planner"
        ? { ...config, planner: { provider, model } }
        : { ...config, coder: { provider, model } };
    saveConfig(config);
    for (const tab of tabs) applyModeModel(tab);
    recorder.line(kot(`${slot === "planner" ? "Planer" : "Coder"}-Modell: ${provider} · ${model} (Smart-Dual)`));
    screen.renderNow();
  };

  /** Smart-Dual: Slot zurücksetzen – der Modus nutzt wieder das aktive Modell. */
  const clearDualModel = (slot: "planner" | "coder"): void => {
    config = slot === "planner" ? { ...config, planner: undefined } : { ...config, coder: undefined };
    saveConfig(config);
    for (const tab of tabs) applyModeModel(tab);
    recorder.line(kot(`Smart-Dual: ${slot === "planner" ? "Planer" : "Coder"}-Modell zurückgesetzt.`));
    screen.renderNow();
  };

  const openHub = (tab: HubTab = "local", assign?: "planner" | "coder"): void => {
    hub = createHubState(tab, { provider: config.provider, model: config.model });
    if (assign) hub.assign = assign;
    hub.harnesses = detectedHarnesses().map((harness) => ({
      name: harness.name,
      installed: harness.installed,
      description: harness.description,
    }));
    screen.setOverlay((width) => {
      if (hub) hub.viewport = term.size().rows;
      return hub ? renderModelHub(hub, width, config) : [];
    });
    screen.renderNow();
    void refreshHubModels();
    void refreshHubOpenCode();
    void refreshHubCloud();
  };

  /**
   * Live-Test, speichern, sofort im laufenden Chat aktivieren – ohne Neustart.
   * true = aktiviert, false = Verbindung fehlgeschlagen (Grund in lastActivationError).
   */
  const activateModel = async (
    provider: ProviderName,
    model: string,
    overrides?: Partial<CkConfig>,
  ): Promise<boolean> => {
    const nextConfig: CkConfig = {
      ...config,
      ...overrides,
      provider,
      model,
      providers: { ...config.providers, ...(overrides?.providers ?? {}) },
    };
    lastActivationError = null;
    if (hub) {
      hub.status = `Teste ${provider} · ${model} …`;
      screen.scheduleRender();
    }
    try {
      if (provider === "ollama") await prepareOllama(nextConfig, false);
      await testConnection(nextConfig);
      if (provider === "ollama") {
        // Familie/Parameter vom Server lernen – der Optimizer nutzt sie,
        // wenn der Modellname sie nicht verrät. Fehler sind hier egal.
        const details = await showOllamaModel(model, ollamaBaseURL(nextConfig)).catch(() => null);
        if (details) rememberModelDetails(model, details);
      }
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
      return true;
    } catch (error) {
      lastActivationError = describeAgentError(error);
      if (hub) hub.status = `Verbindung fehlgeschlagen: ${lastActivationError}`;
      return false;
    } finally {
      screen.scheduleRender();
    }
  };

  /** Klingt der Fehler nach abgelehntem Key (401/403) oder fehlender Auth? */
  const isAuthError = (message: string | null): boolean =>
    message !== null && /401|403|unauthorized|invalid.?api.?key|api.?key|auth/i.test(message);

  /** Kurzes In-App-Feld für einen Zen-Key – öffnet nur, wenn wirklich einer nötig ist. */
  const openKeyPrompt = (model: string): void => {
    keyPrompt = { model, value: "" };
    screen.setOverlay((width) => renderKeyPrompt(width));
    screen.renderNow();
  };

  const closeKeyPrompt = (): void => {
    keyPrompt = null;
    // Zurück in den Hub, wenn er darunter noch offen ist – sonst Overlay schließen.
    if (hub) screen.setOverlay((width) => (hub ? renderModelHub(hub, width, config) : []));
    else screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  const renderKeyPrompt = (width: number): string[] => {
    const boxWidth = Math.min(72, Math.max(48, width - 20));
    const inner = boxWidth - 2;
    const model = keyPrompt?.model ?? "";
    const masked = "•".repeat(keyPrompt?.value.length ?? 0);
    const rows = [
      padAnsi(` ${brand.amber("›")} ${masked}${brand.amber("▏")}`, inner),
      brand.hairline(` ${"─".repeat(Math.max(0, inner - 2))}`),
      padAnsi(` ${chalk.gray("Zen-Key für")} ${brand.white(model)} ${chalk.gray(isFreeOpenCodeModel(model) ? "(optional – Free läuft ohne)" : "(nötig)")}`, inner),
      padAnsi(` ${chalk.gray("Key erstellen/verwalten:")} ${brand.sand("https://opencode.ai")}`, inner),
      padAnsi(chalk.gray(" Enter übernimmt & testet · Esc bricht ab · Eingabe wird maskiert"), inner),
    ];
    return renderBox(" OPENCODE ZEN KEY ", rows, boxWidth);
  };

  const handleKeyPromptKey = async (key: Key): Promise<void> => {
    if (!keyPrompt) return;
    switch (key.name) {
      case "escape":
      case "ctrl-c":
        closeKeyPrompt();
        return;
      case "enter": {
        const value = keyPrompt.value.trim();
        const model = keyPrompt.model;
        if (!value) return;
        keyPrompt = null;
        const baseURL = readOpenCodeSources().baseURL;
        const settings = { ...(config.providers.opencode ?? {}), apiKey: value, baseURL };
        const activated = await activateModel("opencode", model, { providers: { opencode: settings } });
        if (!activated) {
          // Key behalten, damit ein Retry nicht neu getippt werden muss.
          config = { ...config, providers: { ...config.providers, opencode: settings } };
          try {
            saveConfig(config);
          } catch {
            // Speichern darf den Chat nie blockieren.
          }
          recorder.line(hint("Verbunden leider nicht – der Key bleibt gespeichert, Retry im Hub mit Enter."));
        }
        if (hub) screen.setOverlay((width) => (hub ? renderModelHub(hub, width, config) : []));
        else screen.setOverlay(null);
        screen.renderNow();
        showNextConfirm();
        return;
      }
      case "char":
        keyPrompt.value += key.text ?? "";
        break;
      case "paste":
        keyPrompt.value += (key.text ?? "").replace(/\r\n|\r|\n/g, "");
        break;
      case "backspace":
        keyPrompt.value = keyPrompt.value.slice(0, -1);
        break;
      case "ctrl-u":
        keyPrompt.value = "";
        break;
      default:
        return;
    }
    screen.renderNow();
  };

  /**
   * 1-Klick-Import: Free-Modelle (*-free, big-pickle) starten ohne Key mit dem
   * öffentlichen `public`-Bearer. Ein expliziter OPENCODE_API_KEY oder
   * provider.opencode.options.apiKey gewinnt. Fehlt ein echter Key für ein
   * bezahltes Modell, öffnet sich direkt das In-App-Eingabefeld statt 401.
   */
  const activateOpenCodeModel = async (model: string): Promise<void> => {
    const sources = readOpenCodeSources();
    const explicit = sources.token ?? config.providers.opencode?.apiKey;
    if (hub) {
      hub.opencode.tokenAvailable = Boolean(sources.token);
      hub.opencode.baseURL = sources.baseURL;
    }
    if (!opencodeApiKeyFor(model, explicit)) {
      openKeyPrompt(model);
      return;
    }
    const settings = { ...(config.providers.opencode ?? {}), baseURL: sources.baseURL };
    // Den öffentlichen Fallback nie als echten Key persistieren.
    if (explicit) settings.apiKey = explicit;
    const activated = await activateModel("opencode", model, { providers: { opencode: settings } });
    if (!activated && isAuthError(lastActivationError)) openKeyPrompt(model);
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
      const meter = new PullRateMeter();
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
                // Burst-Chunks und Layer-Wechsel glätten – dieselbe Logik wie im Setup.
                const rate = meter.sample(completed, total);
                target.pull.speed = rate.speed;
                target.pull.etaSeconds = rate.etaSeconds;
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
        // Smart-Dual: Auswahl landet im Planer-/Coder-Slot, nicht im aktiven Modell.
        if (state.assign) {
          if (
            entry.kind === "download" &&
            !state.installed.some((model) => model.name === entry.model || model.name === `${entry.model}:latest`)
          ) {
            state.status = `${entry.model} ist noch nicht installiert – erst laden, dann zuordnen.`;
            break;
          }
          assignDualModel(state.assign, entry.provider, entry.model);
          closeHub();
          return;
        }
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
          openConnectModal(entry.provider);
          return;
        }
        await activateModel(entry.provider, entry.model);
        return;
      }
      case "char": {
        const text = (key.text ?? "").toLowerCase();
        if (text === "r") {
          state.installedStatus = "loading";
          void refreshHubModels();
          void refreshHubOpenCode(true);
          void refreshHubCloud();
        }
        if (text === "m") {
          closeHub();
          openMediaView();
          return;
        }
        break;
      }
      case "delete":
      case "backspace":
        // Smart-Dual: Entf im Zuordnen-Modus setzt den Slot zurück.
        if (state.assign) {
          clearDualModel(state.assign);
          closeHub();
          return;
        }
        return;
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

  /** /update: Version prüfen, bestätigen lassen und die Installation aktualisieren. */
  const runUpdateFlow = async (): Promise<void> => {
    if (busy) {
      recorder.line(hint("Update geht erst, wenn der laufende Turn fertig ist."));
      screen.renderNow();
      return;
    }
    recorder.line(hint("  ▸ Prüfe auf Updates …"));
    screen.renderNow();
    const info = await checkForUpdate({ useCache: false });
    if (!info.available) {
      screen.setUpdateNotice(null);
      screen.setUpdateVersion(null);
      screen.scheduleRender();
      recorder.line(kot(`openKot ist aktuell: v${info.current}.`));
      if (info.error) recorder.line(hint(`  (Versionscheck: ${info.error})`));
      screen.renderNow();
      return;
    }
    // Installationsweg automatisch erkennen: Git-Checkout oder globale npm-Installation.
    const install = detectInstallKind();
    const steps = updateStepsFor(install);
    const choice = await askConfirm(
      activeTab,
      `Update v${info.current} → v${info.latest} installieren? (${install.detail}: ${steps.map((step) => step.label).join(", ")})`,
    );
    if (choice === "no") {
      recorder.line(hint("Update übersprungen – /update fragt beim nächsten Mal wieder."));
      screen.renderNow();
      return;
    }
    recorder.line(hint(`  ▸ Update auf v${info.latest} – das kann ein bis zwei Minuten dauern …`));
    screen.renderNow();
    const result = await runUpdate({
      install,
      onStep: (step, phase) => {
        if (phase === "start") recorder.line(hint(`  ▸ ${step.label} …`));
        else if (phase === "done") recorder.line(`  ${brand.amber("✓")} ${step.label}`);
        else recorder.line(fail(`  ✗ ${step.label}`));
        screen.scheduleRender();
      },
    });
    if (result.ok) {
      screen.setUpdateNotice(null);
      screen.setUpdateVersion(null);
      screen.scheduleRender();
      recorder.line(`${brand.amber("✓")} openKot wurde auf v${info.latest} aktualisiert – bitte ok kurz neu starten.`);
    } else {
      const failed = result.steps.at(-1);
      recorder.line(fail(`Update fehlgeschlagen: ${failed?.label ?? "unbekannt"} (Exit ${failed?.code ?? "?"})`));
      for (const line of (failed?.output ?? "").trim().split(/\r?\n/).slice(-8)) recorder.line(chalk.gray(`  ${line}`));
    }
    screen.renderNow();
  };

  const printHelp = (): void => {
    recorder.line(bold("Befehle"));
    recorder.lines([
      "  /new      – neuen Tab öffnen (Projektordner wählen)",
      "  /sessions – gespeicherte Chats laden (auch /resume)",
      "  /rename <titel> – Tab/Session umbenennen",
      "  /models   – Model-Hub: OpenCode 1-Klick, lokale Modelle, Cloud",
      "  /connect  – Provider verbinden (OpenCode Free, OpenAI, Anthropic, Gemini, Groq, OpenRouter, Custom)",
      "  /setup    – Hardware-Scan & Auto-Setup (Ollama installieren, Modell laden)",
      "  /soul     – SOUL.md ansehen, im Editor öffnen oder lokal anlegen",
      "  /memory   – gemerktes Wissen ansehen · /memory ort [hybrid|project-only|global-only] = Speicherort",
      "  /init     – Projekt-Profil (.openkot/) oder AGENTS.md im aktuellen Ordner anlegen",
      "  /context  – CONTEXT.md ansehen, aus dem Chat aktualisieren (sync), zurücksetzen",
      "  /attach <pfad> – Bild/Audio/Video an die nächste Nachricht anhängen (auch Drag & Drop/Paste)",
      "  /image <prompt> – Bild erzeugen · /audio <text> – Sprache erzeugen · /video <prompt> – Clip erzeugen",
      "  /media    – Medien-Bibliothek & Provider-Einstellungen (Bild/TTS/Video)",
      "  /mcp      – MCP-Hub: Server verbinden/an/aus, Presets, Tools · /mcp list|reload|add",
      "  /remember <fakt> – Fakt merken (/remember projekt <fakt> fürs Repo)",
      "  /btw <frage> – kurze Nebenfrage parallel beantworten (auch während eines Turns)",
      "  /queue    – eingereihte Nachrichten ansehen, sortieren, bearbeiten (clear/pause/resume)",
      "  /steer <text> – vorrangigen Hinweis in den laufenden Turn einschieben (auch Alt+Enter)",
      "  /subagent <rolle> <aufgabe> – manuellen Sub-Agent starten (research, coder, reviewer, blender, mcp, general)",
      "  /commands – Command-Palette (auch Ctrl+K)",
      "  /settings – Einstellungen: Theme, Tonfall, Kontext, Rechte, Memory (auch Ctrl+P)",
      "  /theme    – Theme wechseln (amber, cobalt, monochrome, emerald)",
      "  /stats    – detaillierte Session-Statistik",
      "  /plan     – Plan Mode: nur analysieren, nichts ändern (optional /plan <aufgabe>, auch Alt+M/Tab)",
      "  /build    – Build Mode: Änderungen umsetzen (Standard)",
      "  /dual     – Smart-Dual: eigenes Planer-/Coder-Modell (/dual plan|build <modell>, /dual off)",
      "  /ollama   – Ollama-Modelle anzeigen/entladen: /ollama [ps|list|stop|warm <modell>]",
      "  /select   – Markieren im Chat per Maus an/aus (auch Alt+S)",
      "  /sidebar  – Sidebar ein-/ausblenden",
      "  /check    – Änderungen prüfen lassen (Diff-Review)",
      "  /commit   – Conventional Commit vorschlagen & bestätigen",
      "  /pr       – Commit, Push & GitHub-PR (Vorschau, dann ausführen) · /ship = Alias",
      "  /diff     – farbiger Unified-Diff aller Änderungen als Overlay",
      "  /branch <name> – Thread-Branch anlegen oder wechseln",
      "  /compact  – langen Verlauf zu einem dichten Kontext-Block zusammenfassen",
      "  /harnesses – installierte Abo-CLIs als Engine wählen (opencode, claude, codex, muse)",
      "  /engine <name> – Engine des Tabs direkt setzen (/engine ok = eingebaut)",
      "  /race [name] <aufgabe> – zwei Agenten parallel, Ergebnisse nebeneinander",
      "  /model    – Alias für /models",
      "  /clear    – aktuellen Chat-Verlauf zurücksetzen",
      "  /copy     – letzten Codeblock in die Zwischenablage kopieren",
      "  /undo     – letzten Austausch inkl. Dateiänderungen zurücknehmen",
      "  /rewind   – Nachricht wählen: rückgängig, bearbeiten, löschen, neu, kopieren (auch Ctrl+E / Esc Esc)",
      "  /update   – auf eine neue openKot-Version aktualisieren (git pull, build, link)",
      "  /think    – Thinking an/aus (schnell vs. tief) · /nothink erzwingt AUS",
      "  /effort   – Denktiefe: schnell, ausgewogen, gründlich, maximum (ohne Angabe: Auswahlkarte)",
      "  /tone     – Tonfall: pro (seriös, Default), balanced oder wurst (locker mit Humor)",
      "  /help     – diese Hilfe",
      "  /exit     – beenden",
      "",
      hint(
        "Tabs: Ctrl+T neu · Ctrl+W schließen · /tab <n>, Alt+1…9, Alt+←/→ oder Ctrl+PageUp/Down wechseln · Klick auf Tab, [×] oder [+]. " +
          "@datei hängt Dateien als Smart Context an. Tab übernimmt Ghost-Text · Ctrl+J neue Zeile · Ctrl+P Einstellungen · Ctrl+K Befehle · Maus markiert Chat · Ctrl+E Nachrichten-Auswahl · Esc Esc Rewind.",
      ),
      hint(
        "Eingabe: Shift+←→/↑↓/Pos1/Ende markiert · Ctrl+Shift+←→ wortweise · Ctrl+A alles · Ctrl+C/X/V kopieren/ausschneiden/einfügen · Ctrl+Z/Y rückgängig/wiederholen · Ctrl+Backspace/Entf löscht Wörter.",
      ),
    ]);
    screen.renderNow();
  };

  const runAction = async (action: string): Promise<void> => {
    switch (action) {
      case "new":
        openNewTabPrompt();
        return;
      case "soul":
        openSoulView();
        return;
      case "memory":
        openMemoryView();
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
  /** Offenes Einstellungs-Modal (Ctrl+P, /settings, /theme). */
  let settingsView: SettingsState | null = null;

  const paletteItems = (): PaletteAction[] => (palette ? filterPaletteActions(palette.query) : []);

  const closePalette = (): void => {
    palette = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  const openPalette = (query = ""): void => {
    palette = { query, selected: 0 };
    screen.setOverlay(
      (width) => renderPaletteBox({ query: palette?.query ?? "", selected: palette?.selected ?? 0, width }),
      null,
      // Kein Vollbild-Hintergrund: Startscreen/Chat bleiben dahinter sichtbar.
      { background: null },
    );
    screen.renderNow();
  };

  const handlePaletteKey = async (key: Key): Promise<void> => {
    if (!palette) return;
    const items = paletteItems();
    switch (key.name) {
      case "escape":
      case "ctrl-k":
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
        // Beginnt die Eingabe mit "/", ist die Palette ein Slash-Command-Feld:
        // Enter führt den getippten Befehl aus (alle Befehle bleiben erreichbar).
        const query = palette.query.trim();
        const pick = items[palette.selected];
        closePalette();
        if (query.startsWith("/")) await handleSlash(query);
        else if (pick) await runAction(pick.value);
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

  // ── Einstellungen: schwebendes Modal mit Sektionen (Ctrl+P) ────────
  const refreshSettingsOverlay = (): void => {
    screen.setOverlay(
      (width) =>
        settingsView
          ? renderSettingsBox({ state: settingsView, values: settingsValues(), width })
          : [],
      null,
      // Nur die Karte selbst ist blickdicht – der Screen drumherum bleibt sichtbar.
      { background: null },
    );
  };

  const openSettings = (section?: SettingsSectionId): void => {
    settingsView = createSettingsState(section);
    refreshSettingsOverlay();
    screen.renderNow();
    // Modelle asynchron nachladen – der Reiter zeigt sofort den Rest.
    void refreshSettingsModels();
  };

  const closeSettings = (): void => {
    settingsView = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  /** Führt die Aktionen des Einstellungs-Modals aus (apply, Modellwahl, Schnellaktionen). */
  const runSettingsActions = async (actions: SettingsAction[]): Promise<void> => {
    for (const action of actions) {
      switch (action.type) {
        case "close":
          closeSettings();
          return;
        case "apply":
          applySettings(action.patch);
          break;
        case "select-model": {
          const provider = (PROVIDERS as readonly string[]).includes(action.provider)
            ? (action.provider as ProviderName)
            : config.provider;
          const ok = await activateModel(provider, action.model);
          if (ok) recorder.line(kot(`Modell aktiv: ${describeModel(config)}`));
          else recorder.line(fail(`Modellwechsel fehlgeschlagen: ${lastActivationError ?? "unbekannter Fehler"}`));
          break;
        }
        case "open-models":
          closeSettings();
          openHub("local");
          return;
        case "assign-dual":
          closeSettings();
          openHub("local", action.slot);
          return;
        case "open-connect":
          closeSettings();
          openConnectModal();
          return;
      }
    }
    if (settingsView) {
      refreshSettingsOverlay();
      screen.renderNow();
    }
  };

  const handleSettingsViewKey = (key: Key): void => {
    if (!settingsView) return;
    const result = handleSettingsKey(settingsView, key, settingsValues());
    if (!result.handled) return;
    void runSettingsActions(result.actions);
  };

  // ── Zugriffs-Pill & Popup (Alt+A / Klick auf den Pill) ─────────────
  const refreshPermissionOverlay = (): void => {
    if (!permissionMenu) return;
    screen.setOverlay(
      (width) => renderPermissionMenu(permissionMenu!, permissionMode(config), width),
      { x: permissionMenu.x, y: permissionMenu.y },
    );
    screen.renderNow();
  };

  const openPermissionMenu = (): void => {
    const size = term.size();
    const anchor = screen.permissionAnchor() ?? { x: 2, y: size.rows - 4 };
    const boxWidth = permissionMenuWidth(size.columns);
    const lines = permissionMenuLineCount();
    const x = Math.max(0, Math.min(anchor.x, size.columns - boxWidth));
    // Popup sitzt direkt über dem Pill, geklemmt auf den Screen.
    const y = Math.max(0, Math.min(anchor.y - lines, size.rows - lines));
    permissionMenu = createPermissionMenu(permissionMode(config), x, y);
    refreshPermissionOverlay();
  };

  const closePermissionMenu = (): void => {
    permissionMenu = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  const choosePermission = (mode: PermissionMode): void => {
    applySettings({ permissionMode: mode });
    closePermissionMenu();
  };

  const handlePermissionMenuKey = (key: Key): void => {
    if (!permissionMenu) return;
    switch (key.name) {
      case "escape":
      case "ctrl-c":
        closePermissionMenu();
        return;
      case "up":
        permissionMenu.index =
          (permissionMenu.index - 1 + PERMISSION_OPTIONS.length) % PERMISSION_OPTIONS.length;
        break;
      case "down":
        permissionMenu.index = (permissionMenu.index + 1) % PERMISSION_OPTIONS.length;
        break;
      case "enter":
        choosePermission(PERMISSION_OPTIONS[permissionMenu.index].id);
        return;
      case "char": {
        const number = Number.parseInt(key.text ?? "", 10);
        if (number >= 1 && number <= PERMISSION_OPTIONS.length) {
          choosePermission(PERMISSION_OPTIONS[number - 1].id);
          return;
        }
        return;
      }
      default:
        return;
    }
    refreshPermissionOverlay();
  };

  // ── Denktiefe: kompakte Auswahlkarte (/effort ohne Argument) ───────
  let effortMenu: EffortMenuState | null = null;

  const refreshEffortOverlay = (): void => {
    if (!effortMenu) return;
    screen.setOverlay(
      (width) => renderEffortMenu(effortMenu!, effortLevel(config), width),
      { x: effortMenu.x, y: effortMenu.y },
    );
    screen.renderNow();
  };

  const openEffortMenu = (): void => {
    const size = term.size();
    const boxWidth = effortMenuWidth(size.columns);
    const lines = effortMenuLineCount();
    const x = Math.max(0, Math.min(Math.floor((size.columns - boxWidth) / 2), size.columns - boxWidth));
    const y = Math.max(0, Math.min(Math.floor((size.rows - lines) / 2), size.rows - lines));
    effortMenu = createEffortMenu(effortLevel(config), x, y);
    refreshEffortOverlay();
  };

  const closeEffortMenu = (): void => {
    effortMenu = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  const chooseEffort = (level: EffortLevel): void => {
    effortMenu = null;
    screen.setOverlay(null);
    setEffortMode(level);
    showNextConfirm();
  };

  /** Ziffern 1–4 wählen direkt, Pfeile bewegen, Enter übernimmt, Esc schließt. */
  const handleEffortMenuKey = (key: Key): void => {
    if (!effortMenu) return;
    switch (key.name) {
      case "escape":
      case "ctrl-c":
        closeEffortMenu();
        return;
      case "up":
        effortMenu.index = (effortMenu.index - 1 + EFFORT_OPTIONS.length) % EFFORT_OPTIONS.length;
        break;
      case "down":
        effortMenu.index = (effortMenu.index + 1) % EFFORT_OPTIONS.length;
        break;
      case "enter":
        chooseEffort(EFFORT_OPTIONS[effortMenu.index].id);
        return;
      case "char": {
        const number = Number.parseInt(key.text ?? "", 10);
        if (number >= 1 && number <= EFFORT_OPTIONS.length) {
          chooseEffort(EFFORT_OPTIONS[number - 1].id);
          return;
        }
        return;
      }
      default:
        return;
    }
    refreshEffortOverlay();
  };

  // ── Neuer Tab: Projektordner wählen oder anlegen (In-App-Prompt) ───
  /** Bekannte Projektordner: offene Tabs zuerst, dann cwd und Home. */
  const projectSuggestions = (): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const folder of [...tabs.map((tab) => tab.cwd), cwd, homedir()]) {
      const key = folder.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(folder);
    }
    return out;
  };

  /** Prüft einen Zielpfad für einen neuen Tab – null = in Ordnung. */
  const validateProjectFolder = (folder: string): string | null => {
    if (!folder.trim()) return "Pfad ist leer";
    if (folder.length > 240) return "Pfad ist zu lang";
    if (process.platform === "win32" && /[<>"|?*]/.test(folder)) {
      return 'Ungültige Zeichen im Pfad: < > " | ? *';
    }
    try {
      if (existsSync(folder) && !statSync(folder).isDirectory()) return "Das ist eine Datei, kein Ordner";
    } catch (error) {
      return `Pfad nicht lesbar: ${error instanceof Error ? error.message : String(error)}`;
    }
    return null;
  };

  const renderNewTabPrompt = (width: number): string[] => {
    const boxWidth = Math.min(72, Math.max(48, width - 20));
    const inner = boxWidth - 2;
    const prompt = newTabPrompt ?? { value: "", index: 0, error: null, initProfile: false, initGit: null };
    const folder = resolveFolder(prompt.value);
    const exists = isDirectory(folder);
    // Neue Ordner bekommen standardmäßig ein eigenes Git-Repo, bestehende nicht.
    const gitChecked = prompt.initGit ?? !exists;
    const invalid = prompt.error ?? validateProjectFolder(folder);
    const suggestions = projectSuggestions().slice(0, 5);
    const rows: string[] = [
      ` ${brand.amber("›")} ${prompt.value ? brand.white(prompt.value) : chalk.gray("Projektordner – Enter = aktueller Ordner")}${brand.amber("▏")}`,
      brand.hairline(` ${"─".repeat(Math.max(0, inner - 2))}`),
      padAnsi(` ${chalk.gray("Pfad")}  ${brand.white(truncateAnsi(folder, Math.max(10, inner - 9)))}`, inner),
      padAnsi(
        invalid
          ? ` ${brand.coral("✗")} ${chalk.red(invalid)}`
          : exists
            ? ` ${chalk.green("✓ Ordner existiert – wird als Tab geöffnet")}`
            : ` ${brand.amber("+")} Ordner wird beim Öffnen angelegt ${chalk.gray("(rekursiv)")}`,
        inner,
      ),
      padAnsi(
        ` ${prompt.initProfile ? brand.amber("[x]") : chalk.gray("[ ]")} .openkot/-Profil anlegen ${chalk.gray("(Ctrl+R)")}`,
        inner,
      ),
      padAnsi(
        ` ${gitChecked ? brand.amber("[x]") : chalk.gray("[ ]")} Git-Repo initialisieren ${chalk.gray("(Ctrl+G)")}${
          prompt.initGit === null && !exists ? chalk.gray(" · neu") : ""
        }`,
        inner,
      ),
      brand.hairline(` ${"─".repeat(Math.max(0, inner - 2))}`),
      ...suggestions.map((suggestion, index) =>
        padAnsi(
          ` ${index === prompt.index ? brand.amber("▸") : " "} ${index === prompt.index ? bold(brand.white(shortenHome(suggestion))) : brand.label(shortenHome(suggestion))}`,
          inner,
        ),
      ),
      brand.hairline(` ${"─".repeat(Math.max(0, inner - 2))}`),
      padAnsi(chalk.gray(" ↑↓ Vorschlag · Enter öffnet/erstellt · Ctrl+R Profil · Ctrl+G Git · Esc abbricht · ~ = Home"), inner),
    ];
    return renderBox(" NEUER TAB · PROJEKT ", rows, boxWidth);
  };

  const openNewTabPrompt = (): void => {
    newTabPrompt = { value: cwd, index: 0, error: null, initProfile: false, initGit: null };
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
    const prompt = newTabPrompt;
    switch (key.name) {
      case "escape":
      case "ctrl-c":
        closeNewTabPrompt();
        return;
      case "up":
      case "down": {
        const count = projectSuggestions().slice(0, 5).length;
        if (count > 0) prompt.index = (prompt.index + (key.name === "up" ? -1 : 1) + count) % count;
        prompt.error = null;
        break;
      }
      case "tab": {
        const suggestion = projectSuggestions().slice(0, 5)[prompt.index];
        if (suggestion) prompt.value = suggestion;
        prompt.error = null;
        break;
      }
      case "ctrl-r":
        prompt.initProfile = !prompt.initProfile;
        break;
      case "ctrl-g": {
        // Umschalter: Git-Repo beim Öffnen/Anlegen initialisieren.
        const folderNow = resolveFolder(prompt.value || cwd);
        prompt.initGit = !(prompt.initGit ?? !isDirectory(folderNow));
        break;
      }
      case "enter": {
        const folder = resolveFolder(prompt.value || cwd);
        const invalid = validateProjectFolder(folder);
        if (invalid) {
          prompt.error = invalid;
          break;
        }
        const existed = isDirectory(folder);
        if (!existed) {
          try {
            mkdirSync(folder, { recursive: true });
          } catch (error) {
            prompt.error = `Ordner konnte nicht angelegt werden: ${error instanceof Error ? error.message : String(error)}`;
            break;
          }
        }
        // Neues Projekt gleich isolieren: eigenes .git statt Eltern-Repo.
        const wantGit = prompt.initGit ?? !existed;
        const gitInit = wantGit && !existsSync(join(folder, ".git")) ? runGit(["init"], folder) : null;
        // Der alte Tab startet neu – seinen Stand vorher sichern.
        maybeSyncContext(activeTab, "/new");
        const createProfile = prompt.initProfile;
        closeNewTabPrompt();
        const tab = createTab(folder);
        tabs.push(tab);
        switchTab(tab);
        if (gitInit) {
          recorder.line(
            gitInit.ok
              ? kot(`Git-Repo angelegt: ${shortenHome(folder)}`)
              : fail(`Git-Repo konnte nicht angelegt werden: ${gitInit.output.split("\n")[0]}`),
          );
        }
        if (createProfile) {
          const profile = createProjectProfile(folder);
          recorder.line(
            profile.ok
              ? kot(`Projekt-Profil angelegt: ${profile.files.map((file) => shortenHome(file)).join(", ") || "bereits vorhanden"}`)
              : fail("Projekt-Profil konnte nicht angelegt werden."),
          );
          refreshContextServices();
          screen.renderNow();
        }
        return;
      }
      case "char":
        prompt.value += key.text ?? "";
        prompt.error = null;
        break;
      case "paste":
        prompt.value += (key.text ?? "").replace(/\r\n|\r|\n/g, "");
        prompt.error = null;
        break;
      case "backspace":
        prompt.value = prompt.value.slice(0, -1);
        prompt.error = null;
        break;
      case "ctrl-u":
        prompt.value = "";
        prompt.error = null;
        break;
      default:
        return;
    }
    screen.renderNow();
  };

  // ── /init: Projekt-Profil oder AGENTS.md im aktuellen Ordner anlegen ─
  const INIT_OPTIONS = [
    { id: "ok", label: "OK.md anlegen", detail: "Projektregeln + erkannte Build-/Test-Befehle" },
    { id: "profile", label: ".openkot/-Profil anlegen", detail: "SOUL.md (ergänzend) + MEMORY.md" },
    { id: "override", label: "SOUL.md als Override", detail: "ersetzt die globale Seele in diesem Projekt" },
    { id: "agents", label: "AGENTS.md anlegen", detail: "Projektregeln für den Agenten" },
  ] as const;

  const renderInitPrompt = (width: number): string[] => {
    const boxWidth = Math.min(72, Math.max(48, width - 20));
    const inner = boxWidth - 2;
    const prompt = initPrompt ?? { index: 0, status: null };
    const rows: string[] = [
      padAnsi(` ${chalk.gray("Projekt")}  ${brand.white(cwd)}`, inner),
      brand.hairline(` ${"─".repeat(Math.max(0, inner - 2))}`),
      ...INIT_OPTIONS.map((option, index) =>
        padAnsi(
          ` ${index === prompt.index ? brand.amber("▸") : " "} ${index === prompt.index ? bold(brand.white(option.label)) : brand.white(option.label)} ${chalk.gray(option.detail)}`,
          inner,
        ),
      ),
      brand.hairline(` ${"─".repeat(Math.max(0, inner - 2))}`),
      ...(prompt.status ? [padAnsi(` ${brand.amber("✓")} ${brand.white(prompt.status)}`, inner)] : []),
      padAnsi(chalk.gray(" ↑↓ wählen · Enter anlegen · Esc schließen"), inner),
    ];
    return renderBox(" PROJEKT INITIALISIEREN ", rows, boxWidth);
  };

  const openInitPrompt = (): void => {
    initPrompt = { index: 0, status: null };
    screen.setOverlay((width) => renderInitPrompt(width));
    screen.renderNow();
  };

  const closeInitPrompt = (): void => {
    initPrompt = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  const handleInitPromptKey = (key: Key): void => {
    if (!initPrompt) return;
    switch (key.name) {
      case "escape":
      case "ctrl-c":
        closeInitPrompt();
        return;
      case "up":
        initPrompt.index = (initPrompt.index - 1 + INIT_OPTIONS.length) % INIT_OPTIONS.length;
        break;
      case "down":
        initPrompt.index = (initPrompt.index + 1) % INIT_OPTIONS.length;
        break;
      case "enter": {
        const option = INIT_OPTIONS[initPrompt.index];
        if (option.id === "agents") {
          const result = createProjectAgentsFile(cwd);
          initPrompt.status = result.ok
            ? result.created
              ? `AGENTS.md angelegt: ${shortenHome(result.path)}`
              : "AGENTS.md existiert bereits"
            : "AGENTS.md konnte nicht geschrieben werden";
        } else if (option.id === "ok") {
          const result = createProjectOkFile(cwd);
          initPrompt.status = result.ok
            ? result.created
              ? `OK.md angelegt: ${shortenHome(result.path)}`
              : "OK.md existiert bereits"
            : "OK.md konnte nicht geschrieben werden";
        } else {
          const result = createProjectProfile(cwd, { override: option.id === "override" });
          initPrompt.status = result.ok
            ? result.files.length > 0
              ? `Profil angelegt: ${result.files.map((file) => shortenHome(file)).join(", ")}`
              : "Profil existiert bereits – nichts überschrieben"
            : ".openkot/-Profil konnte nicht angelegt werden";
        }
        refreshContextServices();
        break;
      }
      default:
        return;
    }
    screen.setOverlay((width) => renderInitPrompt(width));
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
      case "rewind":
      case "messages":
        openMessagePicker();
        return;
      case "tab": {
        const index = Number.parseInt(rest, 10);
        if (!Number.isInteger(index) || index < 1 || index > tabs.length) {
          recorder.line(hint(`Nutzung: /tab 1..${Math.max(1, tabs.length)}`));
          break;
        }
        switchTab(tabs[index - 1]);
        return;
      }
      case "init":
        openInitPrompt();
        return;
      case "sessions":
      case "resume":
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
        openConnectModal();
        return;
      case "setup":
        void openOnboarding();
        return;
      case "soul":
        openSoulView();
        return;
      case "memory": {
        // /memory ort (alias scope) legt fest, wo gemerkte Fakten liegen.
        const [sub, arg] = rest.toLowerCase().split(/\s+/);
        if (sub === "scope" || sub === "ort") {
          if (!arg) {
            recorder.line(hint(`Gedächtnis-Speicherort: ${memoryScopeText(config)}`));
            recorder.line(
              hint("Optionen: hybrid (Allgemein + Projekt) · project-only (Nur dieses Projekt) · global-only (Nur Allgemein)"),
            );
            break;
          }
          if (arg !== "hybrid" && arg !== "project-only" && arg !== "global-only") {
            recorder.line(hint("Nutzung: /memory ort [hybrid|project-only|global-only]"));
            break;
          }
          applySettings({ memoryScope: arg });
          refreshContextServices();
          recorder.line(kot(`Gedächtnis-Speicherort: ${memoryScopeText(config)}`));
          screen.renderNow();
          break;
        }
        openMemoryView();
        return;
      }
      case "context": {
        const sub = rest.split(/\s+/)[0]?.toLowerCase() ?? "";
        if (sub === "sync") {
          openContextView();
          await syncContextNow();
          return;
        }
        if (sub === "clear" || sub === "reset") {
          resetContextNow();
          recorder.line(kot("CONTEXT.md auf die leere Vorlage zurückgesetzt."));
          break;
        }
        if (sub === "init") {
          const location = contextLocation();
          const before = readContextFile(location);
          const result = ensureContextFile(location);
          const filled = !result.created && !before.content.trim();
          if (filled) resetContextFile(location);
          recorder.line(
            result.created || filled
              ? kot(`CONTEXT.md angelegt: ${contextDisplayPath()}`)
              : hint(`CONTEXT.md existiert bereits: ${contextDisplayPath()}`),
          );
          refreshContextUi();
          break;
        }
        if (sub === "edit" || sub === "open") {
          await editContextFile();
          return;
        }
        openContextView();
        return;
      }
      case "mcp": {
        const sub = rest.split(/\s+/)[0]?.toLowerCase() ?? "";
        if (sub === "list") {
          recorder.lines(mcpManager.describeStates());
          break;
        }
        if (sub === "reload") {
          recorder.line(hint("Verbinde MCP-Server neu …"));
          screen.renderNow();
          await mcpManager.reload();
          const summary = mcpManager.summary();
          recorder.line(kot(`MCP neu geladen: ${summary.connected}/${summary.enabled} verbunden · ${summary.tools} Tools`));
          break;
        }
        if (sub === "add") {
          const input = rest.replace(/^add\s*/i, "");
          const name = await mcpManager.addCustom(input);
          recorder.line(
            name
              ? kot(`MCP-Server angelegt: ${name}`)
              : fail("Nutzung: /mcp add <name> <command> [args...]  ·  /mcp add <name> https://host/mcp"),
          );
          break;
        }
        if (sub === "reconnect") {
          const name = rest.replace(/^reconnect\s*/i, "").trim();
          if (!name) {
            recorder.line(hint("Nutzung: /mcp reconnect <name>"));
            break;
          }
          await mcpManager.reconnect(name);
          recorder.line(kot(`MCP neu verbunden: ${name} (${mcpManager.getState(name)?.status ?? "unbekannt"})`));
          break;
        }
        openMcpHub();
        return;
      }
      case "attach": {
        const extracted = extractMediaPaths(rest, { cwd });
        const attached = extracted.paths.filter((path) => attachMedia(path, "file") !== null);
        recorder.line(
          attached.length > 0
            ? kot(`${attached.length} Medien angehängt.`)
            : hint("Nutzung: /attach <pfad> – png/jpg/webp/gif, mp3/wav/m4a/ogg/flac, mp4/mov/webm/mkv/avi"),
        );
        break;
      }
      case "image":
        if (!rest) {
          recorder.line(hint("Nutzung: /image <prompt>"));
          break;
        }
        await runMediaGeneration("image", rest);
        return;
      case "audio":
      case "speak":
        if (!rest) {
          recorder.line(hint("Nutzung: /audio <text>"));
          break;
        }
        await runMediaGeneration("audio", rest);
        return;
      case "video":
        if (!rest) {
          recorder.line(hint("Nutzung: /video <prompt>"));
          break;
        }
        await runMediaGeneration("video", rest);
        return;
      case "media":
        openMediaView();
        return;
      case "remember": {
        if (!rest) {
          recorder.line(hint("Nutzung: /remember <fakt>  ·  /remember projekt <fakt>"));
          break;
        }
        const scoped = /^(?:projekt|project|lokal)\s+(.+)$/i.exec(rest);
        const scope: "global" | "project" = scoped ? "project" : "global";
        const fact = scoped ? scoped[1] : rest;
        const mode = memoryScopeMode(config);
        const result = addMemory(fact, scope, cwd, undefined, mode);
        const effective = effectiveMemoryScope(scope, mode);
        recorder.line(
          result.ok
            ? `${brand.amber("✓")} Gemerkt (${effective === "global" ? "global" : "projekt"}): ${fact}`
            : fail("Konnte MEMORY.md nicht schreiben."),
        );
        refreshContextServices();
        break;
      }
      case "commands":
        openPalette();
        return;
      case "btw":
        if (!rest) recorder.line(hint("Nutzung: /btw <frage>"));
        else void runBtw(rest);
        break;
      case "queue": {
        const sub = rest.split(/\s+/)[0]?.toLowerCase() ?? "";
        if (sub === "clear") {
          activeTab.queue.length = 0;
          activeTab.queueIndex = 0;
          activeTab.queueHold = false;
          syncQueueUi();
          recorder.line(kot("Warteschlange geleert."));
          break;
        }
        if (sub === "pause") {
          activeTab.queuePaused = true;
          syncQueueUi();
          recorder.line(kot("Warteschlange pausiert – /queue resume startet weiter."));
          break;
        }
        if (sub === "resume") {
          activeTab.queuePaused = false;
          activeTab.queueHold = false;
          syncQueueUi();
          recorder.line(kot("Warteschlange läuft weiter."));
          processQueue();
          return;
        }
        openQueueView();
        return;
      }
      case "subagent": {
        const match = /^(\S+)\s+([\s\S]+)$/.exec(rest);
        const requested = match ? match[1].toLowerCase() : "";
        const role: SubAgentRole = isSubAgentRole(requested) ? requested : "general";
        const task = match ? (isSubAgentRole(requested) ? match[2] : rest) : rest;
        if (!task.trim()) {
          recorder.line(hint("Nutzung: /subagent <research|coder|reviewer|blender|mcp|general> <aufgabe>"));
          break;
        }
        if (busy) {
          recorder.line(hint("Während eines Turns startet der Agent Sub-Agents selbst – oder /btw nutzen."));
          break;
        }
        void startManualSubAgent(role, task.trim());
        break;
      }
      case "clear":
        maybeSyncContext(activeTab, "/clear");
        closeAllBtw();
        session.clear();
        journal.clear();
        stats.reset();
        followUp = null;
        attachments = [];
        activeTab.attachments = attachments;
        syncContextPills();
        turns = [];
        activeTab.turns = turns;
        lastCodePayload = null;
        current.messages = [];
        current.transcript = [];
        screen.clearLog();
        recorder.line(kot("Chat-Verlauf zurückgesetzt – frischer Start."));
        persist();
        break;
      case "copy":
        if (lastCodePayload === null) recorder.line(hint("Noch kein Codeblock zum Kopieren."));
        else
          recorder.line(
            copyToClipboard(lastCodePayload) ? kot("Code kopiert.") : fail("Zwischenablage nicht erreichbar."),
          );
        break;
      case "model":
      case "models":
        openHub("local");
        return;
      case "undo":
        await undoLast();
        return;
      case "update":
        await runUpdateFlow();
        return;
      case "tone": {
        const arg = rest.trim().toLowerCase();
        const next: ToneMode =
          arg === "wurst" || arg === "pro" || arg === "balanced"
            ? arg
            : toneMode(config) === "pro"
              ? "balanced"
              : toneMode(config) === "balanced"
                ? "wurst"
                : "pro";
        setToneMode(next);
        break;
      }
      case "settings":
        openSettings();
        return;
      case "theme": {
        const arg = rest.trim().toLowerCase();
        if (!arg) {
          openSettings("theme");
          return;
        }
        if (!isThemeName(arg)) {
          recorder.line(hint(`Unbekanntes Theme: ${arg} – verfügbar: amber, cobalt, monochrome, emerald`));
          break;
        }
        setThemeMode(arg);
        break;
      }
      case "think":
      case "nothink": {
        const arg = rest.toLowerCase();
        const next =
          name === "nothink" || ["off", "aus", "false", "no"].includes(arg)
            ? false
            : ["on", "an", "true", "yes"].includes(arg)
              ? true
              : !thinkEnabled(config);
        setThinkMode(next);
        break;
      }
      case "effort": {
        // Ohne Argument öffnet die Auswahlkarte, mit Stufe schaltet sie direkt.
        if (!rest.trim()) {
          openEffortMenu();
          return;
        }
        const level = parseEffortLevel(rest);
        if (!level) {
          recorder.line(
            hint("Nutzung: /effort [schnell|ausgewogen|gründlich|maximum] – ohne Angabe öffnet die Auswahlkarte."),
          );
          break;
        }
        setEffortMode(level);
        break;
      }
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
      case "commit": {
        const arg = rest.trim().toLowerCase();
        await openCommitView();
        if (arg === "push" && commitView) {
          // Push wird nach Generierung/Bestätigung über [P] angeboten; Hinweis setzen.
          commitView.status = "Tipp: [P] für Commit + Push.";
        }
        return;
      }
      case "compact": {
        maybeSyncContext(activeTab, "/compact");
        slashBusy = true;
        recorder.line(hint("  · Komprimiere den Verlauf …"));
        screen.renderNow();
        try {
          const result = await session.compact();
          if (result) {
            // Nach dem Umschreiben des Verlaufs sind alte Turn-Anker ungültig.
            turns = [];
            activeTab.turns = turns;
            recorder.line(
              kot(
                `Kontext komprimiert: ${result.removed} Nachrichten (${result.turns} Turns) – ~${formatTokens(result.before)} → ~${formatTokens(result.after)} Tokens.`,
              ),
            );
            persist();
          } else {
            recorder.line(hint("Verlauf ist noch klein genug – nichts zu komprimieren."));
          }
        } catch (error) {
          recorder.line(fail(`Komprimieren fehlgeschlagen: ${describeAgentError(error)}`));
        } finally {
          slashBusy = false;
        }
        break;
      }
      case "branch": {
        if (!rest) {
          recorder.line(hint("Nutzung: /branch <name>  ·  /branch main"));
          break;
        }
        const result = createOrSwitchBranch(rest, cwd);
        if (result.ok) {
          activeTab.branch = currentBranch(cwd);
          screen.setBranch(activeTab.branch);
          recorder.line(kot(result.message));
          changesBase = null;
          changesKey = null;
          refreshChanges();
        } else {
          recorder.line(fail(result.message));
        }
        break;
      }
      case "diff":
        openDiffView();
        return;
      case "pr":
      case "ship":
        await openShip();
        return;
      case "harnesses":
        openHarnessView();
        return;
      case "engine": {
        const wanted = rest.trim().toLowerCase();
        if (!wanted || wanted === "ok" || wanted === "openkot") {
          activeTab.engine = null;
          recorder.line(kot("Engine: openKot (eingebaut)."));
        } else {
          const harness = detectedHarnesses().find(
            (entry) => entry.id === wanted || entry.name.toLowerCase().includes(wanted),
          );
          if (!harness || !harness.installed) {
            recorder.line(hint(`${rest} nicht gefunden – /harnesses zeigt installierte CLIs.`));
          } else {
            activeTab.engine = harness.id;
            recorder.line(kot(`Engine: ${harness.name} – nächste Prompts laufen über die CLI.`));
          }
        }
        refreshContextServices();
        break;
      }
      case "race": {
        const spec = /^([a-z]+)\s+(.+)$/i.exec(rest);
        const known = spec
          ? detectedHarnesses().find(
              (entry) => entry.id === spec[1].toLowerCase() || entry.name.toLowerCase().includes(spec[1].toLowerCase()),
            )
          : undefined;
        if (known && spec) void runRace(spec[2], spec[1]);
        else if (rest) void runRace(rest);
        else recorder.line(hint("Nutzung: /race <aufgabe>  ·  /race claude <aufgabe>"));
        break;
      }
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
      case "plan":
        setAgentMode("plan");
        break;
      case "build":
        setAgentMode("build");
        break;
      case "dual": {
        // Smart-Dual: Planer-/Coder-Modell anzeigen, setzen oder abschalten.
        const [sub = "status", ...modelParts] = rest.trim().split(/\s+/);
        const modelSpec = modelParts.join(" ").trim();
        if (sub === "off" || sub === "aus" || sub === "reset") {
          config = { ...config, planner: undefined, coder: undefined };
          saveConfig(config);
          for (const tab of tabs) applyModeModel(tab);
          recorder.line(kot("Smart-Dual aus – beide Modi nutzen wieder das aktive Modell."));
          break;
        }
        if (sub === "status" || !rest.trim()) {
          const slotText = (slot: "planner" | "coder"): string => {
            const value = slot === "planner" ? config.planner : config.coder;
            return value?.model ? `${value.provider ?? config.provider} · ${value.model}` : "wie aktiv";
          };
          recorder.line(hint(`Smart-Dual: ${dualModeEnabled(config) ? "AN" : "AUS"}`));
          recorder.line(hint(`  Planer (Plan Mode): ${slotText("planner")}`));
          recorder.line(hint(`  Coder (Build Mode): ${slotText("coder")}`));
          recorder.line(hint("  /dual plan <modell> · /dual build <modell> · /dual off"));
          break;
        }
        const slot =
          sub === "plan" || sub === "planer" || sub === "planner"
            ? "planner"
            : sub === "build" || sub === "coder"
              ? "coder"
              : null;
        if (!slot || !modelSpec) {
          recorder.line(hint("Nutzung: /dual [plan|build] <modell> · /dual off"));
          break;
        }
        // "provider/modell" erlaubt gezielt einen anderen Anbieter – sonst gilt der aktive.
        const slash = modelSpec.indexOf("/");
        const head = slash > 0 ? modelSpec.slice(0, slash) : "";
        const providerFromSpec = (PROVIDERS as readonly string[]).includes(head) ? (head as ProviderName) : null;
        const dualProvider = providerFromSpec ?? config.provider;
        const dualModel = providerFromSpec ? modelSpec.slice(slash + 1) : modelSpec;
        try {
          resolveModel({ ...config, provider: dualProvider, model: dualModel });
        } catch (error) {
          recorder.line(fail(`Modell nicht nutzbar: ${describeAgentError(error)}`));
          break;
        }
        assignDualModel(slot, dualProvider, dualModel);
        break;
      }
      case "ollama": {
        // /ollama [ps|list|stop|warm <modell>] – Modelle im Speicher verwalten.
        try {
          const lines = await ollamaCommand(rest.trim() || "ps", ollamaBaseURL(config));
          recorder.lines(lines);
        } catch (error) {
          recorder.line(
            hint(`Ollama nicht erreichbar: ${error instanceof Error ? error.message : String(error)}`),
          );
        }
        break;
      }
      case "select": {
        const wanted = rest.trim().toLowerCase();
        const on =
          wanted === "on" || wanted === "an"
            ? true
            : wanted === "off" || wanted === "aus"
              ? false
              : !chatSelectMode;
        setChatSelectMode(on);
        break;
      }
      default:
        recorder.line(hint(`Unbekannter Befehl: /${name} – /help zeigt, was geht.`));
    }
    updateCompletions();
    screen.renderNow();
  };

  // ── Prompt-Queue: Nachrichten während eines Laufs einreihen ────────
  const queueBarState = (tab: ChatTab = activeTab) => ({
    items: tab.queue.map((entry) => ({ text: entry.text })),
    index: tab.queueIndex,
    paused: tab.queuePaused,
    hold: tab.queueHold,
  });

  const syncQueueUi = (): void => {
    if (!screen || !activeTab) return;
    screen.setQueue(activeTab.queue.length > 0 ? queueBarState() : null);
    screen.scheduleRender();
  };

  const enqueuePrompt = (text: string): void => {
    const clean = text.trim();
    if (!clean) return;
    activeTab.queue.push({ id: ++queueCounter, text: clean, createdAt: Date.now() });
    activeTab.queueIndex = activeTab.queue.length - 1;
    activeTab.queueHold = false;
    syncQueueUi();
  };

  /**
   * Alt+Enter & /steer: natives Steering injiziert die Nachricht am nächsten
   * Step-Ende, nach dem laufenden Tool-Step. Kann der Lauf nicht steeren
   * (Harness) oder ist er schon vorbei, landet sie vorne in der Queue.
   */
  const steerPrompt = (text: string): void => {
    const clean = text.trim();
    if (!clean) return;
    // Slash-Befehle niemals als Modell-Nachricht injizieren.
    if (isSlashCommand(clean)) {
      setInput("");
      if (isInstantSlashCommand(clean)) void handleSlash(clean);
      else recorder.line(hint(`  ▸ ${clean.split(/\s/)[0]} ist kein UI-Befehl – als Steer nicht ausgeführt.`));
      screen.renderNow();
      return;
    }
    if (!busy) {
      setInput("");
      startPrompt(clean);
      return;
    }
    setInput("");
    const tab = activeTab;
    const steerRecorder = recorder;
    const steering = tab.steering;
    if (steering) {
      steerRecorder.line(hint("  ▸ Zwischenanweisung: wird am nächsten Step-Ende eingeschoben …"));
      screen.renderNow();
      void steering.steer(clean).then((outcome) => {
        if (outcome.type === "delivered") {
          steerRecorder.line(hint(`  ▸ Zwischenanweisung eingeschoben (Step ${outcome.stepNumber}).`));
        } else {
          tab.queue.unshift({ id: ++queueCounter, text: clean, createdAt: Date.now() });
          tab.queueIndex = 0;
          tab.queueHold = false;
          syncQueueUi();
          steerRecorder.line(hint(`  ▸ Zwischenanweisung nicht zugestellt (${outcome.reason}) – liegt jetzt in der Warteschlange.`));
          if (tab === activeTab && !tab.busy) processQueue();
        }
        screen.renderNow();
      });
      return;
    }
    // Harness-Turns o. Ä. können nicht einschieben: in die Warteschlange und Lauf abbrechen.
    tab.queue.unshift({ id: ++queueCounter, text: clean, createdAt: Date.now() });
    tab.queueIndex = 0;
    tab.queueHold = false;
    tab.queueSteer = true;
    syncQueueUi();
    steerRecorder.line(hint("  ▸ Zwischenanweisung: Lauf wird unterbrochen, der Hinweis läuft als Nächstes."));
    screen.renderNow();
    turnState.controller?.abort();
  };

  /** Nächsten Queue-Eintrag starten, sobald der Tab frei ist. */
  const processQueue = (): void => {
    const tab = activeTab;
    if (!tab || exiting || queueView) return;
    if (tab.busy || tab.queuePaused || tab.queueHold || tab.queue.length === 0) {
      syncQueueUi();
      return;
    }
    const next = tab.queue.shift();
    if (!next) return;
    tab.queueIndex = Math.max(0, Math.min(tab.queueIndex, tab.queue.length - 1));
    syncQueueUi();
    startPrompt(next.text);
  };

  // ── Eingabe senden ──────────────────────────────────────────────────
  const writeUserCard = (text: string, ref?: number): void => {
    // Die Karte selbst zieht der Screen auf die volle Panelbreite.
    recorder.card(text, ref);
  };

  /** Startet eine Nachricht als normalen Turn – auch für Queue-Einträge. */
  const startPrompt = (line: string): void => {
    followUp = null;
    updateCompletions();
    historyIndex = -1;
    historyDraft = "";
    if (!line.trim()) {
      screen.renderNow();
      return;
    }
    // BTW-Notizen verschwinden beim nächsten echten Turn.
    closeAllBtw();
    history.push(line);
    screen.resetScroll();
    // Ankerpunkte für Bearbeiten/Löschen/Neu festhalten – noch vor Leerzeile und Karte.
    const turn: TurnRecord = {
      id: ++turnCounter,
      text: line,
      logIndex: screen.logSize,
      transcriptIndex: current.transcript.length,
      historyIndex: session.history.length,
      answer: "",
      checkpointId: null,
    };
    turns.push(turn);
    // Luft zwischen den Turns: eine Leerzeile vor der nächsten User-Karte.
    if (current.transcript.length > 0 && current.transcript.at(-1) !== "") recorder.line("");
    // User-Nachrichten bekommen eine dezente linke Akzentlinie.
    writeUserCard(line, turn.id);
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

    // Medien-Anhänge gehen als Message-Parts raus, Text-Pills als Kontext.
    const mediaList: MediaAttachment[] = attachments
      .filter((attachment) => attachment.media)
      .map((attachment) => ({
        id: attachment.id,
        kind: attachment.media!.kind,
        path: attachment.value,
        name: basename(attachment.value),
        mimeType: attachment.media!.mimeType,
        size: attachment.media!.size,
        source: attachment.media!.source,
        createdAt: Date.now(),
      }));
    const textAttachments = attachments.filter((attachment) => !attachment.media);

    // Smart Context aus @mentions + angehängten Pills + automatischem Projekt-Kontext.
    const mentioned = expandMentions(line, cwd);
    const pinned = expandAttachments(textAttachments, cwd, { mcpText: mcpStatusText() });
    const auto = collectAutoContext(line, cwd);
    const attachedLabels = [
      ...mentioned.attachments.map((a) => `${a.path} (~${formatTokens(a.tokens)} tok)`),
      ...pinned.attachments.map((a) => `${a.path} (~${formatTokens(a.tokens)} tok)`),
    ];
    if (attachedLabels.length > 0) {
      recorder.line(hint(`  ▸ Smart Context: ${attachedLabels.join(", ")}`));
    }
    if (auto.parts.length > 0) {
      recorder.line(hint(`  • Auto-Kontext: ${auto.parts.join(", ")} (~${formatTokens(auto.tokens)} tok)`));
    }
    const fullPrompt = [mentioned.prompt, pinned.prompt, auto.text].filter(Boolean).join("\n\n");
    // Angehängte Pills gelten für genau diese Nachricht.
    if (attachments.length > 0) {
      attachments = [];
      activeTab.attachments = attachments;
      syncContextPills();
    }
    const engine = activeTab.engine
      ? detectedHarnesses().find((entry) => entry.id === activeTab.engine && entry.installed)
      : undefined;
    const mediaNote =
      mediaList.length > 0 ? `\n\n[Medien-Anhänge: ${mediaList.map((media) => media.path).join(", ")}]` : "";
    if (engine) void runHarnessTurn(`${fullPrompt}${mediaNote}`, turn, engine);
    else void runTurn(fullPrompt, turn, mediaList);
  };

  /** Eingaben während eines laufenden Turns: Queue, Steer, /queue und /btw. */
  const handleBusyInput = (line: string): void => {
    // UI-Befehle (/mcp, /context, /queue …) öffnen ihr Modal sofort – nie an das Modell.
    if (isInstantSlashCommand(line)) {
      setInput("");
      void handleSlash(line);
      return;
    }
    if (/^\/btw(\s|$)/i.test(line)) {
      const question = line.replace(/^\/btw\s*/i, "").trim();
      setInput("");
      if (question) void runBtw(question);
      else flash("Nutzung: /btw <frage>");
      return;
    }
    enqueuePrompt(line);
    setInput("");
    flash(`▸ In Warteschlange (#${activeTab.queue.length})`);
  };

  // Bewusst nicht awaiten: Der Key-Loop muss weiterlaufen, damit Ctrl+C den Turn
  // abbrechen und /undo seine Bestätigung bekommen kann.
  const submit = (): void => {
    let line = inputValue.trim();
    // Getippte/gezogene Medien-Pfade werden zu Anhängen statt Text.
    if (line && !line.startsWith("/")) {
      const extracted = extractMediaPaths(line, { cwd });
      if (extracted.paths.length > 0) {
        for (const path of extracted.paths) attachMedia(path, "file");
        line = extracted.remaining;
        setInput("");
        if (!line) {
          screen.renderNow();
          return;
        }
      }
    }
    // /steer wird nie als normaler Turn gepostet – nur als Zwischenanweisung.
    if (/^\/steer(\s|$)/i.test(line)) {
      const text = line.replace(/^\/steer\s*/i, "").trim();
      setInput("");
      if (text) steerPrompt(text);
      else flash("Nutzung: /steer <text>");
      return;
    }
    // /plan und /build schalten den Modus – optional direkt mit Prompt.
    const modeCommand = /^\/(plan|build)(?:\s+([\s\S]*))?$/i.exec(line);
    if (modeCommand) {
      setAgentMode(modeCommand[1].toLowerCase() === "plan" ? "plan" : "build");
      const restPrompt = modeCommand[2]?.trim() ?? "";
      setInput("");
      if (!restPrompt) {
        screen.renderNow();
        return;
      }
      if (!busy) startPrompt(restPrompt);
      else handleBusyInput(restPrompt);
      return;
    }
    if (busy) {
      if (line) handleBusyInput(line);
      else flash("Antwort läuft – tippen reiht ein · Alt+Enter sofort · /btw parallel");
      screen.renderNow();
      return;
    }
    setInput("");
    // Ein neuer Nutzer-Auftrag startet das Auto-Verify-Budget neu.
    activeTab.autoVerifyRuns = 0;
    // Ein neues Thema beginnt: fertige Task-Liste sauber einklappen.
    if (activeTab.plan?.finishedAt) applyPlan(activeTab, null);
    startPrompt(line);
  };

  // ── Turn-Aktionen: Kopieren, Neu, Bearbeiten, Löschen ──────────────

  /** Kurzes Feedback unter der Eingabe (z. B. ✓ Kopiert), das sich selbst räumt. */
  const flash = (message: string): void => {
    screen.setInputHint(message);
    screen.renderNow();
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      flashTimer = null;
      if (screen.hint === message) {
        screen.setInputHint(null);
        screen.scheduleRender();
      }
    }, 1500);
  };

  // ── Queue-Modal & Shortcuts ────────────────────────────────────────
  const openQueueView = (): void => {
    queueView = {
      index: Math.max(0, Math.min(activeTab.queueIndex, activeTab.queue.length - 1)),
      mode: "list",
      draft: "",
      status: null,
    };
    screen.setOverlay((width) =>
      queueView
        ? renderQueueBox({
            items: activeTab.queue,
            paused: activeTab.queuePaused,
            hold: activeTab.queueHold,
            state: queueView,
            width,
            height: term.size().rows,
          })
        : [],
    );
    screen.renderNow();
  };

  const closeQueueView = (): void => {
    queueView = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
    processQueue();
  };

  const handleQueueKey = (key: Key): void => {
    if (!queueView) return;
    const tab = activeTab;
    if (queueView.mode === "edit") {
      switch (key.name) {
        case "escape":
          queueView.mode = "list";
          queueView.draft = "";
          break;
        case "enter": {
          const entry = tab.queue[queueView.index];
          if (entry && queueView.draft.trim()) {
            entry.text = queueView.draft.trim();
            queueView.status = "Eintrag übernommen.";
          }
          queueView.mode = "list";
          queueView.draft = "";
          break;
        }
        case "char":
          queueView.draft += key.text ?? "";
          break;
        case "paste":
          queueView.draft += (key.text ?? "").replace(/\r\n|\r|\n/g, " ");
          break;
        case "backspace":
          queueView.draft = queueView.draft.slice(0, -1);
          break;
        case "ctrl-u":
          queueView.draft = "";
          break;
        default:
          return;
      }
      screen.renderNow();
      return;
    }
    switch (key.name) {
      case "escape":
      case "ctrl-c":
        closeQueueView();
        return;
      case "up":
        queueView.index = Math.max(0, queueView.index - 1);
        break;
      case "down":
        queueView.index = Math.min(Math.max(0, tab.queue.length - 1), queueView.index + 1);
        break;
      case "char": {
        const text = (key.text ?? "").toLowerCase();
        if (text === "e") {
          const entry = tab.queue[queueView.index];
          queueView.mode = "edit";
          queueView.draft = entry?.text ?? "";
        } else if (text === "d") {
          queueView.index = removeQueueIndex(tab.queue, queueView.index);
          queueView.status = "Eintrag gelöscht.";
        } else if (text === "k") {
          queueView.index = moveQueueIndex(tab.queue, queueView.index, -1);
        } else if (text === "j") {
          queueView.index = moveQueueIndex(tab.queue, queueView.index, 1);
        } else if (text === "p") {
          tab.queuePaused = !tab.queuePaused;
          if (!tab.queuePaused) tab.queueHold = false;
          queueView.status = tab.queuePaused ? "Queue pausiert." : "Queue läuft weiter.";
        } else if (text === "c") {
          tab.queue.length = 0;
          tab.queueHold = false;
          queueView.index = 0;
          queueView.status = "Queue geleert.";
        } else {
          return;
        }
        break;
      }
      default:
        return;
    }
    syncQueueUi();
    screen.renderNow();
  };

  /** Alt+↑/↓ sortieren, Alt+X löschen, Alt+E in den Editor, Alt+Enter steer. */
  const handleQueueShortcut = (key: Key): boolean => {
    const tab = activeTab;
    if (key.name === "alt-up" || key.name === "alt-down") {
      if (tab.queue.length === 0) return true;
      tab.queueIndex = moveQueueIndex(tab.queue, tab.queueIndex, key.name === "alt-up" ? -1 : 1);
      syncQueueUi();
      screen.renderNow();
      return true;
    }
    if (key.name !== "alt") return false;
    const text = key.text ?? "";
    if (text === "\r") {
      if (inputValue.trim()) {
        const draft = inputValue;
        setInput("");
        steerPrompt(draft);
      } else {
        flash("Alt+Enter: Text eingeben, dann einschieben");
      }
      return true;
    }
    const lower = text.toLowerCase();
    if (tab.queue.length === 0) return false;
    if (lower === "x") {
      tab.queueIndex = removeQueueIndex(tab.queue, tab.queueIndex);
      if (tab.queue.length === 0) tab.queueHold = false;
      syncQueueUi();
      screen.renderNow();
      return true;
    }
    if (lower === "e") {
      const entry = tab.queue[tab.queueIndex];
      if (entry) {
        removeQueueIndex(tab.queue, tab.queueIndex);
        setInput(entry.text, entry.text.length);
        updateCompletions();
      }
      syncQueueUi();
      screen.renderNow();
      return true;
    }
    return false;
  };

  /** Schneidet Anzeige, Transkript und Modell-Verlauf ab diesem Turn ab. */
  const cutTurnsFrom = (turn: TurnRecord): void => {
    const index = turns.indexOf(turn);
    if (index < 0) return;
    turns.splice(index);
    screen.truncateLog(turn.logIndex);
    current.transcript.length = Math.min(current.transcript.length, turn.transcriptIndex);
    session.truncate(turn.historyIndex);
    persist();
  };

  // ── Checkpoints: Datei-Snapshots exakt zurückrollen ────────────────
  /** Status-Zusatz: " und 3 Datei-Änderungen rückgängig gemacht". */
  const revertSuffix = (summary: RevertSummary): string =>
    summary.files > 0
      ? ` und ${summary.files} Datei-Änderung${summary.files === 1 ? "" : "en"} rückgängig gemacht`
      : "";

  const reportFailedRevert = (summary: RevertSummary): void => {
    if (summary.failed.length > 0) recorder.line(hint(`Nicht zurückgesetzt: ${summary.failed.join(", ")}`));
  };

  /** Alle Datei-Änderungen ab (inkl.) diesem Turn zurückrollen. */
  const revertFromTurn = (turn: TurnRecord): RevertSummary => activeTab.checkpoints.revertFrom(turn.id);

  /** Nur die Datei-Änderungen eines Turns zurückrollen (Neu generieren). */
  const revertTurnFiles = (turn: TurnRecord): RevertSummary => activeTab.checkpoints.revertTurn(turn.id);

  const regenerateTurn = (turn: TurnRecord): void => {
    if (busy) {
      flash("Warte, bis die Antwort fertig ist");
      return;
    }
    if (turns.at(-1) !== turn) {
      flash("Nur die letzte Antwort lässt sich neu generieren");
      return;
    }
    // Änderungen der letzten Antwort zurücknehmen, dann dieselbe Frage neu.
    const summary = revertTurnFiles(turn);
    cutTurnsFrom(turn);
    reportFailedRevert(summary);
    recorder.line(
      kot(
        summary.files > 0
          ? `${summary.files} Datei-Änderung${summary.files === 1 ? "" : "en"} zurückgesetzt – Antwort wird neu generiert …`
          : "Antwort wird neu generiert …",
      ),
    );
    setInput(turn.text);
    submit();
  };

  const editTurn = (turn: TurnRecord): void => {
    if (busy) {
      flash("Warte, bis die Antwort fertig ist");
      return;
    }
    // Ab dieser Nachricht wird alles rückgängig gemacht – exakt vorheriger Stand.
    const summary = revertFromTurn(turn);
    cutTurnsFrom(turn);
    reportFailedRevert(summary);
    setInput(turn.text);
    updateCompletions();
    recorder.line(
      kot(
        summary.files > 0
          ? `${summary.files} Datei-Änderung${summary.files === 1 ? "" : "en"} rückgängig gemacht – Nachricht in der Eingabe.`
          : "Nachricht in die Eingabe geladen.",
      ),
    );
    screen.renderNow();
  };

  const deleteTurn = (turn: TurnRecord): void => {
    if (busy) {
      flash("Warte, bis die Antwort fertig ist");
      return;
    }
    const summary = revertFromTurn(turn);
    cutTurnsFrom(turn);
    reportFailedRevert(summary);
    recorder.line(kot(`Turn gelöscht${revertSuffix(summary)}.`));
    screen.renderNow();
  };

  // ── Nachrichten-Auswahl (Ctrl+E, /rewind, Esc Esc) ─────────────────
  const pickerRows = (): PickerRow[] =>
    turns.map((turn, index) => ({
      title: turn.text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? "(leer)",
      sub: turn.answer.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? "(keine Antwort)",
      meta: `#${index + 1}`,
      hasCheckpoint: activeTab.checkpoints.hasCheckpoint(turn.id),
    }));

  const refreshMessagePicker = (): void => {
    screen.setOverlay(
      (width) =>
        messagePicker
          ? renderMessagePicker(pickerRows(), messagePicker, width, term.size().rows)
          : [],
      null,
      // Nur die Karte ist deckend – der Chat bleibt drumherum sichtbar.
      { background: null },
    );
    screen.renderNow();
  };

  const openMessagePicker = (index = turns.length - 1): void => {
    if (busy) {
      flash("Warte, bis die Antwort fertig ist");
      return;
    }
    if (turns.length === 0) {
      flash("Noch keine Nachrichten in diesem Tab");
      return;
    }
    messagePicker = createMessagePicker(Math.max(0, Math.min(index, turns.length - 1)));
    refreshMessagePicker();
  };

  const closeMessagePicker = (): void => {
    messagePicker = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  /** Reiner Nachrichtentext ohne Rahmen/ANSI – für die Zwischenablage. */
  const turnCopyText = (turn: TurnRecord): string =>
    turn.answer ? `${turn.text}\n\n${turn.answer}` : turn.text;

  const handleMessagePickerKey = (key: Key): void => {
    if (!messagePicker) return;
    const turn = turns[messagePicker.index];
    switch (key.name) {
      case "escape":
      case "ctrl-c":
      case "ctrl-e":
        closeMessagePicker();
        return;
      case "up":
        moveMessagePicker(messagePicker, -1, turns.length);
        break;
      case "down":
        moveMessagePicker(messagePicker, 1, turns.length);
        break;
      case "enter":
        if (turn) {
          closeMessagePicker();
          const summary = revertFromTurn(turn);
          cutTurnsFrom(turn);
          reportFailedRevert(summary);
          recorder.line(kot(`Turn zurückgesetzt${revertSuffix(summary)}.`));
          screen.renderNow();
        }
        return;
      case "char": {
        const text = (key.text ?? "").toLowerCase();
        if (text === "c") {
          flash(copyToClipboard(turn ? turnCopyText(turn) : "") ? "✓ Kopiert" : "✗ Zwischenablage nicht erreichbar");
          return;
        }
        if (!turn) return;
        if (text === "e") {
          closeMessagePicker();
          editTurn(turn);
        } else if (text === "d") {
          closeMessagePicker();
          deleteTurn(turn);
        } else if (text === "r") {
          closeMessagePicker();
          regenerateTurn(turn);
        }
        return;
      }
      default:
        return;
    }
    refreshMessagePicker();
  };

  // Kontext-Menü an einer User-Karte (Rechtsklick oder Klick).
  const USER_MENU_ITEMS = [
    { label: "Kopieren", action: "copy" },
    { label: "Bearbeiten", action: "edit" },
    { label: "Löschen", action: "delete" },
  ] as const;

  const closeUserMenu = (): void => {
    userMenu = null;
    screen.setOverlay(null);
    screen.renderNow();
    showNextConfirm();
  };

  const openUserMenu = (turnId: number, x?: number, y?: number): void => {
    if (!turns.some((turn) => turn.id === turnId)) return;
    userMenu = { turnId, index: 0 };
    screen.setOverlay(
      (width) => {
        const inner = 28;
        const rows = USER_MENU_ITEMS.map((item, index) =>
          index === userMenu?.index
            ? brand.selection(padAnsi(` ▸ ${item.label}`, inner))
            : padAnsi(`   ${item.label}`, inner),
        );
        return renderBox(" NACHRICHT ", rows, inner + 2);
      },
      x !== undefined && y !== undefined ? { x, y } : null,
    );
    screen.renderNow();
  };

  const handleUserMenuKey = (key: Key): void => {
    if (!userMenu) return;
    const turn = turns.find((record) => record.id === userMenu?.turnId);
    switch (key.name) {
      case "escape":
      case "ctrl-c":
        closeUserMenu();
        return;
      case "up":
        userMenu.index = (userMenu.index - 1 + USER_MENU_ITEMS.length) % USER_MENU_ITEMS.length;
        break;
      case "down":
        userMenu.index = (userMenu.index + 1) % USER_MENU_ITEMS.length;
        break;
      case "enter": {
        const action = USER_MENU_ITEMS[userMenu.index].action;
        closeUserMenu();
        if (!turn) return;
        if (action === "copy") {
          flash(copyToClipboard(turn.text) ? "✓ Kopiert" : "✗ Zwischenablage nicht erreichbar");
        } else if (action === "edit") editTurn(turn);
        else deleteTurn(turn);
        return;
      }
      default:
        return;
    }
    screen.renderNow();
  };

  /** Ein Klick auf eine Pill oder User-Karte. */
  const handlePill = (pill: ScreenPill, x?: number, y?: number): void => {
    if (pill.action === "user-menu") {
      openUserMenu(pill.ref, x, y);
      return;
    }
    if (pill.action === "close-btw") {
      btwControllers.get(pill.ref)?.abort();
      btwControllers.delete(pill.ref);
      screen.clearBtw();
      screen.renderNow();
      return;
    }
    if (pill.action === "open-media" || pill.action === "play-media" || pill.action === "open-folder") {
      const media = activeTab.mediaLibrary.find((entry) => entry.id === pill.ref);
      if (!media) return;
      if (pill.action === "open-media") openExternally(media.path);
      else if (pill.action === "open-folder") openExternally(dirname(media.path));
      else playMedia(media);
      return;
    }
    const turn = turns.find((record) => record.id === pill.ref);
    if (pill.action === "copy-code") {
      const code = screen.payloadFor(pill.ref);
      if (code === undefined) return;
      flash(copyToClipboard(code) ? "✓ Kopiert" : "✗ Zwischenablage nicht erreichbar");
      return;
    }
    if (!turn) return;
    if (pill.action === "copy-answer") {
      flash(copyToClipboard(turn.answer) ? "✓ Kopiert" : "✗ Zwischenablage nicht erreichbar");
      return;
    }
    // Fertigen Plan direkt im Build Mode umsetzen.
    if (pill.action === "run-plan") {
      setAgentMode("build");
      setInput(`Setze diesen Plan um:\n\n${turn.answer}`.trim());
      submit();
      return;
    }
    if (pill.action === "regen-answer") regenerateTurn(turn);
    else if (pill.action === "delete-answer") deleteTurn(turn);
  };

  // ── Tasten ─────────────────────────────────────────────────────────
  /** Snapshot vor einer Textänderung – Basis für Ctrl+Z / Ctrl+Y. */
  const pushInputUndo = (): void => {
    inputUndoStack.push({ value: inputValue, cursor, anchor: selectionAnchor });
  };

  /** Cursor bewegen; mit extend (Shift) bleibt/startet die Auswahl. */
  const moveCursor = (target: number, extend = false): void => {
    const next = Math.max(0, Math.min(target, inputValue.length));
    if (extend) {
      const moved = extendSelection(cursor, selectionAnchor, next);
      setInput(inputValue, moved.cursor, moved.anchor);
    } else {
      setInput(inputValue, next, null);
    }
  };

  /** Ersetzt eine aktive Auswahl (Ctrl+A) oder fügt am Cursor ein. */
  const insertText = (text: string): void => {
    pushInputUndo();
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
    pushInputUndo();
    setInput(inputValue.slice(0, range.start) + inputValue.slice(range.end), range.start, null);
    return true;
  };

  /** Ausstehende History-Entscheidung verwerfen – jede andere Taste gewinnt. */
  const cancelEdgeArrow = (): void => {
    if (!edgeArrowTimer) return;
    clearTimeout(edgeArrowTimer);
    edgeArrowTimer = null;
  };

  /** History blättern – ausschließlich für bewusste einzelne Tastendrücke. */
  const browseHistory = (direction: -1 | 1): void => {
    if (direction === -1) {
      if (history.length === 0) return;
      if (historyIndex === -1) {
        historyDraft = inputValue;
        historyIndex = history.length - 1;
      } else if (historyIndex > 0) {
        historyIndex--;
      }
      setInput(history[historyIndex] ?? "");
    } else {
      if (historyIndex === -1) return;
      if (historyIndex < history.length - 1) {
        historyIndex++;
        setInput(history[historyIndex] ?? "");
      } else {
        historyIndex = -1;
        setInput(historyDraft);
      }
    }
    screen.scheduleRender();
  };

  /**
   * Pfeil hoch/runter am Rand des Textfelds: Ein einzelner Druck blättert in
   * der History; kommt < 60 ms später noch einer oder folgt er < 150 ms nach
   * einem Mausrad-Event (Terminal sendet dann Pfeile), scrollt die Folge
   * stattdessen nur den Chat.
   */
  const ARROW_BURST_MS = 60;
  const WHEEL_BURST_MS = 150;
  const edgeArrow = (direction: -1 | 1): void => {
    const now = Date.now();
    const burst = now - lastEdgeArrowAt < ARROW_BURST_MS || now - lastWheelAt < WHEEL_BURST_MS;
    lastEdgeArrowAt = now;
    if (!inputValue && historyIndex === -1) {
      if (burst) {
        cancelEdgeArrow();
        // Auch das erste, zurückgehaltene Event scrollen (2 Rasten à 6 Zeilen).
        screen.scrollLines(direction === -1 ? 12 : -12, true);
        return;
      }
      // Einzeldruck: nach kurzer Prüfpause entscheiden, ob ein Burst folgt.
      cancelEdgeArrow();
      edgeArrowDirection = direction;
      edgeArrowTimer = setTimeout(() => {
        edgeArrowTimer = null;
        browseHistory(edgeArrowDirection);
      }, ARROW_BURST_MS);
      return;
    }
    browseHistory(direction);
  };

  const handleEditKey = async (key: Key): Promise<void> => {
    // Jede andere Taste beendet eine ausstehende History-/Scroll-Entscheidung.
    if (key.name !== "up" && key.name !== "down") cancelEdgeArrow();
    // Andere Tasten beenden eine Chat-Textauswahl (Ctrl+C kopiert sie vorher).
    if (key.name !== "ctrl-c" && screen.hasChatSelection) screen.clearChatSelection();

    // @-Context-Dropdown: Pfeile wählen, Tab/Enter übernimmt, Esc schließt.
    if (mentionMenu) {
      if (key.name === "down" || key.name === "up") {
        cancelEdgeArrow();
        const delta = key.name === "down" ? 1 : -1;
        mentionMenu.index =
          (mentionMenu.index + delta + mentionMenu.items.length) % mentionMenu.items.length;
        screen.setInputMenu(renderMentionMenu());
        screen.scheduleRender();
        return;
      }
      if (key.name === "tab" || key.name === "enter") {
        acceptContextItem();
        screen.scheduleRender();
        return;
      }
      if (key.name === "escape") {
        closeMentionMenu();
        screen.scheduleRender();
        return;
      }
    }

    // Slash-Menü: Pfeile wählen, Tab setzt ein, Enter führt sofort aus.
    if (slashMenu && slashMenu.items.length > 0) {
      if (key.name === "up" || key.name === "down") {
        slashMenu.index = moveSlashIndex(slashMenu.index, key.name === "down" ? 1 : -1, slashMenu.items.length);
        screen.setInputMenu(renderSlashMenu(slashMenu.items, slashMenu.index));
        screen.scheduleRender();
        return;
      }
      if (key.name === "tab" || key.name === "enter") {
        const command = slashMenu.items[slashMenu.index].command;
        if (key.name === "tab") {
          setInput(`/${command} `);
          screen.scheduleRender();
        } else {
          setInput(`/${command}`);
          submit();
        }
        return;
      }
    }

    switch (key.name) {
      case "f1":
        // Sicherer Alternativ-Trigger zur Befehlspalette (falls Ctrl+K lokal hängt).
        openPalette();
        break;
      case "char":
        // "/" wird ganz normal ins Textfeld getippt – Slash-Commands tippen
        // und senden direkt in der Eingabe (Palette nur über Ctrl+K/F1//commands).
        insertText(key.text ?? "");
        historyIndex = -1;
        break;
      case "paste": {
        // Mehrzeiliges Einfügen bleibt mehrzeilig – nur CRLF normalisieren.
        const text = (key.text ?? "").replace(/\r\n|\r/g, "\n");
        // Drag & Drop / kopierte Pfade werden zu Medien-Anhängen statt Text.
        const extracted = extractMediaPaths(text, { cwd });
        for (const path of extracted.paths) attachMedia(path, "file");
        if (extracted.remaining || extracted.paths.length === 0) insertText(extracted.remaining);
        break;
      }
      case "ctrl-v":
        // Windows-Clipboard: Bild (z. B. Win+Shift+S) als PNG anhängen, sonst Text.
        pasteFromClipboard();
        break;
      case "alt": {
        const altText = key.text ?? "";
        // Alt+V ist der zuverlässige Weg für Clipboard-Bilder, wenn Ctrl+V als Paste kommt.
        if (altText.toLowerCase() === "v") {
          pasteFromClipboard();
          break;
        }
        // Alt+A: Zugriffs-Popup (ask/auto/full) direkt an der Eingabe öffnen.
        if (altText.toLowerCase() === "a") {
          openPermissionMenu();
          break;
        }
        // Alt+S: Markieren im Chat per Maus umschalten.
        if (altText.toLowerCase() === "s") {
          setChatSelectMode(!chatSelectMode);
          break;
        }
        // Alt+M: Build/Plan Mode umschalten (Tab bei leerer Eingabe ebenso).
        if (altText.toLowerCase() === "m") {
          setAgentMode(activeTab.mode === "plan" ? "build" : "plan");
          break;
        }
        // Alt+Backspace: letzte Kontext-Pill entfernen (Cursor am Anfang).
        if ((altText === "\x7f" || altText === "\b" || altText === "\x08") && cursor === 0 && attachments.length > 0) {
          detachContext(attachments[attachments.length - 1].id);
        }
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
        // Leere Eingabe: Backspace entfernt die letzte Kontext-Pill.
        if (cursor === 0 && inputValue.length === 0 && attachments.length > 0) {
          detachContext(attachments[attachments.length - 1].id);
          break;
        }
        if (cursor === 0) break;
        pushInputUndo();
        const start = graphemesBefore(inputValue, cursor);
        setInput(inputValue.slice(0, start) + inputValue.slice(cursor), start);
        break;
      }
      case "delete": {
        if (deleteSelection()) break;
        if (cursor >= inputValue.length) break;
        pushInputUndo();
        const length = graphemeAt(inputValue, cursor);
        setInput(inputValue.slice(0, cursor) + inputValue.slice(cursor + length), cursor);
        break;
      }
      case "ctrl-backspace": {
        if (deleteSelection()) break;
        if (cursor === 0) break;
        pushInputUndo();
        const start = previousWordBoundary(inputValue, cursor);
        setInput(inputValue.slice(0, start) + inputValue.slice(cursor), start);
        break;
      }
      case "ctrl-delete": {
        if (deleteSelection()) break;
        if (cursor >= inputValue.length) break;
        pushInputUndo();
        const end = nextWordBoundary(inputValue, cursor);
        setInput(inputValue.slice(0, cursor) + inputValue.slice(end), cursor);
        break;
      }
      // ── Bewegung ohne Shift: bestehende Auswahl wird aufgehoben ──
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
        moveCursor(previousWordBoundary(inputValue, cursor));
        break;
      case "ctrl-right":
        moveCursor(nextWordBoundary(inputValue, cursor));
        break;
      case "home":
        moveCursor(lineStart(inputValue, cursor));
        break;
      case "end":
        // Leere Eingabe + hochgescrollter Chat: zurück zum Neuesten.
        if (!inputValue && screen.scrolledBack > 0) {
          screen.resetScroll();
          screen.renderNow();
          break;
        }
        moveCursor(lineEnd(inputValue, cursor));
        break;
      // ── Shift+…: Auswahl erweitern (Anker bleibt am Startpunkt) ──
      case "shift-left":
        moveCursor(cursor > 0 ? graphemesBefore(inputValue, cursor) : cursor, true);
        break;
      case "shift-right":
        moveCursor(cursor < inputValue.length ? cursor + graphemeAt(inputValue, cursor) : cursor, true);
        break;
      case "ctrl-shift-left":
        moveCursor(previousWordBoundary(inputValue, cursor), true);
        break;
      case "ctrl-shift-right":
        moveCursor(nextWordBoundary(inputValue, cursor), true);
        break;
      case "shift-up": {
        // Mehrzeilig: vertikal; einzeilig: bis zum Zeilenanfang markieren.
        moveCursor(verticalTarget(inputValue, cursor, -1) ?? lineStart(inputValue, cursor), true);
        break;
      }
      case "shift-down": {
        moveCursor(verticalTarget(inputValue, cursor, 1) ?? lineEnd(inputValue, cursor), true);
        break;
      }
      case "shift-home":
        moveCursor(lineStart(inputValue, cursor), true);
        break;
      case "shift-end":
        moveCursor(lineEnd(inputValue, cursor), true);
        break;
      case "ctrl-e":
        // Leere Eingabe: Nachrichten-Auswahl; sonst Zeilenende wie gewohnt.
        if (!inputValue) openMessagePicker();
        else moveCursor(lineEnd(inputValue, cursor));
        break;
      case "ctrl-z": {
        // Undo für die Eingabebox.
        const previous = inputUndoStack.undo({ value: inputValue, cursor, anchor: selectionAnchor });
        if (previous) setInput(previous.value, previous.cursor, previous.anchor);
        break;
      }
      case "ctrl-y": {
        // Redo, solange es etwas zu wiederholen gibt – sonst letzte Antwort kopieren.
        const next = inputUndoStack.redo({ value: inputValue, cursor, anchor: selectionAnchor });
        if (next) {
          setInput(next.value, next.cursor, next.anchor);
          break;
        }
        const last = turns.at(-1);
        if (last?.answer) {
          flash(copyToClipboard(last.answer) ? "✓ Kopiert" : "✗ Zwischenablage nicht erreichbar");
        } else {
          flash("Nichts zum Wiederholen oder Kopieren");
        }
        break;
      }
      case "ctrl-a":
        // Alles auswählen – Tippen oder Löschen ersetzt die Auswahl.
        setInput(inputValue, inputValue.length, 0);
        break;
      case "up": {
        // Erst innerhalb der visuellen Zeilen wandern (auch bei Umbruch),
        // erst am oberen Rand geht es in die Prompt-Historie.
        const moved = visualVerticalTarget(inputValue, cursor, -1, screen.inputWidth, desiredColumn);
        if (moved) {
          desiredColumn = moved.desiredCol;
          setInput(inputValue, moved.index, null, true);
          break;
        }
        edgeArrow(-1);
        break;
      }
      case "down": {
        const moved = visualVerticalTarget(inputValue, cursor, 1, screen.inputWidth, desiredColumn);
        if (moved) {
          desiredColumn = moved.desiredCol;
          setInput(inputValue, moved.index, null, true);
          break;
        }
        edgeArrow(1);
        break;
      }
      case "ctrl-u": {
        // Aktuelle Zeile leeren (Anfang bis Ende der Zeile).
        const start = lineStart(inputValue, cursor);
        pushInputUndo();
        setInput(inputValue.slice(0, start) + inputValue.slice(lineEnd(inputValue, cursor)), start);
        break;
      }
      case "tab": {
        // Priorität: /-Command → @-Datei → Follow-up-Vorschlag.
        const slash = slashCompletion(inputValue);
        if (slash) {
          setInput(slash.completed, slash.completed.length);
          break;
        }
        const mention = mentionCompletion(inputValue, cursor, projectIndexFor(cwd).files());
        if (mention) {
          setInput(mention.completed, mention.start + 1 + mention.matches[0].length);
          break;
        }
        if (!inputValue && followUp) {
          setInput(followUp, followUp.length);
          followUp = null;
        } else if (!inputValue) {
          // Leere Eingabe: Tab wechselt Build/Plan (Shift+Tab bleibt für Tabs).
          setAgentMode(activeTab.mode === "plan" ? "build" : "plan");
        }
        break;
      }
      case "ctrl-l":
        screen.invalidate();
        break;
      case "ctrl-p":
        openSettings();
        break;
      case "ctrl-k":
        openPalette();
        break;
      case "page-up":
        screen.scrollBy(1, true);
        return;
      case "page-down":
        screen.scrollBy(-1, true);
        return;
      case "escape":
        if (selectionRange()) {
          setInput(inputValue, cursor);
          lastEscapeAt = 0;
        } else if (!inputValue && Date.now() - lastEscapeAt < 500) {
          // Esc Esc bei leerer Eingabe: Nachrichten-Auswahl (/rewind).
          lastEscapeAt = 0;
          openMessagePicker();
        } else {
          lastEscapeAt = Date.now();
          screen.resetScroll();
        }
        break;
      case "ctrl-x": {
        // Ausschneiden: Auswahl oder – ohne Auswahl – die aktuelle Zeile.
        const range = selectionRange();
        if (range) {
          // Erst kopieren, nur bei Erfolg löschen – kein Datenverlust.
          if (!copyToClipboard(inputValue.slice(range.start, range.end))) {
            flash("✗ Zwischenablage nicht erreichbar");
            break;
          }
          pushInputUndo();
          setInput(inputValue.slice(0, range.start) + inputValue.slice(range.end), range.start, null);
          flash("✓ Ausgeschnitten");
        } else {
          const start = lineStart(inputValue, cursor);
          const end = lineEnd(inputValue, cursor);
          if (end > start) {
            if (!copyToClipboard(inputValue.slice(start, end))) {
              flash("✗ Zwischenablage nicht erreichbar");
              break;
            }
            pushInputUndo();
            setInput(inputValue.slice(0, start) + inputValue.slice(end), start, null);
            flash("✓ Zeile ausgeschnitten");
          }
        }
        break;
      }
      case "ctrl-c": {
        // Mit Auswahl: kopieren (nie den Agenten abbrechen). Sonst wie bisher.
        const range = selectionRange();
        if (range) {
          copyToClipboard(inputValue.slice(range.start, range.end));
          flash("✓ Kopiert");
          break;
        }
        // Chat-Text markiert? Dann kopieren statt Eingabe leeren/abbrechen.
        if (screen.hasChatSelection) {
          const selected = screen.selectedChatText();
          screen.clearChatSelection();
          if (selected) flash(copyToClipboard(selected) ? "Kopiert" : "Zwischenablage nicht erreichbar");
          else screen.scheduleRender();
          break;
        }
        if (inputValue) {
          setInput("");
        } else {
          exiting = true;
        }
        break;
      }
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
  // Fremde SDK-Ausgaben (console.warn/stderr, z. B. „AI SDK Warning“) landen
  // im Debug-Log statt mitten im TUI-Grid – nur während der Alt-Screen aktiv ist.
  const disposeConsoleGuard = installConsoleGuard();
  // Bei jeder Größenänderung neu layouten – doppelt entprellt, weil Windows
  // Terminal beim Maximieren mehrere Events feuert und die neuen Werte oft
  // erst nach dem ersten Event bereitstehen. `screen.resetView()` verwirft den
  // kompletten Frame-Puffer (2J/3J/H) und ruft compose() mit der neuen Breite/
  // Höhe auf – Tab-Leiste, Chat, Sidebar und Footer rechnen sich also
  // vollständig neu, statt nur den alten Buffer neu zu flushen.
  let lastKnownSize = readTerminalSize();
  const reflowAfterResize = (): void => {
    if (exiting) return;
    lastKnownSize = readTerminalSize();
    if (resizeTimer) clearTimeout(resizeTimer);
    if (resizeLateTimer) clearTimeout(resizeLateTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      // Erst nach der Fenster-Animation sind die finalen Maße da.
      lastKnownSize = readTerminalSize();
      screen.resetView();
    }, 40);
    resizeLateTimer = setTimeout(() => {
      resizeLateTimer = null;
      lastKnownSize = readTerminalSize();
      screen.resetView();
    }, 150);
  };
  const offResize = term.onResizeEvent(reflowAfterResize);
  // Watchdog: Windows Terminal / ConPTY feuert beim Maximieren oder
  // Verkleinern oft gar kein resize-Event – dann bleibt die TUI in der alten
  // Größe oben links hängen. Alle 120 ms aktiv nachfragen (unref: hält den
  // Prozess nicht offen) und bei Änderung das komplette Layout neu bauen.
  sizeWatchdog = setInterval(() => {
    if (exiting) return;
    const size = readTerminalSize();
    if (size.columns === lastKnownSize.columns && size.rows === lastKnownSize.rows) return;
    lastKnownSize = size;
    reflowAfterResize();
  }, 120);
  sizeWatchdog.unref?.();
  // Änderungen nur gedrosselt auffrischen (10-s-Cache in git.ts) – jeder
  // git-Aufruf ist unter Windows ein potenzielles Konsolenfenster.
  changesInterval = setInterval(() => {
    if (!busy && !exiting) refreshChanges();
  }, 15_000);
  // Dienste gedrosselt im Hintergrund prüfen (Ollama-Liveness) statt pro Frame.
  servicesInterval = setInterval(() => {
    if (busy || exiting) return;
    void checkOllama(config)
      .then((status) => {
        if (exiting) return;
        const index = services.findIndex((service) => service.name === "Ollama");
        if (index < 0) return;
        const before = services[index];
        if (before.ok === status.ok && before.detail === status.detail) return;
        services[index] = status;
        refreshContextServices();
      })
      .catch(() => {
        // Statusprüfung ist optional – niemals den Chat stören.
      });
  }, 10_000);
  updateCompletions();
  screen.renderNow();
  // Erster Frame steht – jetzt Markdown/Highlighting im Hintergrund nachladen,
  // damit der Start nicht auf die schweren Renderer-Importe wartet.
  void warmRenderer();
  // Update-Check im Hintergrund – der Startscreen zeigt den Hinweis, wenn es etwas Neues gibt.
  refreshUpdateInfo();

  // First-Run: ohne lokales Modell und ohne Cloud-Key direkt ins Onboarding.
  if (setupAfterStart || (await needsFirstRunSetup(config))) void openOnboarding();

  // MCP: Configs laden und alle Server im Hintergrund verbinden (startTui legt die Datei an).
  void mcpManager.init();
  const disposeMcpCleanup = mcpManager.installProcessCleanup();

  // Dienste-Status im Hintergrund prüfen (Ollama, Git, Ripgrep, MCP).
  void detectServices(config, cwd)
    .then((detected) => {
      services = detected;
      // SOUL.md/AGENTS.md erscheinen als eigene Einträge unter DIENSTE.
      refreshContextServices();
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
    // Ctrl+Tab fängt Windows Terminal oft selbst ab – Alt+Links/Rechts und
    // Ctrl+PageUp/Down sind die zuverlässigen Alternativen.
    if (key.name === "ctrl-tab" || key.name === "ctrl-page-down" || key.name === "alt-right") {
      cycleTab(1);
      return true;
    }
    if (key.name === "ctrl-page-up" || key.name === "backtab" || key.name === "alt-left") {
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
    if (!mouse) return;
    // Mausrad: Bit 64 im Button-Code, Richtung im niedersten Bit – auch mit
    // Shift/Ctrl-Modifiern und unabhängig davon, ob das Terminal M oder m sendet.
    const wheel = wheelDirection(mouse.button);
    if (wheel !== 0) {
      // Merken: direkt danach kommende Pfeile sind Mausrad, keine History.
      lastWheelAt = Date.now();
      cancelEdgeArrow();
      if (settingsView || permissionMenu || effortMenu) return;
      if (diffView) {
        scrollDiffView(diffView, wheel * 3, term.size().rows);
        screen.renderNow();
        return;
      }
      if (screen.isEmptyState) return;
      // Nur im linken Chat-Bereich scrollen, nicht über der Sidebar.
      if (!screen.inChatArea(mouse.x - 1)) return;
      // 6 Zeilen pro Raste (feiner geht es über die Scrollbar-Pfeile);
      // deferred: mehrere Wheel-Events desselben Fensters ergeben einen Frame.
      screen.scrollLines(wheel * 6, true);
      return;
    }
    // Motion-Events (nur während eines Zuges aktiv): Thumb bzw. Textauswahl folgen.
    if ((mouse.button & 32) !== 0 && (mouse.button & 64) === 0) {
      if (screen.scrollbarDragging) screen.scrollbarDragTo(mouse.x - 1, mouse.y - 1);
      else if (screen.hasChatSelection) screen.extendChatSelection(mouse.x - 1, mouse.y - 1);
      return;
    }
    if (mouse.release) {
      // Thumb losgelassen: Motion-Meldungen wieder abschalten.
      if (screen.scrollbarDragging) {
        screen.scrollbarRelease();
        term.setMouseMotion(false);
      } else if (screen.hasChatSelection) {
        // Markierten Chat-Text kopieren – ein leerer Klick hebt nur auf.
        const selected = screen.selectedChatText();
        screen.clearChatSelection();
        term.setMouseMotion(false);
        if (selected) flash(copyToClipboard(selected) ? "Kopiert" : "Zwischenablage nicht erreichbar");
        else screen.scheduleRender();
      }
      return;
    }

    // Menü über der Eingabe (Slash-Befehle oder @-Dateien): Zeile anklicken.
    if (!screen.overlayOpen && mouse.button === 0) {
      const menuRow = screen.inputMenuAt(mouse.x - 1, mouse.y - 1);
      if (menuRow !== null) {
        if (mentionMenu) {
          if (menuRow < mentionMenu.items.length) {
            mentionMenu.index = menuRow;
            acceptContextItem();
            screen.scheduleRender();
          }
        } else if (slashMenu && menuRow < slashMenu.items.length) {
          setInput(`/${slashMenu.items[menuRow].command}`);
          submit();
        }
        return;
      }
    }

    // Offene Denktiefe-Karte: Klick auf eine Stufe übernimmt sie.
    if (effortMenu) {
      if (mouse.button !== 0) return;
      const index = effortMenuHitTest(mouse.x - 1, mouse.y - 1, term.size().columns, effortMenu);
      if (index === null) return;
      chooseEffort(EFFORT_OPTIONS[index].id);
      return;
    }

    // Offenes Zugriffs-Popup: Klick auf eine Option übernimmt sie.
    if (permissionMenu) {
      if (mouse.button !== 0) return;
      const index = permissionMenuHitTest(mouse.x - 1, mouse.y - 1, term.size().columns, permissionMenu);
      if (index === null) return;
      permissionMenu.index = index;
      choosePermission(PERMISSION_OPTIONS[index].id);
      return;
    }

    // Zugriffs-Pill an der Eingabebox öffnet das Popup.
    if (mouse.button === 0 && screen.permissionAt(mouse.x - 1, mouse.y - 1)) {
      openPermissionMenu();
      return;
    }

    // Mode-Pill (Build/Plan) direkt unter der Eingabe umschalten.
    if (mouse.button === 0 && screen.modeAt(mouse.x - 1, mouse.y - 1)) {
      setAgentMode(activeTab.mode === "plan" ? "build" : "plan");
      return;
    }

    // Offenes Einstellungs-Modal: Klick auf Reiter, Option, Footer oder daneben.
    // Die Auswertung nutzt exakt das Layout des Renderings (settingsMouseClick).
    if (settingsView) {
      if (mouse.button !== 0) return;
      const size = term.size();
      const result = settingsMouseClick(
        mouse.x - 1,
        mouse.y - 1,
        size.columns,
        size.rows,
        settingsView,
        settingsValues(),
      );
      if (!result) return;
      if (result.kind === "outside") {
        // Klick außerhalb der Karte schließt das Modal sauber.
        closeSettings();
        return;
      }
      if (result.kind === "section") {
        settingsView.section = result.index;
        settingsView.row = 0;
        refreshSettingsOverlay();
        screen.renderNow();
        return;
      }
      if (result.kind === "footer") {
        // Alles ist bereits gespeichert – der Button schließt nur.
        closeSettings();
        return;
      }
      settingsView.row = result.index;
      void runSettingsActions(result.actions);
      return;
    }

    // Footer-Umschalter [Markieren: AUS/AN] ist immer klickbar.
    if (mouse.button === 0 && screen.selectAt(mouse.x - 1, mouse.y - 1)) {
      setChatSelectMode(!chatSelectMode);
      return;
    }

    // Scrollbar am rechten Chat-Rand und ↓ Zum Neuesten (nur ohne Overlay).
    if (!screen.overlayOpen && mouse.button === 0) {
      if (screen.latestClick(mouse.x - 1, mouse.y - 1)) return;
      if (screen.scrollbarClick(mouse.x - 1, mouse.y - 1)) {
        // Thumb gedrückt: Motion-Meldungen bis zum Loslassen einschalten.
        if (screen.scrollbarDragging) term.setMouseMotion(true);
        return;
      }
    }

    // Linksklick auf eine Kontext-Pill ([× @datei · 1.2k tok]) entfernt sie.
    if (mouse.button === 0) {
      const pillId = screen.contextPillAt(mouse.x - 1, mouse.y - 1);
      if (pillId !== null) {
        detachContext(pillId);
        return;
      }
    }

    // Links- oder Rechtsklick auf Pills / User-Karten (Rechtsklick nur dort).
    if (mouse.button === 0 || mouse.button === 2) {
      const pill = screen.pillAt(mouse.x - 1, mouse.y - 1);
      if (pill && (mouse.button === 0 || pill.action === "user-menu")) {
        handlePill(pill, mouse.x - 1, mouse.y - 1);
        return;
      }
    }
    if (mouse.button !== 0) return;

    // Text im Chat mit der linken Taste ziehen: nur im Markieren-Modus und nur
    // im linken Chat-Bereich (Scrollbar/Pills kamen vorher und bleiben klickbar).
    if (chatSelectMode && screen.beginChatSelection(mouse.x - 1, mouse.y - 1)) {
      term.setMouseMotion(true);
      return;
    }

    // Startscreen: Klick auf die Schnellstart-Hints (Befehle, Modelle, Provider, @).
    // Wichtig: ohne Treffer NICHT returnen – sonst schluckt ein leerer Tab
    // jeden Klick, auch auf die Tab-Leiste (man hängt im neuen Tab fest).
    if (screen.isEmptyState) {
      const action = screen.emptyActionAt(mouse.x - 1, mouse.y - 1);
      if (action) {
        if (action === "palette") openPalette();
        else if (action === "settings") openSettings();
        else if (action === "models") openHub("cloud");
        else if (action === "connect") openConnectModal();
        else if (action === "setup") openSetupWizard();
        else if (action === "mention") {
          setInput(`${inputValue}@`, cursor + 1);
          screen.renderNow();
        }
        return;
      }
    }

    // Sidebar: Klick auf ÄNDERUNGEN öffnet den Diff-Viewer.
    if (screen.changesAt(mouse.x - 1, mouse.y - 1)) {
      openDiffView();
      return;
    }

    // Tab-Leiste: alle drei Zeilen (Goldlinien + Beschriftung) sind klickbar –
    // ein Klick irgendwo auf den Tab wechselt sofort dorthin.
    if (!isTabBarRow(mouse.y)) return;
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

      // Falls Windows Terminal die Größe ohne resize-Event ändert: voller Reset.
      if (term.takeResized()) screen.resetView();

      if (confirmResolver) {
        if (key.name === "char" && (key.text === "j" || key.text === "y")) resolveConfirm("yes");
        else if (key.name === "char" && key.text === "n") resolveConfirm("no");
        else if (key.name === "char" && key.text === "a" && screen.confirm?.allowAlways) resolveConfirm("always");
        else if (key.name === "enter") resolveConfirm("yes");
        else if (key.name === "escape" || key.name === "ctrl-c") resolveConfirm("no");
        continue;
      }

      // Willkommens-Karte beim Erststart: modal, Maus und Tastatur.
      if (onboarding) {
        if (key.name === "mouse") handleOnboardingMouse(key);
        else applyOnboarding(handleOnboardingKey(onboarding, key));
        continue;
      }

      // Offene Rückfrage des Agenten: Karte ist modal, alle Tasten gehören ihr.
      if (askState) {
        if (key.name === "mouse") {
          handleAskMouse(key);
        } else {
          const action = handleAskKey(askState, key);
          if (action?.type === "done") finishAsk(action.answers);
          else if (action?.type === "cancel") finishAsk(null);
          else screen.renderNow();
        }
        continue;
      }

      // Overlays fangen alle Tasten.
      if (setupWizard) {
        await handleSetupWizardKey(key);
        continue;
      }
      if (userMenu) {
        // Klick irgendwo schließt das Menü, Tasten navigieren es.
        if (key.name === "mouse") closeUserMenu();
        else handleUserMenuKey(key);
        continue;
      }
      if (messagePicker) {
        handleMessagePickerKey(key);
        continue;
      }
      if (sessionPicker) {
        handleSessionPickerKey(key);
        continue;
      }
      if (newTabPrompt !== null) {
        handleNewTabPromptKey(key);
        continue;
      }
      if (initPrompt) {
        handleInitPromptKey(key);
        continue;
      }
      if (keyPrompt) {
        await handleKeyPromptKey(key);
        continue;
      }
      if (connectState) {
        await handleConnectModalKey(key);
        continue;
      }
      if (soulView) {
        await handleSoulKey(key);
        continue;
      }
      if (memoryView) {
        await handleMemoryKey(key);
        continue;
      }
      if (contextView) {
        await handleContextKey(key);
        continue;
      }
      if (mcpView) {
        await handleMcpViewKey(key);
        continue;
      }
      if (mediaView) {
        handleMediaViewKey(key);
        continue;
      }
      if (queueView) {
        handleQueueKey(key);
        continue;
      }
      if (diffView) {
        handleDiffKey(key);
        continue;
      }
      // Commit-Karte: Enter committet, P committet + pusht, E bearbeitet, Esc bricht ab.
      if (commitView) {
        await handleCommitKey(key);
        continue;
      }
      if (harnessView) {
        handleHarnessKey(key);
        continue;
      }
      if (shipView) {
        handleShipKey(key);
        continue;
      }
      if (hub) {
        await handleHubKey(key);
        continue;
      }
      if (effortMenu && key.name !== "mouse") {
        handleEffortMenuKey(key);
        continue;
      }
      if (permissionMenu && key.name !== "mouse") {
        handlePermissionMenuKey(key);
        continue;
      }
      // Maus-Events müssen zum Klick-Handler durch – nur Tasten gehen ans Modal.
      if (settingsView && key.name !== "mouse") {
        handleSettingsViewKey(key);
        continue;
      }
      if (palette) {
        await handlePaletteKey(key);
        continue;
      }

      // Maus: Klick auf Tab, × oder + (nur dort gibt es Hit-Regionen).
      if (key.name === "mouse") {
        handleMouse(key);
        continue;
      }

      // Globale Tab-Shortcuts funktionieren auch, während ein Turn läuft.
      if (await handleTabShortcut(key)) continue;

      // Queue-Shortcuts (Alt+↑/↓, Alt+X, Alt+E, Alt+Enter) – auch während eines Turns.
      if (handleQueueShortcut(key)) continue;

      if (busy) {
        // Ctrl+C mit markiertem Text kopiert nur – der Run läuft weiter.
        if (key.name === "ctrl-c" && selectionRange()) {
          await handleEditKey(key);
          continue;
        }
        // Ctrl+C und Esc brechen den Lauf ab; die Queue bleibt erhalten.
        if ((key.name === "ctrl-c" || key.name === "escape") && turnState.controller) {
          // Esc schließt zuerst ein offenes @-Menü oder eine Auswahl.
          if (key.name === "escape" && (mentionMenu || selectionRange())) {
            await handleEditKey(key);
            continue;
          }
          screen.setStatus("Bricht ab…");
          screen.renderNow();
          turnState.controller.abort();
          continue;
        }
        // Tippen bleibt offen: Enter reiht in die Queue ein, Alt+Enter steert.
        await handleEditKey(key);
        continue;
      }

      if (slashBusy) continue;
      await handleEditKey(key);
    }
  } finally {
    // 1) Alle Timer, Intervals und Input-Handles stoppen.
    offResize();
    if (sizeWatchdog) clearInterval(sizeWatchdog);
    if (changesInterval) clearInterval(changesInterval);
    if (servicesInterval) clearInterval(servicesInterval);
    if (changesTimer) clearTimeout(changesTimer);
    if (subAgentTimer) clearInterval(subAgentTimer);
    if (flashTimer) clearTimeout(flashTimer);
    if (resizeTimer) clearTimeout(resizeTimer);
    if (resizeLateTimer) clearTimeout(resizeLateTimer);
    cancelEdgeArrow();
    process.removeListener("exit", onExit);

    // 2) Eingabe sofort freigeben: Raw Mode aus, Maus/Paste/Cursor/Alt-Screen
    //    zurücksetzen und stdin-Listener lösen – bevor irgendetwas awaitet.
    //    Sonst bliebe das Terminal bei einem hängenden Cleanup im Raw Mode.
    screen.setConfirm(null);
    screen.dispose();
    term.dispose();
    disposeConsoleGuard();

    // 3) Laufende Turns (inkl. Sub-Agents) abbrechen, Tabs sichern, MCP schließen.
    for (const controller of raceControllers.values()) controller.abort();
    raceControllers.clear();
    for (const controller of btwControllers.values()) controller.abort();
    btwControllers.clear();
    for (const tab of tabs) tab.controller?.abort();
    for (const tab of tabs) persistTab(tab);
    disposeMcpCleanup();
    await mcpManager.closeAll();
    resetTabTitle();
    setUiOutput(null);
    process.stdout.write(`${kot("Bis bald!")}\n`);

    // 4) Nach dem Aufräumen deterministisch terminieren: kein hängendes
    //    Handle, das der Shell die Eingabe erst nach einem zweiten Ctrl+C gibt.
    setImmediate(() => process.exit(0));
  }
}
