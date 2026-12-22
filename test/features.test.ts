import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import chalk from "chalk";
import {
  asSchema,
  dynamicTool,
  generateText,
  jsonSchema,
  streamText,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
} from "ai";
import { MockLanguageModelV4, convertArrayToReadableStream } from "ai/test";
import {
  buildSpecialContext,
  addMemory,
  createProjectProfile,
  ensureGlobalBase,
  loadProjectRules,
  loadSouls,
  SOUL_OVERRIDE_MARKER,
  SPECIAL_CONTEXTS,
} from "../src/agent/context.js";
import { isInstantSlashCommand } from "../src/tui/slash.js";
import {
  contextEntryCount,
  contextHasContent,
  contextPromptExcerpt,
  contextTemplate,
  displayContextPath,
  mergeContextUpdate,
  mergeFullContextContent,
  readContextFile,
  relativeTime,
  resolveContextLocation,
  sectionEntries,
  updateContextFile,
} from "../src/agent/contextFile.js";
import { handoffFacts, syncContextFromChat } from "../src/agent/contextSync.js";
import { AgentSession, capOldToolResults, pruneStepMessages, stripBinaryContent } from "../src/agent/engine.js";
import { compactContext, DEFAULT_COMPACT_THRESHOLD, latestPlanLines, topicOfFileContent } from "../src/agent/contextCompactor.js";
import { CheckpointManager } from "../src/agent/checkpointManager.js";
import { createSession, listSessions, saveSession } from "../src/session/store.js";
import {
  createMessagePicker,
  moveMessagePicker,
  renderMessagePicker,
} from "../src/tui/messagePicker.js";
import {
  advancePlan,
  completeTasksForFiles,
  createPlan,
  detectPlanInText,
  finishPlan,
  mergeDetectedPlan,
  planFromTool,
  planProgress,
  taskFiles,
} from "../src/agent/plan.js";
import { createAgentTools, structureOutline, type ToolRuntime } from "../src/agent/tools.js";
import { createEditFileGuard, EDIT_FILE_STOP_HINT } from "../src/agent/editGuard.js";
import { clipboardCandidates, copyToClipboard, osc52Sequence } from "../src/lib/clipboard.js";
import { MINI_MCP_SERVER_SCRIPT } from "./helpers/miniMcpServer.js";
import { baseSystemPrompt, contextPromptBlock } from "../src/agent/system.js";
import { toModelPart } from "../src/media/analyze.js";
import { pickAnalysisFallback, supportsModality } from "../src/media/capabilities.js";
import { extractMediaPaths, mediaKindForPath, mimeTypeForPath } from "../src/media/detect.js";
import {
  extensionForMime,
  mediaOutputDir,
  pickImageProvider,
  pickTtsProvider,
  pickVideoProvider,
  saveGeneratedMedia,
} from "../src/media/generate.js";
import { renderHalfBlocks } from "../src/media/preview.js";
import { createMediaViewState, handleMediaKey, renderMediaBox } from "../src/tui/mediaView.js";
import { formatSubAgentResult, isSubAgentRole, subAgentSystemPrompt, toolsForRole } from "../src/agent/subAgent.js";
import {
  createOllamaChatModel,
  effectiveOllamaThink,
  OllamaChatModel,
  toOllamaMessages,
  withOllamaSettings,
} from "../src/agent/ollamaProvider.js";
import { moveQueueIndex, queueBarLines, removeQueueIndex } from "../src/tui/queueBar.js";
import { renderQueueBox } from "../src/tui/queueView.js";
import { detectHarnesses, HARNESSES, harnessArgs } from "../src/agent/harness.js";
import { currentMention, expandAttachments, fuzzyMatchFiles, fuzzyMatchScore } from "../src/agent/smartContext.js";
import { executeShip, parseShipPlan } from "../src/commands/ship.js";
import { hasEnoughDiskSpace, isOllamaBindError, OLLAMA_PORT_BLOCKED_HINT, ollamaInstallPlan, resolveOllamaBinary, waitForOllamaAfterBind } from "../src/lib/autoSetup.js";
import {
  ensureDefaultMcpConfig,
  findUvxBinary,
  globalMcpConfigPath,
  loadMcpConfigs,
  normalizeServer,
  parseAddCommand,
  parseMcpConfig,
  resetSpawnCommandCache,
  resolveSpawn,
  resolveSpawnCommand,
  setServerEnabled,
  stripJsonComments,
  upsertServerInConfig,
} from "../src/mcp/config.js";
import {
  formatMcpPromptBlock,
  isRecoverableMcpError,
  mcpCapabilitiesPrompt,
  MCPManager,
  needsMcpApproval,
  prefixedToolName,
  sanitizeToolName,
  type McpServerState,
} from "../src/mcp/manager.js";
import { isInstantSlashCommand, isSlashCommand, parseSlashInput } from "../src/tui/slash.js";
import { MCP_PRESETS } from "../src/mcp/presets.js";
import { createMcpViewState, handleMcpKey, renderMcpHub } from "../src/tui/mcpView.js";
import { sanitizeJsonSchema, sanitizeToolDefinition } from "../src/mcp/schema.js";
import { installConsoleGuard } from "../src/tui/consoleGuard.js";
import {
  changedFiles,
  changedFilesAsync,
  createOrSwitchBranch,
  currentBranch,
  defaultBranch,
  defaultBranchAsync,
  isInsideGitRepoFast,
  repoRootFast,
  workingDiff,
  diffForFile,
  fileStageStatuses,
  stageFile,
  unstageFile,
  discardFile,
} from "../src/lib/git.js";
import { invalidateFileCache, readTextCached } from "../src/lib/fileCache.js";
import { openKotBanner } from "../src/lib/banner.js";
import {
  checkForUpdate,
  compareVersions,
  detectInstallKind,
  updateAvailable,
  updateCheckEnabled,
  updateRegistryUrl,
  updateSteps,
  updateStepsFor,
} from "../src/lib/updater.js";
import {
  bestOpenCodeFreeModel,
  dualModeEnabled,
  ensureProjectStore,
  memoryScopeText,
  modeModelInfo,
  permissionMode,
  OPENCODE_FREE_MODELS,
  openCodeRequestHeaders,
  projectSlug,
  resolveModel,
  setOpenCodeSessionId,
} from "../src/agent/config.js";
import {
  isModelUnsuitable,
  isPayloadTooLargeError,
  isRateLimitError,
  isRetryableGroqError,
  isRetryableOpenCodeError,
  isToolCallingUnsupportedError,
  resetUnsuitableModels,
  retryAfterMs,
  withModelFallback,
  withOpenCodeFallback,
} from "../src/agent/opencodeRouter.js";
import {
  LAZY_MCP_THRESHOLD,
  mcpServerFromToolName,
  selectMcpToolsForPrompt,
} from "../src/agent/toolBudget.js";
import { discoverOpenCodeCredentials, parseModelCatalog } from "../src/tui/opencodeImport.js";
import {
  formatGB,
  freeDiskBytes,
  parseLspciGpus,
  parseNvidiaSmi,
  parseSystemProfiler,
  parseWmiGpus,
  pickPrimaryGpu,
  recommendModel,
  type HardwareInfo,
} from "../src/lib/hardwareScan.js";
import { safeExists, safeStat, safeStatfs } from "../src/lib/safeFs.js";
import { stripAnsi, visibleWidth, wrapAnsi } from "../src/tui/ansi.js";
import { describeAgentError, isOllamaOutOfMemoryError, OLLAMA_VRAM_HINT } from "../src/agent/errors.js";
import {
  getRunningOllamaModels,
  listOllamaTags,
  ollamaCommand,
  parseOllamaShow,
  showOllamaModel,
  smallestOllamaModels,
  stopOllamaModels,
  switchOllamaModel,
  warmOllamaModel,
} from "../src/agent/ollamaManager.js";
import {
  cachedOllamaUrl,
  normalizeOllamaHost,
  PullRateMeter,
  resetOllamaUrlCache,
  resolveWorkingOllamaUrl,
} from "../src/agent/ollama.js";
import {
  clearModelOptimizerCache,
  codingSampling,
  compactSchema,
  compactToolDescription,
  detectModelFamily,
  detectParameterSize,
  effortNumCtx,
  optimizeLocalModel,
  recommendedNumCtx,
  rememberModelDetails,
  rememberVramBytes,
  supportsThinkingModel,
} from "../src/agent/localModelOptimizer.js";
import {
  editFileContextHelp,
  extractTextToolCalls,
  stripTextToolCalls,
} from "../src/agent/localToolRepair.js";
import { ProjectIndex, indexProject } from "../src/context/projectIndex.js";
import { createProjectOkFile, detectProjectProfile, renderOkFile } from "../src/agent/projectProfile.js";
import { extractCommitMessage } from "../src/commands/commit.js";
import { mentionPopupItems } from "../src/tui/mentionPopup.js";
import { renderCompactDiff } from "../src/tui/diffRenderer.js";
import { detectVerifyCommands, hasVerifyCommands, runVerifyCommands } from "../src/agent/autoVerify.js";
import { createStreamRenderer, describeToolPath } from "../src/tui/render.js";
import { createEmojiStreamFilter, sanitizeEmoji } from "../src/lib/emojiFilter.js";
import { InputUndoStack } from "../src/tui/inputUndo.js";
import {
  createPermissionMenu,
  permissionLabel,
  permissionMenuHitTest,
  renderPermissionMenu,
  renderPermissionPill,
} from "../src/tui/permissionView.js";
import { pickContextItems, renderContextMenu } from "../src/tui/contextPicker.js";
import { colorizeDiff, createDiffView, renderDiffView, scrollDiffView } from "../src/tui/diffView.js";
import { harnessEntries, renderHarnessBox } from "../src/tui/harnessView.js";
import { createHubState, renderModelHub } from "../src/tui/modelHub.js";
import { Screen } from "../src/tui/screen.js";
import { SessionStats, taskBar } from "../src/tui/stats.js";
import { renderFooterBar, renderSidebarPanel, renderTopBar, SIDEBAR_WIDTH } from "../src/tui/sidebar.js";
import { applyHardwareScan, createSetupWizardState, renderSetupWizard, setupWizardKey } from "../src/tui/setupWizard.js";
import type { CkConfig } from "../src/agent/config.js";
import {
  effortLabel,
  effortLevel,
  effortProviderOptions,
  effortThink,
  parseEffortLevel,
  reasoningCapableModel,
} from "../src/agent/config.js";
import {
  createEffortMenu,
  effortMenuHitTest,
  renderEffortMenu,
} from "../src/tui/effortView.js";
import { KeyStream, parseKeySequence, wheelDirection, type Key, type Terminal } from "../src/tui/term.js";
import { activeThemeName, applyTheme, THEMES, THEME_NAMES } from "../src/ui/themes.js";
import {
  activateSettingsRow,
  createSettingsState,
  handleSettingsKey,
  renderSettingsBox,
  settingsBoxWidth,
  settingsContainsPoint,
  settingsHitTest,
  settingsLineCount,
  settingsMouseClick,
  settingsRows,
  SETTINGS_SECTIONS,
  type SettingsPatch,
  type SettingsValues,
} from "../src/tui/settingsView.js";

let checks = 0;
function check(condition: boolean, label: string): void {
  assert.ok(condition, label);
  checks++;
}

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

function textStream(text: string) {
  return {
    stream: convertArrayToReadableStream([
      { type: "text-start" as const, id: "t1" },
      { type: "text-delta" as const, id: "t1", delta: text },
      { type: "text-end" as const, id: "t1" },
      { type: "finish" as const, usage, finishReason: { unified: "stop" as const, raw: undefined } },
    ]),
  };
}

const fakeTerm = (columns: number, rows: number) =>
  ({ size: () => ({ columns, rows }), takeResized: () => false }) as unknown as Terminal;

const dir = mkdtempSync(join(tmpdir(), "ok-features-"));
const remote = mkdtempSync(join(tmpdir(), "ok-remote-"));
const home = join(dir, "home");
const standalone = mkdtempSync(join(tmpdir(), "ok-standalone-"));
try {
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  writeFileSync(join(dir, "a.txt"), "eins\nzwei\n", "utf8");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-qm", "initial commit"], { cwd: dir });

  // 1) @-Context-Dropdown: Spezial-Pills, Dateien, Ordner zum Weiterbohren.
  {
    const files = ["src/a.ts", "src/deep/b.ts", "readme.md"];
    const bare = pickContextItems({ token: "", files, cwd: dir, statSize: () => 4000, limit: 20 });
    check(bare.filter((item) => item.kind === "special").length === SPECIAL_CONTEXTS.length, "Nacktes @ zeigt alle Spezial-Pills");
    check(bare.slice(0, SPECIAL_CONTEXTS.length).every((item) => item.kind === "special"), "Spezial-Pills stehen oben");
    check(
      bare.slice(0, SPECIAL_CONTEXTS.length).map((item) => item.value).join(",") === "diff,staged,log,tree,context,memory,mcp",
      "Pill-Reihenfolge ist stabil",
    );

    const filtered = pickContextItems({ token: "di", files, cwd: dir, statSize: () => 4000 });
    check(filtered[0]?.kind === "special" && filtered[0]?.value === "diff", "@di filtert auf @diff");

    const fileItems = pickContextItems({
      token: "a.ts",
      files,
      cwd: dir,
      statSize: () => 4000,
      countLines: () => 120,
    });
    const file = fileItems.find((item) => item.kind === "file");
    check(file?.value === "src/a.ts", "Datei-Treffer per Suffix");
    check(file?.meta.includes("~1.0k tok"), "Token-Vorschau aus der Dateigröße");
    check(file?.meta.includes("120 Z"), "Zeilenanzahl steht in der Vorschau");

    const drill = pickContextItems({ token: "src/", files, cwd: dir, statSize: () => 10 });
    check(drill.some((item) => item.kind === "dir" && item.value === "src/deep/"), "Ordner zum Weiterbohren");
    check(drill.some((item) => item.kind === "file" && item.value === "src/a.ts"), "Dateien unter src/");

    const menu = renderContextMenu(filtered, 0);
    check(stripAnsi(menu[0]).includes("▸") && stripAnsi(menu[0]).includes("@diff"), "Menü markiert die Auswahl");
  }

  // 2) Git-Änderungen: +/-Zahlen, untracked, Branch-Wechsel, Diff.
  {
    writeFileSync(join(dir, "a.txt"), "eins\nzwei\ndrei\n", "utf8");
    writeFileSync(join(dir, "neu.txt"), "x\ny\n", "utf8");
    const changes = changedFiles(dir);
    const modified = changes.find((change) => change.path === "a.txt");
    check(modified?.status === "M" && modified.added === 1 && modified.removed === 0, "Geänderte Datei mit +1 −0");
    const untracked = changes.find((change) => change.path === "neu.txt");
    check(untracked?.status === "neu" && untracked.added === 2, "Untracked Datei zählt ihre Zeilen");

    const base = currentBranch(dir);
    check(defaultBranch(dir) === base, "defaultBranch erkennt den Haupt-Branch");
    const created = createOrSwitchBranch("feat/thread", dir);
    check(created.ok && currentBranch(dir) === "feat/thread", "/branch legt einen Branch an");
    check(createOrSwitchBranch(base!, dir).ok && currentBranch(dir) === base, "/branch wechselt zurück");

    const diff = workingDiff(dir);
    check(diff.includes("a.txt") && diff.includes("+drei"), "workingDiff enthält die Änderung");
    check(diff.includes("neu.txt") && diff.includes("+x"), "workingDiff zeigt untracked Dateien als neuen File-Diff");
  }

  // 3) Spezial-Pills: @diff, @staged, @log, @tree, @memory frisch aus dem Repo.
  {
    const diff = buildSpecialContext("diff", dir);
    check(diff.text.includes("+drei") && diff.tokens > 0, "@diff liefert den Arbeitskopie-Diff");
    execFileSync("git", ["add", "a.txt"], { cwd: dir });
    check(buildSpecialContext("staged", dir).text.includes("+drei"), "@staged liefert nur Gestagetes");
    check(buildSpecialContext("log", dir).text.includes("initial commit"), "@log enthält die letzten Commits");
    check(buildSpecialContext("tree", dir).text.includes("a.txt"), "@tree listet die Projektstruktur");
    addMemory("Nutzt pnpm als Paketmanager", "project", dir, home);
    check(
      buildSpecialContext("memory", dir, { home }).text.includes("pnpm"),
      "@memory enthält das Langzeitgedächtnis",
    );
    check(
      !buildSpecialContext("memory", dir, { home, memoryMode: "global-only" }).text.includes("pnpm"),
      "@memory respektiert global-only (Projekt-Memory bleibt außen vor)",
    );
    check(buildSpecialContext("tree", join(dir, "gibt-es-nicht")).text.includes("keine Inhalte"), "Fehlende Quelle bleibt stabil");
  }

  // 4) Angehängte Pills werden beim Senden aufgelöst.
  {
    const expanded = expandAttachments(
      [
        { kind: "file", value: "a.txt", label: "@a.txt", tokens: 10 },
        { kind: "special", value: "log", label: "@log", tokens: 10 },
      ],
      dir,
    );
    check(expanded.prompt.includes('<smart-context datei="a.txt">'), "Datei-Pill wird gelesen");
    check(expanded.prompt.includes("eins"), "Dateiinhalt landet im Prompt");
    check(expanded.prompt.includes('<smart-context kontext="log">'), "Spezial-Pill wird gebaut");
    check(expanded.prompt.includes("initial commit"), "Git-Log steckt im Spezial-Pill");
    check(expanded.attachments.length === 2, "Beide Anhänge werden gemeldet");
  }

  // 5) Diff-Viewer: einfärben, rendern, scrollen.
  {
    const sample = ["diff --git a/a.txt b/a.txt", "--- a/a.txt", "+++ b/a.txt", "@@ -1 +1 @@", "-alt", "+neu"].join("\n");
    const colored = colorizeDiff(sample);
    check(colored.some((line) => line.includes("+neu")), "Diff-Zeilen werden eingefärbt");
    const state = createDiffView(
      [{ path: "a.txt", status: "M", added: 1, removed: 1, staged: false, unstaged: true, untracked: false }],
      sample,
      "main",
      0,
    );
    const box = renderDiffView(state, 120, 30);
    check(box.some((line) => stripAnsi(line).includes("ÄNDERUNGEN")), "Diff-Box hat einen Titel");
    check(stripAnsi(box.join("\n")).includes("+neu"), "Diff-Inhalt wird gerendert");
    check(stripAnsi(box.join("\n")).includes("a.txt"), "Dateiliste zeigt die Datei");

    const long = createDiffView(
      [{ path: "long.txt", status: "M", added: 100, removed: 0, staged: false, unstaged: true, untracked: false }],
      Array.from({ length: 100 }, (_, index) => `+Zeile ${index}`).join("\n"),
      "main",
    );
    scrollDiffView(long, 10_000, 30);
    check(long.scroll > 0, "Scrollen bewegt den Diff");
    scrollDiffView(long, -10_000, 30);
    check(long.scroll === 0, "Zurück scrollen landet bei 0");
  }

  // 6) Kontext-Pills auf dem Screen: Anzeige, Breite und Klick-Treffer.
  {
    const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
    const screen = new Screen(fakeTerm(100, 24), stats, { title: "Pills" });
    screen.setContextPills([
      { id: 1, label: "@AppController.cs", tokens: 1200 },
      { id: 2, label: "@diff", tokens: 340 },
    ]);
    const rows = screen.compose().map((line) => stripAnsi(line));
    const pillRow = rows.findIndex((row) => row.includes("@AppController.cs"));
    check(pillRow > 0, "Pills erscheinen über der Eingabe");
    check(rows[pillRow].includes("1.2k tok") && rows[pillRow].includes("@diff"), "Pills zeigen Tokens und weitere Anhänge");
    check(rows[pillRow].includes("×"), "Pills zeigen ein Entfernen-Symbol");
    const x = rows[pillRow].indexOf("[@AppController.cs") + 1;
    check(screen.contextPillAt(x, pillRow) === 1, "Klick auf die erste Pill trifft ihre ID");
    check(screen.contextPillAt(0, pillRow) === null, "Neben der Pill trifft nichts");
  }

  // 7) Race-Karte: beide Spalten nebeneinander, live aktualisierbar.
  {
    const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
    const screen = new Screen(fakeTerm(100, 30), stats, { title: "Race", sidebar: false });
    screen.writeRace(7, "openKot · m", "claude", "erkläre den code");
    screen.updateRace(7, "left", "Antwort links", true);
    screen.updateRace(7, "right", "Antwort rechts", true);
    const rows = screen.compose().map((line) => stripAnsi(line));
    const raceRow = rows.findIndex((row) => row.includes("Antwort links"));
    check(raceRow > 0 && rows[raceRow].includes("Antwort rechts"), "Race zeigt beide Antworten nebeneinander");
    const headerRow = rows.findIndex((row) => row.includes("openKot · m"));
    check(headerRow > 0 && rows[headerRow].includes("claude"), "Race-Header nennt beide Agenten");

    const narrow = new Screen(fakeTerm(60, 30), stats, { title: "Race", sidebar: false });
    narrow.writeRace(8, "openKot · m", "claude", "kurz");
    narrow.updateRace(8, "left", "Links", true);
    narrow.updateRace(8, "right", "Rechts", true);
    const narrowText = narrow.compose().map((line) => stripAnsi(line)).join("\n");
    check(narrowText.indexOf("Links") < narrowText.indexOf("Rechts"), "Schmale Terminals stapeln die Ergebnisse");
  }

  // 8) Sidebar: ÄNDERUNGEN mit Branch → Basis und ±Summen.
  {
    const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
    const lines = renderSidebarPanel(
      {
        stats,
        title: "Chat",
        services: [],
        changes: [
          { path: "src/a.ts", status: "M", added: 12, removed: 3 },
          { path: "neu.ts", status: "neu", added: 5, removed: 0 },
        ],
        branch: "feat/thread",
        baseBranch: "main",
      },
      SIDEBAR_WIDTH,
    );
    const text = stripAnsi(lines.join("\n"));
    check(text.includes("ÄNDERUNGEN"), "Sidebar zeigt die Änderungs-Sektion");
    check(text.includes("feat/thread") && text.includes("→ main"), "Änderungen zeigen Branch → Basis");
    check(text.includes("+17") && text.includes("−3"), "Änderungen summieren + und −");
    check(text.includes("src/a.ts") && text.includes("neu"), "Einzelne Dateien stehen darunter");
    check(lines.every((line) => visibleWidth(line) === SIDEBAR_WIDTH), "Änderungs-Zeilen halten die Sidebar-Breite");
  }

  // 9) Harness-Erkennung: alle vier CLIs, Argumente und Engine-Auswahl.
  {
    const detected = detectHarnesses();
    check(detected.length === HARNESSES.length && HARNESSES.length === 4, "Alle vier Harnisse werden geprüft");
    check(detected.every((harness) => typeof harness.installed === "boolean"), "Installiert-Status ist ein Boolean");
    check(harnessArgs("claude", "hallo")[0] === "-p", "Claude läuft headless mit -p");
    check(harnessArgs("opencode", "hallo")[0] === "run", "OpenCode läuft mit run");
    check(harnessArgs("codex", "hallo")[0] === "exec", "Codex läuft mit exec");
    const entries = harnessEntries(detected);
    check(entries[0].id === null && entries[0].name === "openKot", "openKot steht als Engine an erster Stelle");
    const view = renderHarnessBox(detected, null, { index: 0, status: null }, 120);
    const text = stripAnsi(view.join("\n"));
    check(view[0].startsWith("╭─") && text.includes("Bring dein eigenes Abo mit"), "Harness-View ist eine Box");
    check(text.includes("Claude Code") && text.includes("Codex") && text.includes("Muse"), "Alle Harness-Namen erscheinen");
    check(view.every((line) => visibleWidth(line) === visibleWidth(view[0])), "Harness-View hält die Breite");
    check(text.includes("Enter als Engine"), "Footer erklärt das Setzen der Engine");
  }

  // 10) /models-Hub: Harness-Block zeigt die CLIs.
  {
    const config = { provider: "ollama", model: "x", providers: {} } as CkConfig;
    const state = createHubState("cloud", { provider: "ollama", model: "x" });
    state.harnesses = [
      { name: "Claude Code", installed: true, description: "Anthropic Claude Code" },
      { name: "Muse", installed: false, description: "Muse Agent CLI" },
    ];
    const text = stripAnsi(renderModelHub(state, 120, config).join("\n"));
    check(text.includes("HARNESS · ABO-CLIS") && text.includes("Claude Code"), "Hub listet Harnisse");
    check(text.includes("nicht installiert"), "Hub markiert fehlende Harnisse");
  }

  // 11) Ship-Plan: JSON parsen, ausführen, PR-Text ohne gh kopieren.
  {
    check(parseShipPlan('{"commit":"feat: x","title":"X","body":"## Was"}')?.commit === "feat: x", "Ship-Plan parst JSON");
    check(parseShipPlan('```json\n{"commit":"fix: y","title":"Y"}\n```')?.title === "Y", "Ship-Plan überlebt einen Codefence");
    check(parseShipPlan("kein json") === null, "Unbrauchbarer Plan bleibt null");

    const remoteDir = remote;
    execFileSync("git", ["init", "--bare", "-q", remoteDir], { cwd: dir });
    execFileSync("git", ["remote", "add", "origin", remoteDir], { cwd: dir });
    const copied: string[] = [];
    const result = executeShip(
      { commit: "feat: ship test", title: "Ship Test PR", body: "## Was\n- gebaut" },
      { cwd: dir, gh: false, copy: (text) => (copied.push(text), true) },
    );
    const stepLabels = result.steps.map((step) => step.label).join("\n");
    check(stepLabels.includes("git add"), "Ship startet mit git add");
    check(result.steps.some((step) => step.label.startsWith("git commit") && step.ok), "Ship committet");
    check(result.steps.some((step) => step.label === "git push" && step.ok), "Ship pusht zum Remote");
    check(result.copied && copied[0].includes("Ship Test PR"), "Ohne gh wird der PR-Text kopiert");
    check(result.steps.some((step) => step.label === "PR-Text kopieren" && step.ok), "Kopier-Schritt wird berichtet");
    check(
      execFileSync("git", ["log", "-1", "--pretty=%s"], { cwd: dir }).toString().trim() === "feat: ship test",
      "Commit-Message landet im Repo",
    );
    check(
      execFileSync("git", ["--git-dir", remoteDir, "log", "-1", "--pretty=%s", currentBranch(dir)!], {
        cwd: dir,
      })
        .toString()
        .trim() === "feat: ship test",
      "Push erreicht das Remote",
    );
  }

  // 12) /compact: Verlauf wird zu einem dichten Block zusammengefasst.
  {
    const model = new MockLanguageModelV4({
      doStream: [textStream("Dichter Kontext: alles Wichtige bleibt.")],
      doGenerate: [
        {
          content: [{ type: "text", text: "Dichter Kontext: alles Wichtige bleibt." }],
          finishReason: { unified: "stop", raw: undefined },
          usage,
          warnings: [],
        },
      ],
    });
    const session = new AgentSession({ model, system: "test" });
    session.restore([
      { role: "user", content: `frage eins ${"x".repeat(3000)}` },
      { role: "assistant", content: `antwort eins ${"y".repeat(3000)}` },
      { role: "user", content: `frage zwei ${"z".repeat(3000)}` },
      { role: "assistant", content: `antwort zwei ${"w".repeat(3000)}` },
    ]);
    const result = await session.compact();
    check(result !== null && result.removed === 2, "compact entfernt alte Nachrichten");
    check(result!.after < result!.before, "compact senkt die Token-Schätzung");
    check(JSON.stringify(session.history[0]).includes("Kontext komprimiert"), "Zusammenfassung ist markiert");
    check(session.history.length === 3, "Zusammenfassung + letzte Turn-Gruppe bleiben");
    check(JSON.stringify(session.history.at(-1)).includes("antwort zwei"), "Die letzte Antwort bleibt unangetastet");

    const small = new AgentSession({ model, system: "test" });
    small.restore([{ role: "user", content: "kurz" }]);
    check((await small.compact()) === null, "Kurzer Verlauf wird nicht komprimiert");
  }

  // 12b) Kontext-Diät pro Step: alte Tool-Ausgaben raus, die letzten bleiben.
  {
    const toolResult = (id: string, text: string): ModelMessage => ({
      role: "tool",
      content: [{ type: "tool-result", toolCallId: id, toolName: "readFile", output: { type: "text", value: text } }],
    });
    const big = "z".repeat(5000);
    const messages: ModelMessage[] = [
      { role: "user", content: "alt" },
      { role: "assistant", content: [{ type: "tool-call", toolCallId: "a", toolName: "readFile", input: "{}" }] },
      toolResult("a", big),
      ...[1, 2, 3, 4, 5, 6, 7].flatMap((n) => [
        { role: "user" as const, content: `frage ${n}` },
        { role: "assistant" as const, content: [{ type: "tool-call" as const, toolCallId: `t${n}`, toolName: "readFile", input: "{}" }] },
        toolResult(`t${n}`, `ergebnis ${n}`),
      ]),
    ];
    const prunedJson = JSON.stringify(pruneStepMessages(messages));
    check(!prunedJson.includes('"toolCallId":"a"'), "Alter Tool-Call wird aus dem Step-Kontext geprunt");
    check(prunedJson.includes("t7"), "Die letzten Tool-Ergebnisse bleiben erhalten");
    check(prunedJson.includes("frage 7"), "User-Nachrichten bleiben unangetastet");

    const cappedJson = JSON.stringify(capOldToolResults(messages, 2, 100));
    check(cappedJson.includes("ältere Tool-Ausgabe gekürzt"), "Riesige alte Tool-Ausgabe wird gekappt");
    check(cappedJson.includes("ergebnis 7"), "Die neueste Ausgabe bleibt vollständig");
    check(!cappedJson.includes("z".repeat(200)), "Die 5000-Zeichen-Ausgabe ist wirklich gekürzt");
  }

  // 13) Setup-Assistent: Hardware-Empfehlung, Install-Plan und Modal.
  {
    const tier = (vramGB: number | null, ramGB: number): string =>
      recommendModel({
        vramBytes: vramGB === null ? null : vramGB * 1024 ** 3,
        ramBytes: ramGB * 1024 ** 3,
      }).model;
    check(tier(4, 8) === "qwen3.5:4b", "Wenig VRAM/RAM bekommt das 4b-Modell");
    check(tier(8, 16) === "qwen3.5:9b", "8 GB VRAM / 16 GB RAM bekommt das 9b-Modell");
    check(tier(12, 32) === "qwen2.5-coder:14b", "12 GB VRAM / 32 GB RAM bekommt den 14b-Coder");
    check(tier(24, 64) === "qwen2.5-coder:32b", "24 GB VRAM / 64 GB RAM bekommt den 32b-Coder");
    check(tier(null, 32) === "qwen2.5-coder:14b", "Ohne VRAM-Angabe entscheidet der RAM");
    check(
      recommendModel({
        totalRam: 32 * 1024 ** 3,
        gpu: { name: "Apple M3 Pro", vramBytes: 32 * 1024 ** 3 },
        appleSilicon: true,
      }).model === "qwen2.5-coder:32b",
      "Apple Silicon Pro nutzt Unified Memory",
    );
    check(
      recommendModel({ vramBytes: 8 * 1024 ** 3, ramBytes: 16 * 1024 ** 3 }).reason.includes("VRAM"),
      "Begründung nennt den VRAM",
    );

    const nvidia = parseNvidiaSmi("NVIDIA GeForce RTX 4070, 12282\nNVIDIA GeForce GTX 1660, 6144");
    check(
      nvidia?.name === "NVIDIA GeForce RTX 4070" && nvidia.vramBytes === 12282 * 1024 ** 2,
      "nvidia-smi liefert Name und VRAM",
    );
    check(parseNvidiaSmi("kaputt") === null, "Unbrauchbare nvidia-smi-Ausgabe bleibt null");
    const wmi = parseWmiGpus(
      '[{"Name":"NVIDIA GeForce RTX 4070","AdapterRAM":4293918720},{"Name":"Microsoft Basic Display Adapter","AdapterRAM":0}]',
    );
    check(wmi.length === 1 && wmi[0].name.includes("4070"), "WMI filtert den Basic-Adapter");
    const profiler = parseSystemProfiler("Chipset Model: Apple M3 Pro\nVRAM (Total): 4 GB");
    check(
      profiler.chipset === "Apple M3 Pro" && profiler.vramBytes === 4 * 1024 ** 3,
      "system_profiler parst Chipset und VRAM",
    );
    check(
      parseLspciGpus("01:00.0 VGA compatible controller: NVIDIA Corporation GA104 [GeForce RTX 3070]").length === 1,
      "lspci findet die GPU",
    );
    check(
      pickPrimaryGpu([
        { name: "Intel UHD", vramBytes: null, source: "lspci" },
        { name: "NVIDIA RTX", vramBytes: 8 * 1024 ** 3, source: "nvidia-smi" },
      ]).name === "NVIDIA RTX",
      "Diskrete Karte gewinnt",
    );
    check(formatGB(16 * 1024 ** 3) === "16 GB" && formatGB(512 * 1024 ** 2) === "512 MB", "Größen werden lesbar formatiert");

    const winPlan = ollamaInstallPlan("win32");
    check(winPlan.command === "winget" && winPlan.args.includes("Ollama.Ollama"), "Windows installiert Ollama via winget");
    check(ollamaInstallPlan("darwin").command === "brew", "macOS nutzt brew");
    check(ollamaInstallPlan("linux").args.join(" ").includes("install.sh"), "Linux nutzt das offizielle Skript");
    check(hasEnoughDiskSpace(20 * 1024 ** 3, 9), "Genug Platz für den Download");
    check(!hasEnoughDiskSpace(5 * 1024 ** 3, 9), "Zu wenig Platz wird erkannt");

    const hardware: HardwareInfo = {
      cpu: "AMD Ryzen 9 5900X",
      cores: 12,
      arch: "x64",
      platform: "win32",
      platformLabel: "Windows",
      totalRam: 32 * 1024 ** 3,
      freeRam: 18 * 1024 ** 3,
      gpu: { name: "NVIDIA GeForce RTX 4070", vramBytes: 12 * 1024 ** 3, source: "nvidia-smi" },
      freeDisk: 84 * 1024 ** 3,
      ollama: { installed: false, running: false, models: [], baseURL: "http://localhost:11434" },
      appleSilicon: false,
    };
    const wizard = createSetupWizardState();
    check(setupWizardKey(wizard, { name: "escape" } as Key) === "close", "Esc schließt den laufenden Scan");
    applyHardwareScan(wizard, hardware, recommendModel(hardware));
    const wizardText = stripAnsi(renderSetupWizard(wizard, 120).join("\n"));
    check(wizardText.includes("EINRICHTUNG · AUTO-SETUP"), "Wizard trägt den Setup-Titel");
    check(wizardText.includes("NVIDIA GeForce RTX 4070") && wizardText.includes("32 GB"), "Wizard zeigt GPU und RAM");
    check(wizardText.includes("qwen2.5-coder:14b") && wizardText.includes("Empfehlung"), "Wizard zeigt die Empfehlung");
    check(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(wizardText), "Wizard bleibt emoji-frei");
    check(setupWizardKey(wizard, { name: "char", text: "c" } as Key) === "cloud", "C wählt Cloud-Modelle");
    check(setupWizardKey(wizard, { name: "enter" } as Key) === "start", "Enter startet das Auto-Setup");
    wizard.phase = "pulling";
    wizard.step = 3;
    wizard.steps = 4;
    wizard.progress = {
      status: "pulling 8a2c",
      percent: 47,
      completed: 4.2 * 1024 ** 3,
      total: 9 * 1024 ** 3,
      speed: 14 * 1024 ** 2,
      etaSeconds: 300,
    };
    const pulling = stripAnsi(renderSetupWizard(wizard, 120).join("\n"));
    check(pulling.includes("47%") && pulling.includes("▰") && pulling.includes("▱"), "Pull zeigt Balken und Prozent");
    check(pulling.includes("noch 5 Min"), "Pull zeigt die Restzeit");
    check(setupWizardKey(wizard, { name: "escape" } as Key) === "abort", "Esc bricht den Download ab");
  }

  // 13b) Ollama-Endpunkt: IPv4/IPv6/OLLAMA_HOST und der belegte Port.
  {
    const probeFetch =
      (reachable: (url: string) => boolean) =>
      async (input: string): Promise<{ ok: boolean; status: number; text: () => Promise<string> }> => {
        if (!reachable(input)) throw new Error("ECONNREFUSED");
        return { ok: true, status: 200, text: async () => "Ollama is running" };
      };

    check(normalizeOllamaHost("0.0.0.0:11434") === "http://127.0.0.1:11434", "OLLAMA_HOST 0.0.0.0 wird zu 127.0.0.1");
    check(normalizeOllamaHost("http://0.0.0.0:11434") === "http://127.0.0.1:11434", "Auch mit Schema wird 0.0.0.0 umgeschrieben");
    check(normalizeOllamaHost("[::1]:11434") === "http://[::1]:11434", "IPv6 bleibt geklammert");
    check(normalizeOllamaHost("localhost") === "http://localhost:11434", "Nackter Host bekommt Schema und Port");

    resetOllamaUrlCache();
    const ipv4 = await resolveWorkingOllamaUrl("http://localhost:11434", {
      env: {},
      timeoutMs: 200,
      fetchImpl: probeFetch((url) => url.startsWith("http://127.0.0.1:11434")),
    });
    check(ipv4 === "http://127.0.0.1:11434", "IPv4-Fallback, wenn localhost nicht antwortet");
    check(cachedOllamaUrl() === "http://127.0.0.1:11434", "Der funktionierende Endpunkt bleibt für die Session gemerkt");

    resetOllamaUrlCache();
    const ipv6 = await resolveWorkingOllamaUrl("http://localhost:11434", {
      env: {},
      timeoutMs: 200,
      fetchImpl: probeFetch((url) => url.startsWith("http://[::1]:11434")),
    });
    check(ipv6 === "http://[::1]:11434", "IPv6 [::1] wird erkannt, wenn Ollama nur dort lauscht");

    resetOllamaUrlCache();
    const rooted = await resolveWorkingOllamaUrl("http://localhost:11434", {
      env: {},
      timeoutMs: 200,
      fetchImpl: async (input) => {
        if (input.endsWith("/api/tags")) return { ok: false, status: 404, text: async () => "" };
        return { ok: true, status: 200, text: async () => "Ollama is running" };
      },
    });
    check(rooted === "http://localhost:11434", "Wurzel-Antwort 'Ollama is running' zählt als erreichbar");

    resetOllamaUrlCache();
    const fromEnv = await resolveWorkingOllamaUrl("http://localhost:11434", {
      env: { OLLAMA_HOST: "0.0.0.0:11434" },
      timeoutMs: 200,
      fetchImpl: probeFetch((url) => url.startsWith("http://127.0.0.1:11434")),
    });
    check(fromEnv === "http://127.0.0.1:11434", "OLLAMA_HOST=0.0.0.0 wird normalisiert und zuerst geprobt");
    resetOllamaUrlCache();

    check(
      isOllamaBindError(
        "Error: listen tcp 127.0.0.1:11434: bind: Only one usage of each socket address (protocol/network address/port) is normally permitted.",
      ),
      "Windows-bind-Fehler wird erkannt",
    );
    check(!isOllamaBindError("Ollama is running"), "Normale Ollama-Ausgabe gilt nicht als bind-Fehler");

    let clock = 0;
    let attempts = 0;
    const recovered = await waitForOllamaAfterBind({
      baseURL: "http://localhost:11434",
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      resolveUrl: async () => (++attempts >= 3 ? "http://[::1]:11434" : null),
    });
    check(recovered === "http://[::1]:11434", "Nach bind-Fehler wird auf das startende Backend gewartet");

    clock = 0;
    const stillBlocked = await waitForOllamaAfterBind({
      baseURL: "http://localhost:11434",
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      resolveUrl: async () => null,
    });
    check(stillBlocked === null && clock >= 8000, "Ohne Antwort endet der Warte-Pfad nach 8 Sekunden");
    check(
      OLLAMA_PORT_BLOCKED_HINT.includes("Port 11434 ist belegt") && OLLAMA_PORT_BLOCKED_HINT.includes("Task-Manager"),
      "Die Diagnose nennt Port und konkrete Tipps",
    );
    resetOllamaUrlCache();
  }

  // 13c) Pull-Rate: Burst-Chunks von Ollama werden realistisch geglättet.
  {
    const MB = 1024 ** 2;
    let clock = 0;
    const meter = new PullRateMeter({ now: () => clock });
    let downloaded = 0;
    let maxSpeed = 0;
    let last = { speed: 0, etaSeconds: null as number | null };
    // 30 s echter Stream: 10 MB/s Grundrauschen plus alle 10 s ein 200-MB-Burst in einem Tick.
    for (let tick = 0; tick < 600; tick++) {
      clock += 50;
      downloaded += 0.5 * MB;
      if (tick % 200 === 100) downloaded += 200 * MB;
      last = meter.sample(downloaded, 10 * 1024 * MB);
      maxSpeed = Math.max(maxSpeed, last.speed);
    }
    const maxLabel = (maxSpeed / MB).toFixed(1);
    check(maxSpeed < 60 * MB, `Bursts bleiben geglättet (max ${maxLabel} MB/s statt 4000 MB/s)`);
    check(maxSpeed > 5 * MB, "Die echte Downloadrate bleibt sichtbar");
    check(last.etaSeconds !== null && last.etaSeconds > 0, "Die Restzeit bleibt plausibel");

    // Layer-Wechsel meldet kleinere completed-Werte: nie rückwärts zählen.
    clock = 0;
    const switchMeter = new PullRateMeter({ now: () => clock });
    switchMeter.sample(0, 1000 * MB);
    clock = 1000;
    switchMeter.sample(100 * MB, 1000 * MB);
    clock = 2000;
    switchMeter.sample(200 * MB, 1000 * MB);
    clock = 2100;
    const afterSwitch = switchMeter.sample(50 * MB, 1200 * MB);
    check(afterSwitch.speed >= 0 && afterSwitch.etaSeconds !== null, "Layer-Wechsel zählt nicht rückwärts");

    // Vor 1,5 s gibt es bewusst noch keine Rate.
    clock = 0;
    const warmup = new PullRateMeter({ now: () => clock });
    clock = 500;
    check(warmup.sample(5 * MB, 100 * MB).speed === 0, "Vor 1,5 s keine Rate");
    clock = 2000;
    check(warmup.sample(20 * MB, 100 * MB).speed > 0, "Nach 1,5 s gibt es eine Rate");

    // Der Hub zeigt Rate und Restzeit in Alltagssprache.
    const hubState = createHubState("local", { provider: "ollama", model: "qwen2.5-coder:7b" });
    hubState.pull = {
      model: "qwen2.5-coder:7b",
      status: "pulling 8a2c",
      percent: 42,
      completed: 4 * 1024 * MB,
      total: 10 * 1024 * MB,
      speed: 10 * MB,
      etaSeconds: 90,
    };
    const hubText = stripAnsi(
      renderModelHub(hubState, 120, { provider: "ollama", model: "x", providers: {} } as CkConfig).join("\n"),
    );
    check(hubText.includes("MB/s"), "Der Hub zeigt die Downloadrate");
    check(hubText.includes("noch 2 Min."), "Der Hub zeigt die Restzeit lesbar");
  }

  // 14) CONTEXT.md: Pfad-Auflösung, Template, Merge & Chat-Sync.
  {
    // Projekt: Git-Repo → CONTEXT.md im Repo-Root.
    const projectLocation = resolveContextLocation(dir, home);
    check(projectLocation.scope === "project", "Im Repo gilt der Projekt-Scope");
    check(
      projectLocation.path.toLowerCase() === join(dir, "CONTEXT.md").toLowerCase(),
      "CONTEXT.md liegt im Repo-Root",
    );

    // Globaler Fallback: Home-Verzeichnis ohne Repo.
    const homeLocation = resolveContextLocation(standalone, standalone);
    check(homeLocation.scope === "global", "Im Home greift der globale Fallback");
    check(
      homeLocation.path.toLowerCase().endsWith(join(".openkot", "context.md")),
      "Fallback liegt unter ~/.openkot",
    );

    // Projekt-Profil .openkot/CONTEXT.md hat Vorrang vor dem Repo-Root.
    mkdirSync(join(dir, ".openkot"), { recursive: true });
    writeFileSync(join(dir, ".openkot", "CONTEXT.md"), "# Handoff\n", "utf8");
    const profileLocation = resolveContextLocation(dir, home);
    check(
      profileLocation.path.toLowerCase() === join(dir, ".openkot", "CONTEXT.md").toLowerCase(),
      ".openkot/CONTEXT.md hat Vorrang",
    );
    rmSync(join(dir, ".openkot"), { recursive: true, force: true });

    const template = contextTemplate();
    check(template.includes("Projekt-Kontext & Handoff"), "Template trägt den Titel");
    for (const title of [
      "Aktueller Fokus & Ziel",
      "Erledigte Schritte & Änderungen",
      "Wichtige Architektur- & Design-Entscheidungen",
      "Offene Punkte / Nächste Schritte",
      "Relevante Dateien",
    ]) {
      check(template.includes(`## ${title}`), `Template enthält ${title}`);
    }
    check(!contextHasContent(template), "Leere Vorlage zählt als ohne Inhalt");

    let merged = mergeContextUpdate(template, {
      section: "decisions",
      text: "SQLite statt JSON für Sessions",
    }).content;
    merged = mergeContextUpdate(merged, {
      section: "decisions",
      text: "SQLite statt JSON für Sessions",
    }).content;
    check(
      sectionEntries(merged).filter((entry) => entry.includes("SQLite")).length === 1,
      "Doppelte Einträge werden dedupliziert",
    );
    merged = mergeContextUpdate(merged, { section: "done", text: "- Hardware-Scan gebaut\n- Setup-Wizard gebaut" }).content;
    check(contextHasContent(merged) && contextEntryCount(merged) === 3, "Einträge landen in den Sektionen");

    merged = mergeContextUpdate(merged, { section: "done", text: "Neuer Stand", mode: "replace" }).content;
    check(sectionEntries(merged).some((entry) => entry === "Neuer Stand"), "Replace ersetzt die Sektion");
    check(
      sectionEntries(merged).some((entry) => entry.includes("SQLite")),
      "Andere Sektionen bleiben beim Replace erhalten",
    );

    const withCustom = `${merged}\n## Notizen\n- bleibt erhalten\n`;
    const kept = mergeContextUpdate(withCustom, { section: "next", text: "Push vorbereiten" }).content;
    check(kept.includes("## Notizen") && kept.includes("bleibt erhalten"), "Fremde Sektionen überleben das Update");

    // Kompletter Inhalt darf keine Sektion leeren.
    const full = `# Eigenes Handoff\n\n## Aktueller Fokus & Ziel\n- Nur Fokus\n`;
    const mergedFull = mergeFullContextContent(kept, full);
    check(mergedFull.content.includes("Nur Fokus"), "Voller Inhalt übernimmt neue Werte");
    check(
      mergedFull.keptSections.length >= 1 && mergedFull.content.includes("SQLite"),
      "Leere Sektionen behalten alte Entscheidungen",
    );

    // Datei-Roundtrip im Temp-Ordner (kein Repo → Projekt-Scope).
    const location = resolveContextLocation(standalone, home);
    const written = updateContextFile(location, { section: "focus", text: "Onboarding fertigstellen" });
    check(written.ok && written.added.length === 1, "updateContextFile schreibt neue Einträge");
    const info = readContextFile(location);
    check(
      info.exists && info.hasContent && info.content.includes("Onboarding fertigstellen"),
      "CONTEXT.md wird zurückgelesen",
    );
    check(
      displayContextPath(location, standalone).replace(/\\/g, "/") === "./CONTEXT.md",
      "Projekt-Pfad wird relativ angezeigt",
    );

    // Chat-Sync mit Mock-Modell: JSON wird in die Sektionen gemerged.
    const syncModel = new MockLanguageModelV4({
      doGenerate: [
        {
          content: [
            {
              type: "text",
              text: '{"focus":"CONTEXT.md-Sync bauen","done":["contextFile.ts angelegt"],"decisions":["Append schützt bestehende Entscheidungen"],"files":["src/agent/contextFile.ts"]}',
            },
          ],
          finishReason: { unified: "stop", raw: undefined },
          usage,
          warnings: [],
        },
      ],
    });
    const sync = await syncContextFromChat({
      model: syncModel,
      messages: [
        { role: "user", content: "baue den handoff" },
        { role: "assistant", content: "contextFile.ts ist da" },
      ],
      cwd: standalone,
      home,
    });
    check(sync.ok && sync.added >= 4, "Chat-Sync übernimmt die Modell-Zusammenfassung");
    const synced = readContextFile(location).content;
    check(
      synced.includes("CONTEXT.md-Sync bauen") && synced.includes("contextFile.ts angelegt"),
      "Sync-Einträge stehen in CONTEXT.md",
    );
    check(synced.includes("Onboarding fertigstellen"), "Bestehender Fokus bleibt beim Sync erhalten");

    const promptBlock = contextPromptBlock(standalone);
    check(promptBlock.includes("<handoff-context") && promptBlock.includes("updateContext"), "System-Prompt lädt CONTEXT.md");
    check(promptBlock.includes("CONTEXT.md-Sync bauen"), "Prompt enthält den Handoff-Stand");

    check(relativeTime(Date.now() - 5 * 60_000).includes("Min."), "Relative Zeit für die UI");

    const facts = handoffFacts([
      { role: "user", content: "Bitte die Sidebar umbauen" },
      {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "t1", toolName: "readFile", input: { path: "src/tui/screen.ts" } }],
      },
    ]);
    check(
      facts.files.includes("src/tui/screen.ts") && facts.notes[0]?.includes("Sidebar"),
      "Handoff-Fakten sichern Dateipfade und die letzte Anweisung",
    );

    // Startscreen-Hinweis und Sidebar-Eintrag.
    const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
    const screen = new Screen(fakeTerm(100, 24), stats, { title: "Neu" });
    screen.setContextNotice("▸ Kontext geladen: ./CONTEXT.md (aktualisiert vor 4 Min.)");
    check(
      screen.compose().map(stripAnsi).some((line) => line.includes("Kontext geladen")),
      "Startscreen zeigt den geladenen Kontext",
    );
    const sidebar = renderSidebarPanel(
      {
        stats,
        title: "Chat",
        services: [
          { name: "Context", ok: true, tone: "ok", detail: "projekt · 4 Einträge" },
          { name: "Context leer", ok: false, tone: "muted", detail: "leer" },
        ],
      },
      SIDEBAR_WIDTH,
    );
    check(stripAnsi(sidebar.join("\n")).includes("Context"), "Sidebar zeigt Context unter DIENSTE");
  }

  // 15) MCP: Standard-Config, Transports, Tool-Prefixe, Hub-View & Approval.
  {
    // JSONC + Standard-Schema von Claude Desktop/Cursor.
    const jsonc = `{
      // Kommentar außerhalb von Strings
      "mcpServers": {
        "blender": { "command": "uvx", "args": ["blender-mcp"], "env": { "TOKEN": "\${TEST_MCP_TOKEN}" } },
        "web": { "type": "http", "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer \${TEST_MCP_TOKEN}" } },
        "old": { "command": "node", "args": ["server.js"], "disabled": true, "autoApprove": true }
      }
    }`;
    process.env.TEST_MCP_TOKEN = "geheim";
    const parsed = parseMcpConfig(jsonc);
    check(Object.keys(parsed.servers).length === 3, "JSONC-Kommentare werden toleriert");
    check(stripJsonComments('{"a":"//kein kommentar"}').includes("//kein kommentar"), "Strings mit // bleiben heil");

    const blender = normalizeServer("blender", parsed.servers.blender, "mcp.json");
    check(blender.transport === "stdio" && blender.command === "uvx", "stdio wird aus command erkannt");
    check(blender.env.TOKEN === "geheim", "Env-Platzhalter werden aufgelöst");
    const web = normalizeServer("web", parsed.servers.web, "mcp.json");
    check(
      web.transport === "http" && web.url?.startsWith("https://") && web.headers.Authorization === "Bearer geheim",
      "HTTP-Server übernimmt URL und Header",
    );
    const old = normalizeServer("old", parsed.servers.old, "mcp.json");
    check(!old.enabled && old.autoApprove, "disabled/autoApprove werden übernommen");
    check(
      normalizeServer("sse", { type: "sse", url: "http://localhost:3000/sse" }, "x").transport === "sse",
      "type=sse wird verstanden",
    );
    check(
      normalizeServer("h", { transport: "streamable-http", url: "http://localhost/mcp" }, "x").transport === "http",
      "streamable-http mappt auf http",
    );
    delete process.env.TEST_MCP_TOKEN;

    // Global + projektlokal mergen, Projekt gewinnt.
    const mcpHome = join(standalone, "mcp-home");
    const globalMcp = globalMcpConfigPath(mcpHome);
    mkdirSync(join(mcpHome, ".openkot"), { recursive: true });
    writeFileSync(
      globalMcp,
      JSON.stringify({ mcpServers: { shared: { command: "global-cmd" }, onlyGlobal: { command: "g" } } }),
      "utf8",
    );
    const projectMcp = join(standalone, "mcp.json");
    writeFileSync(
      projectMcp,
      JSON.stringify({ mcpServers: { shared: { command: "project-cmd" }, onlyProject: { url: "http://localhost:1234/mcp" } } }),
      "utf8",
    );
    const loaded = loadMcpConfigs(standalone, mcpHome);
    check(loaded.servers.length === 3, "Global + Projekt werden gemerged");
    check(loaded.servers.find((server) => server.name === "shared")?.command === "project-cmd", "Projekt überschreibt global");
    check(loaded.sources.length === 2, "Beide Quellen werden gemeldet");

    check(setServerEnabled(globalMcp, "onlyGlobal", false), "Server lässt sich deaktivieren");
    check(
      parseMcpConfig(readFileSync(globalMcp, "utf8")).servers.onlyGlobal?.enabled === false,
      "Deaktivierung landet in der Datei",
    );

    // Standard-Datei wird angelegt.
    const freshHome = join(standalone, "fresh-home");
    const freshPath = ensureDefaultMcpConfig(freshHome);
    check(existsSync(freshPath) && readFileSync(freshPath, "utf8").includes("mcpServers"), "Standard-mcp.json wird angelegt");

    // /mcp add: Command-Zeile mit Quotes oder URL.
    const added = parseAddCommand('blender "uvx" blender-mcp --port 9876');
    check(added?.name === "blender" && added.config.command === "uvx", "add parst Name und Command");
    check(added?.config.args?.join(" ") === "blender-mcp --port 9876", "add übernimmt Argumente");
    check(parseAddCommand("web https://example.com/mcp")?.config.url === "https://example.com/mcp", "add erkennt URLs");
    check(parseAddCommand("nur-ein-name") === null, "add braucht Name und Command");

    // Tool-Namen: Prefix, Sanitizing, Kollisionen.
    check(sanitizeToolName("my server/tool!") === "my_server_tool", "Toolnamen werden bereinigt");
    check(
      prefixedToolName("blender", "execute_blender_code") === "mcp_blender_execute_blender_code",
      "Tools tragen den Server-Prefix",
    );
    check(prefixedToolName("a", "b", ["mcp_a_b"]) === "mcp_a_b_2", "Kollisionen bekommen einen Suffix");
    check(needsMcpApproval({}) && !needsMcpApproval({ autoApprove: true }) && !needsMcpApproval({ serverApproved: true }), "Approval-Regel");

    // Manager: Configs laden, Summary zählen, noch nichts verbinden.
    const manager = new MCPManager({ cwd: standalone, home: mcpHome });
    manager.load();
    const mcpSummary = manager.summary();
    check(mcpSummary.configured === 3 && mcpSummary.enabled === 2, "Manager zählt konfigurierte und aktive Server");
    check(manager.getTools() && Object.keys(manager.getTools()).length === 0, "Ohne Verbindung keine MCP-Tools");
    check(manager.describeStates().length === 3, "describeStates listet alle Server");
    await manager.closeAll();

    // Prompt-Block: nur verbundene Server, mit Tools.
    const fakeStates: McpServerState[] = [
      {
        name: "blender",
        config: normalizeServer("blender", { command: "uvx", args: ["blender-mcp"] }, "mcp.json"),
        status: "connected",
        error: null,
        tools: ["get_scene_info", "execute_blender_code"],
        attempts: 0,
        connectedAt: Date.now(),
      },
      {
        name: "web",
        config: normalizeServer("web", { url: "https://example.com/mcp" }, "mcp.json"),
        status: "error",
        error: "ECONNREFUSED",
        tools: [],
        attempts: 1,
        connectedAt: null,
      },
    ];
    const promptBlock = formatMcpPromptBlock(fakeStates);
    check(promptBlock.includes("blender (stdio)") && promptBlock.includes("execute_blender_code"), "MCP-Prompt nennt Server und Tools");
    check(!promptBlock.includes("web"), "Nur verbundene Server landen im Prompt");

    // Hub-Modal: Liste, Status, Presets und Tasten.
    const hubState = createMcpViewState();
    const hubText = stripAnsi(
      renderMcpHub({
        servers: fakeStates,
        summary: { configured: 2, enabled: 2, connected: 1, failed: 1, tools: 2 },
        sources: ["mcp.json"],
        errors: [],
        state: hubState,
        width: 120,
        height: 34,
      }).join("\n"),
    );
    check(hubText.includes("MCP-HUB") && hubText.includes("blender"), "MCP-Hub listet Server");
    check(hubText.includes("1/2 verbunden") && hubText.includes("2 Tools"), "MCP-Hub zeigt Verbindungs-Zähler");
    check(hubText.includes("ECONNREFUSED"), "MCP-Hub zeigt Verbindungsfehler");
    check(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(hubText), "MCP-Hub bleibt emoji-frei");

    check(handleMcpKey(hubState, { name: "enter" } as Key, fakeStates).type === "toggle", "Enter toggelt den Server");
    hubState.index = 1;
    check(handleMcpKey(hubState, { name: "char", text: "r" } as Key, fakeStates).type === "reconnect", "R verbindet neu");
    check(
      handleMcpKey(hubState, { name: "char", text: "t" } as Key, fakeStates).type === "none" &&
        hubState.detailServer === "web",
      "T öffnet die Tool-Liste",
    );
    check(
      handleMcpKey(hubState, { name: "char", text: "d" } as Key, fakeStates).type === "none" &&
        hubState.pendingDelete === "web",
      "Erstes D merkt das Löschen nur vor",
    );
    check(handleMcpKey(hubState, { name: "char", text: "d" } as Key, fakeStates).type === "delete", "Zweites D löscht");

    hubState.mode = "presets";
    hubState.presetIndex = Math.max(0, MCP_PRESETS.findIndex((preset) => preset.id === "blender"));
    check(handleMcpKey(hubState, { name: "enter" } as Key, fakeStates).type === "add-preset", "Preset Enter fügt hinzu");
    hubState.presetIndex = MCP_PRESETS.findIndex((preset) => preset.id === "custom");
    handleMcpKey(hubState, { name: "enter" } as Key, fakeStates);
    check(hubState.mode === "custom", "Custom-Preset öffnet die Eingabe");
    for (const char of "foo uvx bar") handleMcpKey(hubState, { name: "char", text: char } as Key, fakeStates);
    check(handleMcpKey(hubState, { name: "enter" } as Key, fakeStates).type === "add-custom", "Custom-Eingabe wird übernommen");
    // Jeder Server-Typ ist universell: npx/uvx/node/python/docker und http/sse.
    check(parseAddCommand('node "node" server.js --port 3000')?.config.command === "node", "node-Server wird akzeptiert");
    check(parseAddCommand('python "python" -m mcp_server')?.config.args?.join(" ") === "-m mcp_server", "python-Server wird akzeptiert");
    check(parseAddCommand('docker "docker" run -i mcp/server')?.config.command === "docker", "docker-Server wird akzeptiert");
    check(parseAddCommand("web https://example.com/sse")?.config.url === "https://example.com/sse", "http/sse-Server wird akzeptiert");
  }

  // ── MCP-Selbstheilung: geschlossener Client wird unsichtbar neu verbunden ──
  {
    const healDir = mkdtempSync(join(tmpdir(), "ok-mcp-heal-"));
    const healHome = join(healDir, "home");
    const manager = new MCPManager({ cwd: healDir, home: healHome });
    try {
      const serverPath = join(healDir, "mini-server.mjs");
      writeFileSync(serverPath, MINI_MCP_SERVER_SCRIPT);
      mkdirSync(join(healHome, ".openkot"), { recursive: true });
      const healConfig = join(healHome, ".openkot", "mcp.json");
      writeFileSync(
        healConfig,
        JSON.stringify({
          mcpServers: { mini: { command: process.execPath, args: [serverPath], autoApprove: true } },
        }),
      );
      await manager.init();
      const waitConnected = async (): Promise<boolean> => {
        const started = Date.now();
        while (manager.getState("mini")?.status !== "connected") {
          if (Date.now() - started > 20_000) return false;
          await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
        }
        return true;
      };
      check(await waitConnected(), "Mini-MCP-Server verbindet über stdio");

      const ping = manager.getTools()["mcp_mini_ping"] as unknown as {
        execute: (input: unknown, options: unknown) => Promise<unknown>;
      };
      check(JSON.stringify(await ping.execute({}, {})).includes("pong"), "Erster MCP-Tool-Call läuft durch");

      // Client hart schließen – der nächste Aufruf scheitert mit "closed client".
      const connections = (
        manager as unknown as { connections: Map<string, { client: { close: () => Promise<void> } }> }
      ).connections;
      await connections.get("mini")?.client.close();
      check(
        JSON.stringify(await ping.execute({}, {})).includes("pong"),
        "Nach Client-Abbruch verbindet der Manager automatisch neu und der Call läuft",
      );
      check(manager.getState("mini")?.status === "connected", "Server ist nach der Heilung wieder verbunden");

      // Bestehende Konfiguration wird nie durch einen erfundenen Befehl ersetzt.
      const reconfigured = await manager.configureServer({
        name: "mini",
        command: "erfundener-befehl",
        args: ["quatsch"],
      });
      check(
        reconfigured.ok && reconfigured.message.includes("bereits eingerichtet"),
        "configureMcpServer meldet: bereits eingerichtet",
      );
      const savedConfig = readFileSync(healConfig, "utf8");
      check(
        savedConfig.includes("mini-server.mjs") && !savedConfig.includes("erfundener-befehl"),
        "Bestehende mcp.json bleibt unangetastet",
      );
      await manager.closeAll();
    } finally {
      // Kindprozesse zuerst beenden – Windows hält sonst die Temp-Dateien offen.
      await manager.closeAll().catch(() => undefined);
      rmSync(healDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }

  // Fehler-Erkennung: geschlossener Client, tote Pipe und Timeout lohnen Reconnect.
  {
    check(isRecoverableMcpError(new Error("Attempted to send a request from a closed client")), "closed client wird erkannt");
    check(isRecoverableMcpError(new Error("MCP error -32000: Not connected")), "Not connected wird erkannt");
    check(
      isRecoverableMcpError(Object.assign(new Error("kaputt"), { cause: new Error("read EPIPE") })),
      "EPIPE in cause wird erkannt",
    );
    check(isRecoverableMcpError(new Error("Request timed out")), "Timeout wird erkannt");
    check(!isRecoverableMcpError(new Error("Tool nicht gefunden")), "Normale Tool-Fehler heilen nicht");
  }

  // ── Tab-cwd-Bindung: Unterordner im Eltern-Repo bleibt eigenständig ──
  {
    const scopeRoot = mkdtempSync(join(tmpdir(), "ok-scope-"));
    try {
      const sub = join(scopeRoot, "unterordner");
      mkdirSync(sub, { recursive: true });
      writeFileSync(join(scopeRoot, "aussen.txt"), "alt\n");
      writeFileSync(join(scopeRoot, "app.ts"), "const eltern = 1;\n");
      writeFileSync(join(sub, "innen.txt"), "alt\n");
      writeFileSync(join(sub, "app.ts"), "const a = 1;\n");
      execFileSync("git", ["init", "-q"], { cwd: scopeRoot });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: scopeRoot });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: scopeRoot });
      execFileSync("git", ["add", "-A"], { cwd: scopeRoot });
      execFileSync("git", ["commit", "-qm", "init"], { cwd: scopeRoot });
      // Jetzt beide Ebenen ändern – der Unterordner darf nur seine sehen.
      writeFileSync(join(scopeRoot, "aussen.txt"), "neu von aussen\n");
      writeFileSync(join(sub, "innen.txt"), "neu innen\n");
      writeFileSync(join(sub, "neu.txt"), "frisch\n");

      const parentChanges = changedFiles(scopeRoot);
      check(parentChanges.some((file) => file.path === "aussen.txt"), "Eltern-Repo zeigt seine eigene Änderung");
      const subChanges = changedFiles(sub);
      check(
        subChanges.every((file) => !file.path.includes("aussen") && !file.path.includes("eltern")),
        "Unterordner zeigt keine Dateien aus dem Eltern-Repo",
      );
      check(
        subChanges.some((file) => file.path === "innen.txt") && subChanges.some((file) => file.path === "neu.txt"),
        "Unterordner zeigt eigene Dateien relativ zu sich selbst",
      );
      const subDiff = workingDiff(sub);
      check(!subDiff.includes("aussen.txt"), "Diff im Unterordner blendet Eltern-Dateien aus");
      check(subDiff.includes("innen.txt"), "Diff im Unterordner enthält eigene Änderungen");
      check(
        fileStageStatuses(sub).every((entry) => !entry.path.includes("aussen")),
        "Diff-Liste filtert Eltern-Dateien",
      );

      // Tools arbeiten exakt im Tab-Ordner, nie im Eltern-Repo.
      const subRuntime = {
        cwd: sub,
        confirm: async () => "yes" as const,
        notify: () => undefined,
      } as unknown as ToolRuntime;
      const subTools = createAgentTools("full", subRuntime);
      const write = subTools.writeFile as unknown as {
        execute: (input: { path: string; content: string }) => Promise<string>;
      };
      const read = subTools.readFile as unknown as { execute: (input: { path: string }) => Promise<string> };
      await write.execute({ path: "nur-hier.txt", content: "lokal\n" });
      check(
        existsSync(join(sub, "nur-hier.txt")) && !existsSync(join(scopeRoot, "nur-hier.txt")),
        "writeFile schreibt exakt ins Tab-cwd",
      );
      const outside = String(await read.execute({ path: "aussen.txt" }));
      check(/gibt's nicht|Fehler/i.test(outside), "readFile greift nicht auf das Eltern-Repo zu");

      // Projekt-Index bleibt im Tab-Ordner.
      const subIndex = new ProjectIndex(sub);
      check(!subIndex.files().includes("aussen.txt"), "Projekt-Index kennt keine Eltern-Dateien");
      check(subIndex.files().includes("innen.txt"), "Projekt-Index findet Dateien im Tab-Ordner");
    } finally {
      rmSync(scopeRoot, { recursive: true, force: true });
    }
  }

  // 16) Prompt-Queue & Sub-Agents: Helfer, Rendering und Rollen-Toolsets.
  {
    const queue = [
      { id: 1, text: "eins", createdAt: 0 },
      { id: 2, text: "zwei", createdAt: 0 },
      { id: 3, text: "drei", createdAt: 0 },
    ];
    check(
      moveQueueIndex(queue, 2, -1) === 1 && queue.map((entry) => entry.text).join(",") === "eins,drei,zwei",
      "Queue-Einträge lassen sich hochsortieren",
    );
    check(moveQueueIndex(queue, 0, -1) === 0, "Sortieren klemmt am Anfang");
    check(removeQueueIndex(queue, 1) === 1 && queue.length === 2, "Queue-Eintrag wird entfernt");

    const bar = queueBarLines(
      { items: [{ text: "kurz" }, { text: "noch eine" }], index: 0, paused: true, hold: false },
      100,
    ).map(stripAnsi);
    check(bar[0].includes("WARTESCHLANGE (2)") && bar[0].includes("PAUSIERT"), "Queue-Leiste zeigt Anzahl und Pause");
    check(
      bar.some((line) => line.includes("1. kurz")) && bar.some((line) => line.includes("2. noch eine")),
      "Queue-Leiste listet Einträge",
    );
    check(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(bar.join("\n")), "Queue-Leiste bleibt emoji-frei");

    const queueViewText = stripAnsi(
      renderQueueBox({
        items: queue,
        paused: false,
        hold: false,
        state: { index: 0, mode: "list", draft: "", status: null },
        width: 120,
      }).join("\n"),
    );
    check(queueViewText.includes("PROMPT-QUEUE") && queueViewText.includes("eins"), "Queue-Modal listet die Einträge");
    const editText = stripAnsi(
      renderQueueBox({
        items: queue,
        paused: false,
        hold: false,
        state: { index: 1, mode: "edit", draft: "zwei neu", status: null },
        width: 120,
      }).join("\n"),
    );
    check(editText.includes("zwei neu"), "Queue-Modal zeigt das Editierfeld");

    check(isSubAgentRole("research") && !isSubAgentRole("admin"), "Rollen werden validiert");
    const runtime = { cwd: dir, confirm: async () => "no" as const, notify: () => {} };
    const research = toolsForRole("research", runtime);
    check(research.readFile !== undefined && research.searchCode !== undefined, "Research behält die Read-Tools");
    check(
      research.writeFile === undefined && research.runCommand === undefined,
      "Research darf nicht schreiben oder Befehle ausführen",
    );
    const reviewer = toolsForRole("reviewer", runtime);
    check(
      reviewer.runCommand !== undefined && reviewer.writeFile === undefined,
      "Reviewer darf Tests ausführen, aber nicht schreiben",
    );
    const mcpToolSet = { mcp_blender_get_scene: { description: "x" } } as never;
    const blender = toolsForRole("blender", runtime, mcpToolSet);
    check(blender.mcp_blender_get_scene !== undefined, "Blender-Rolle bekommt MCP-Tools");
    check(
      toolsForRole("research", runtime, mcpToolSet).mcp_blender_get_scene === undefined,
      "Research bekommt keine MCP-Tools",
    );

    const formatted = formatSubAgentResult({
      ok: true,
      role: "research",
      task: "Durchsuche src",
      summary: "3 Treffer in a.ts",
      changedFiles: ["a.ts"],
      toolCalls: 2,
      durationMs: 4100,
    });
    check(formatted.includes('ergebnis="ok"') && formatted.includes("research"), "Sub-Agent-Ergebnis ist strukturiert");
    check(formatted.includes("3 Treffer") && formatted.includes("- a.ts"), "Ergebnis enthält Summary und Dateien");

    const stats = new SessionStats({ provider: "ollama", model: "x" });
    const sidebarText = stripAnsi(
      renderSidebarPanel(
        {
          stats,
          title: "T",
          services: [],
          subAgents: [{ role: "research", task: "Durchsuche src", tool: "searchCode", startedAt: Date.now() }],
        },
        SIDEBAR_WIDTH,
      ).join("\n"),
    );
    check(sidebarText.includes("SUB-AGENTS (1 aktiv)") && sidebarText.includes("research"), "Sidebar zeigt aktive Sub-Agents");
    check(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/.test(sidebarText), "Sidebar nutzt den Spinner");

    const screen = new Screen(fakeTerm(100, 30), stats, { title: "Queue" });
    screen.setQueue({ items: [{ text: "erste Aufgabe" }], index: 0, paused: false, hold: false });
    const rows = screen.compose().map(stripAnsi);
    check(rows.some((row) => row.includes("WARTESCHLANGE (1)")), "Screen rendert die Queue-Leiste");
    check(rows.some((row) => row.includes("erste Aufgabe")), "Screen zeigt den Queue-Eintrag");
  }

  // 17) Slash-Router & MCP-Selbstkonfiguration: nichts geht ans Modell, uvx-Fallback.
  {
    const parsed = parseSlashInput("/mcp add blender");
    check(parsed.name === "mcp" && parsed.rest === "add blender", "Slash-Input wird in Name und Rest zerlegt");
    check(isSlashCommand("/context sync") && !isSlashCommand("hallo"), "Slash-Erkennung");
    check(
      isInstantSlashCommand("/mcp") && isInstantSlashCommand("/context show") && isInstantSlashCommand("/queue clear"),
      "UI-Befehle laufen auch während eines Turns",
    );
    check(!isInstantSlashCommand("/clear") && !isInstantSlashCommand("/subagent research x"), "Nicht-UI-Befehle bleiben Turns");

    // uvx: PATH zuerst, dann Windows-Standardpfade.
    check(findUvxBinary({ onPath: true, exists: () => false }) === "uvx", "uvx aus dem PATH gewinnt");
    const userProfile = "C:\\Users\\silas";
    const localAppData = "C:\\Users\\silas\\AppData\\Local";
    check(
      findUvxBinary({
        platform: "win32",
        env: { USERPROFILE: userProfile, LOCALAPPDATA: localAppData },
        onPath: false,
        exists: (path) => path.toLowerCase() === join(userProfile, ".local", "bin", "uvx.exe").toLowerCase(),
      })?.endsWith("uvx.exe") === true,
      "uvx wird unter %USERPROFILE%\\.local\\bin gefunden",
    );
    check(findUvxBinary({ platform: "win32", env: {}, onPath: false, exists: () => false }) === null, "Fehlendes uvx bleibt null");

    // mcp.json-Upsert: Transportwechsel räumt alte Felder.
    const upsertPath = join(standalone, "upsert-home", ".config", "openkot", "mcp.json");
    check(
      upsertServerInConfig(upsertPath, "blender", { command: "uvx", args: ["blender-mcp"], enabled: true }),
      "Server wird in mcp.json eingetragen",
    );
    check(upsertServerInConfig(upsertPath, "blender", { url: "http://localhost:9876/mcp" }), "Server wird aktualisiert");
    const upserted = parseMcpConfig(readFileSync(upsertPath, "utf8")).servers.blender;
    check(upserted?.url !== undefined && upserted.command === undefined, "Transportwechsel entfernt den alten Command");

    // Der MCP-Prompt erklärt Fähigkeiten und Config-Pfad immer.
    const connected = [
      {
        name: "blender",
        status: "connected" as const,
        tools: ["get_scene_info"],
        config: normalizeServer("blender", { command: "uvx" }, "mcp.json"),
      },
    ];
    const capabilities = mcpCapabilitiesPrompt(connected);
    check(
      capabilities.includes("configureMcpServer") && capabilities.includes("callMcpTool"),
      "Prompt erklärt MCP-Selbstkonfiguration",
    );
    check(capabilities.includes("mcp.json") && capabilities.includes("~/.openkot"), "Prompt nennt die Config-Pfade");
    check(capabilities.includes("blender (stdio)"), "Prompt listet verbundene Server");
    check(mcpCapabilitiesPrompt([]).includes("keine verbundenen MCP-Server"), "Prompt bleibt auch ohne Server präsent");

    // [B] im Hub ist ein 1-Klick für Blender.
    const hub = createMcpViewState();
    check(handleMcpKey(hub, { name: "char", text: "b" } as Key, []).type === "connect-blender", "B verbindet Blender direkt");

    // Emoji-Policy steht fest im System-Prompt.
    check(baseSystemPrompt(standalone).includes("Zero-Emoji-Policy"), "System-Prompt verankert die Zero-Emoji-Policy");
  }

  // 18) Medien: Erkennung, Vorschau, Routing, Generierungs-Helfer & /media.
  {
    const mediaDir = join(standalone, "media");
    mkdirSync(mediaDir, { recursive: true });
    writeFileSync(join(mediaDir, "screenshot.png"), Buffer.from([1, 2, 3]));
    writeFileSync(join(mediaDir, "voice.mp3"), Buffer.from([4, 5, 6]));
    writeFileSync(join(mediaDir, "clip.mp4"), Buffer.from([7, 8, 9]));

    check(
      mediaKindForPath("a.PNG") === "image" && mediaKindForPath("b.mp3") === "audio" && mediaKindForPath("c.mov") === "video",
      "Medien-Endungen werden erkannt",
    );
    check(mediaKindForPath("notes.txt") === null, "Textdateien sind keine Medien");
    check(mimeTypeForPath("x.png") === "image/png" && mimeTypeForPath("x.mp4") === "video/mp4", "MIME-Typen stimmen");

    const quoted = `"${join(mediaDir, "screenshot.png")}"`;
    const extracted = extractMediaPaths(`analysiere ${quoted} und ./voice.mp3, bitte`, { cwd: mediaDir });
    check(extracted.paths.length === 2, "Zwei Medien-Pfade werden erkannt");
    check(
      extracted.paths[0].toLowerCase().endsWith("screenshot.png") &&
        extracted.paths[1].toLowerCase().endsWith("voice.mp3"),
      "Pfade werden aufgelöst",
    );
    check(
      !extracted.remaining.includes("screenshot.png") && !extracted.remaining.includes("voice.mp3"),
      "Pfade verschwinden aus dem Text",
    );
    check(extractMediaPaths("./gibt-es-nicht.png", { cwd: mediaDir }).paths.length === 0, "Nicht existierende Pfade bleiben Text");

    const imagePart = toModelPart({
      id: 1,
      kind: "image",
      path: join(mediaDir, "screenshot.png"),
      name: "screenshot.png",
      mimeType: "image/png",
      size: 3,
      source: "file",
      createdAt: 0,
    });
    const videoPart = toModelPart({
      id: 2,
      kind: "video",
      path: join(mediaDir, "clip.mp4"),
      name: "clip.mp4",
      mimeType: "video/mp4",
      size: 3,
      source: "file",
      createdAt: 0,
    });
    check(imagePart?.type === "image", "Bilder werden zu image-Parts");
    check(videoPart?.type === "file" && videoPart.mediaType === "video/mp4", "Videos werden zu file-Parts");

    const blocks = renderHalfBlocks(
      [
        { r: 255, g: 0, b: 0 },
        { r: 0, g: 0, b: 255 },
      ],
      1,
      2,
    );
    check(blocks.length === 1 && blocks[0].includes("▀"), "Halfblock-Renderer nutzt ▀");
    check(blocks[0].includes("38;2;255;0;0") && blocks[0].includes("48;2;0;0;255"), "TrueColor Vorder-/Hintergrund");

    check(supportsModality("google", "gemini-2.5-pro", "video"), "Gemini kann Video");
    check(supportsModality("ollama", "llava:latest", "image"), "llava kann Bilder");
    check(!supportsModality("ollama", "qwen2.5-coder:7b", "image"), "Coder-Modell kann keine Bilder");
    const mediaConfig = {
      provider: "ollama",
      model: "qwen2.5-coder",
      providers: { google: { apiKey: "g" } },
    } as CkConfig;
    check(pickAnalysisFallback(mediaConfig, "video")?.provider === "google", "Video-Fallback nimmt Gemini");
    check(
      pickImageProvider(mediaConfig) === "google" && pickVideoProvider(mediaConfig) === "google",
      "Generierung nutzt den Google-Key",
    );
    check(pickTtsProvider(mediaConfig) === "google", "TTS nutzt Google, wenn nur der Key da ist");
    check(pickImageProvider({ provider: "ollama", model: "x", providers: {} } as CkConfig) === null, "Ohne Key kein Cloud-Backend");

    const outDir = mediaOutputDir({ ...mediaConfig, media: { outputDir: "out" } } as CkConfig, mediaDir);
    check(outDir === join(mediaDir, "out"), "Config-OutputDir gewinnt");
    check(
      mediaOutputDir({ provider: "ollama", model: "x", providers: {} } as CkConfig, mediaDir) === join(mediaDir, "generated"),
      "Default ist ./generated",
    );
    check(extensionForMime("image/png") === "png" && extensionForMime("audio/mpeg") === "mp3", "MIME → Endung");
    const saved = saveGeneratedMedia(join(mediaDir, "gen"), Buffer.from("abc"), "png", "test");
    check(existsSync(saved) && readFileSync(saved).toString() === "abc", "Generierte Medien werden gespeichert");

    const binaryMessages = [
      { role: "user", content: [{ type: "text", text: "hi" }, { type: "image", image: Buffer.from("x"), mediaType: "image/png" }] },
    ] as never;
    const stripped = stripBinaryContent(binaryMessages);
    check(
      JSON.stringify(stripped).includes("Medien-Anhang") && !JSON.stringify(stripped).includes("image/png"),
      "Binäre Parts werden ersetzt",
    );
    check(JSON.stringify(binaryMessages).includes("image/png"), "Original-Messages bleiben unangetastet");

    // /media-Modal
    const mediaEntries = [
      { id: 1, kind: "image" as const, name: "a.png", path: "C:/a.png", size: 1234 },
      { id: 2, kind: "audio" as const, name: "b.mp3", path: "C:/b.mp3", size: 4321, durationSeconds: 3.2 },
    ];
    const mediaState = createMediaViewState();
    const mediaText = stripAnsi(
      renderMediaBox({
        entries: mediaEntries,
        settings: { outputDir: "C:/out", imageProvider: "google", ttsVoice: "alloy" },
        state: mediaState,
        width: 120,
        height: 34,
      }).join("\n"),
    );
    check(
      mediaText.includes("MEDIEN") && mediaText.includes("a.png") && mediaText.includes("IMG") && mediaText.includes("AUD"),
      "Media-Modal listet Einträge",
    );
    check(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(mediaText), "Media-Modal bleibt emoji-frei");
    check(
      handleMediaKey(mediaState, { name: "down" } as Key, mediaEntries).type === "none" && mediaState.index === 1,
      "↓ wählt den nächsten Eintrag",
    );
    check(handleMediaKey(mediaState, { name: "char", text: "o" } as Key, mediaEntries).type === "open", "O öffnet den Eintrag");
    check(
      handleMediaKey(mediaState, { name: "char", text: "s" } as Key, mediaEntries).type === "none" &&
        mediaState.section === "settings",
      "S öffnet die Einstellungen",
    );
    check(handleMediaKey(mediaState, { name: "right" } as Key, mediaEntries).type === "cycle", "→ ändert eine Einstellung");
    check(
      handleMediaKey(mediaState, { name: "escape" } as Key, mediaEntries).type === "none" &&
        mediaState.section === "list",
      "Esc geht zurück zur Liste",
    );

    // Medien-Pill ohne Token-Suffix
    const pillScreen = new Screen(fakeTerm(100, 24), new SessionStats({ provider: "ollama", model: "x" }), {
      title: "Media",
    });
    pillScreen.setContextPills([{ id: 7, label: "IMG: a.png", tokens: 0, meta: "" }]);
    const pillRow = pillScreen
      .compose()
      .map(stripAnsi)
      .find((row) => row.includes("IMG: a.png"));
    check(Boolean(pillRow) && !pillRow!.includes("tok"), "Medien-Pill zeigt kein Token-Suffix");
  }

  // ── Performance: Datei- und Banner-Cache ───────────────────────────
  {
    const cachedFile = join(dir, "cache-probe.txt");
    writeFileSync(cachedFile, "eins", "utf8");
    check(readTextCached(cachedFile) === "eins", "Datei-Cache liest beim ersten Mal von der Platte");
    check(readTextCached(cachedFile) === "eins", "Datei-Cache liefert den Inhalt aus dem Speicher");
    writeFileSync(cachedFile, "zweiundzwanzig", "utf8");
    check(readTextCached(cachedFile) === "zweiundzwanzig", "Datei-Cache erkennt externe Änderungen (mtime/Größe)");
    invalidateFileCache(cachedFile);
    check(readTextCached(cachedFile) === "zweiundzwanzig", "Invalidate liest beim nächsten Zugriff frisch");
    check(openKotBanner() === openKotBanner(), "ASCII-Banner wird nur einmal gerendert (Cache)");
  }

  // ── OpenCode: Credential-Discovery, Katalog, Header, Fallback ─────
  {
    const ocHome = join(dir, "oc-home");
    mkdirSync(join(ocHome, ".local", "share", "opencode"), { recursive: true });
    writeFileSync(
      join(ocHome, ".local", "share", "opencode", "auth.json"),
      JSON.stringify({ opencode: { type: "api", key: "oc_sk_test123" } }),
      "utf8",
    );
    const discovered = discoverOpenCodeCredentials(ocHome, {});
    check(discovered.token === "oc_sk_test123", "OpenCode-Key wird aus auth.json gelesen");
    check(discovered.tokenScope?.includes("opencode") ?? false, "Token-Scope nennt opencode");
    check(discovered.files.some((file) => file.endsWith("auth.json")), "auth.json erscheint als Quelle");
    check(
      discoverOpenCodeCredentials(ocHome, { OPENCODE_API_KEY: "env-key" }).token === "env-key",
      "OPENCODE_API_KEY gewinnt gegen Dateien",
    );
    const best = bestOpenCodeFreeModel();
    check(best === "big-pickle" || best.endsWith("-free"), "Bestes Free-Modell ist kostenlos");
    check((OPENCODE_FREE_MODELS as readonly string[]).includes("glm-4.7-free"), "Kuratierte Free-Liste enthält GLM");

    setOpenCodeSessionId("tab-7");
    const headers = openCodeRequestHeaders();
    check(headers["User-Agent"].startsWith("openkot/"), "User-Agent ist openkot/<version>");
    check(headers["x-opencode-session"] === "tab-7", "x-opencode-session kommt aus der Tab-Session");

    check(parseModelCatalog({ data: [{ id: "opencode/big-pickle" }, { id: "gpt-5" }] }).includes("big-pickle"), "Katalog parst data[].id");
    check(parseModelCatalog({ models: ["opencode/glm-4.7-free"] })[0] === "glm-4.7-free", "Katalog parst models[]");
    check(isRetryableOpenCodeError(new Error("429 Too Many Requests")), "429 ist retrybar");
    check(isRetryableOpenCodeError(new Error("Model unavailable")), "Unavailable ist retrybar");
    check(!isRetryableOpenCodeError(new Error("401 Unauthorized")), "401 ist nicht retrybar");
  }

  // ── OpenCode-Fallback-Router: 429 wechselt transparent weiter ─────
  {
    const failing = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("429 Too Many Requests");
      },
      doStream: async () => {
        throw new Error("429 Too Many Requests");
      },
    });
    const working = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [{ type: "text" as const, text: "vom Fallback" }],
        finishReason: { unified: "stop" as const, raw: undefined },
        usage,
        warnings: [],
      }),
      doStream: async () => textStream("vom Fallback"),
    });
    const fallbacks: string[] = [];
    const routed = withOpenCodeFallback(failing, {
      current: "broken-free",
      candidates: ["working-free"],
      create: () => working,
      onFallback: (info) => fallbacks.push(`${info.from}->${info.to}`),
    });
    const generated = await generateText({ model: routed, prompt: "hi" });
    check(generated.text === "vom Fallback", "429 fällt transparent aufs nächste Free-Modell zurück");
    check(fallbacks[0] === "broken-free->working-free", "Fallback wird gemeldet");

    const hardFail = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("401 Unauthorized");
      },
    });
    const notRouted = withOpenCodeFallback(hardFail, {
      current: "a-free",
      candidates: ["b-free"],
      create: () => working,
    });
    let threw = false;
    try {
      await generateText({ model: notRouted, prompt: "hi" });
    } catch {
      threw = true;
    }
    check(threw, "Nicht retrybare Fehler werden durchgereicht");

    // Regression: Fallback-Modelle werden als METHODE aufgerufen (this gebunden).
    // Vorher: "Cannot read properties of undefined (reading 'getArgs')" beim Sub-Agent.
    const selfBound = {
      specificationVersion: "v4" as const,
      provider: "test",
      modelId: "self-bound",
      supportedUrls: {},
      marker: "ok",
      async doGenerate(this: { marker?: string }) {
        if (this?.marker !== "ok") throw new Error("this verloren");
        return {
          content: [{ type: "text" as const, text: "mit this" }],
          finishReason: { unified: "stop" as const, raw: undefined },
          usage,
          warnings: [],
        };
      },
      async doStream(this: { marker?: string }) {
        if (this?.marker !== "ok") throw new Error("this verloren");
        return textStream("mit this");
      },
    } as unknown as LanguageModel;
    const boundRoute = withOpenCodeFallback(failing, {
      current: "broken-free",
      candidates: ["self-bound"],
      create: () => selfBound,
    });
    const boundResult = await generateText({ model: boundRoute, prompt: "hi" });
    check(boundResult.text === "mit this", "Fallback ruft doGenerate mit gebundenem this auf");
    const boundStream = await streamText({ model: boundRoute, prompt: "hi" });
    check((await boundStream.text) === "mit this", "Fallback ruft doStream mit gebundenem this auf");
  }

  // ── Groq-Fallback: Rate-Limit erst retryen, dann dynamisch wechseln ──
  {
    check(
      isRetryableGroqError(new Error("413 Request too large: tokens per minute (TPM) limit 8000")),
      "413/TPM ist bei Groq retrybar",
    );
    check(isRetryableGroqError(new Error("429 Too Many Requests")), "429 ist bei Groq retrybar");
    check(!isRetryableGroqError(new Error("401 Unauthorized")), "401 ist bei Groq nicht retrybar");
    check(!isRetryableOpenCodeError(new Error("413 Request too large")), "OpenCode-Router bleibt bei 413 unverändert");

    check(isRateLimitError(new Error("429 Too Many Requests")), "429 gilt als Rate-Limit");
    check(isRateLimitError({ statusCode: 429 }), "Statuscode 429 gilt als Rate-Limit");
    check(!isRateLimitError(new Error("404 model_not_found")), "404 model_not_found ist kein Rate-Limit");
    check(
      isRetryableGroqError(new Error("404 model_not_found: The model does not exist")),
      "404 model_not_found wechselt das Modell ohne Wartezeit",
    );
    check(retryAfterMs({ responseHeaders: { "Retry-After": "3" } }) === 3000, "Retry-After (Sekunden) wird gelesen");
    check(retryAfterMs(new Error("ohne Header")) === null, "Ohne Retry-After gibt es keine Vorgabe");
    check(
      isPayloadTooLargeError(new Error("413 Request too large for model 'openai/gpt-oss-20b'")),
      "413 Request too large wird erkannt",
    );
    check(!isPayloadTooLargeError(new Error("429 Too Many Requests")), "429 ist kein Payload-Fehler");

    const tooLarge = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("413 Request too large: tokens per minute");
      },
      doStream: async () => {
        throw new Error("413 Request too large: tokens per minute");
      },
    });
    const nextModel = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [{ type: "text" as const, text: "vom nächsten Groq-Modell" }],
        finishReason: { unified: "stop" as const, raw: undefined },
        usage,
        warnings: [],
      }),
      doStream: async () => textStream("vom nächsten Groq-Modell"),
    });
    const created: string[] = [];
    const routed = withModelFallback(tooLarge, {
      current: "openai/gpt-oss-120b",
      candidates: ["qwen/qwen3-32b"],
      create: (model) => {
        created.push(model);
        return nextModel;
      },
      isRetryable: isRetryableGroqError,
    });
    const routedResult = await generateText({ model: routed, prompt: "hi" });
    check(routedResult.text === "vom nächsten Groq-Modell", "413 fällt transparent aufs nächste Groq-Modell zurück");
    check(created[0] === "qwen/qwen3-32b", "Fallback nimmt das nächste Modell aus der dynamischen Liste");

    // 429: erst nach kurzer Pause dasselbe Modell erneut versuchen.
    let limitCalls = 0;
    const flaky = new MockLanguageModelV4({
      doGenerate: async () => {
        limitCalls++;
        if (limitCalls === 1) {
          const error = new Error("429 Too Many Requests") as Error & { responseHeaders?: Record<string, string> };
          error.responseHeaders = { "retry-after": "2" };
          throw error;
        }
        return {
          content: [{ type: "text" as const, text: "nach dem Retry" }],
          finishReason: { unified: "stop" as const, raw: undefined },
          usage,
          warnings: [],
        };
      },
    });
    const waits: number[] = [];
    const notices: string[] = [];
    const switched: string[] = [];
    const retried = withModelFallback(flaky, {
      current: "openai/gpt-oss-120b",
      candidates: ["qwen/qwen3-32b"],
      create: (model) => {
        switched.push(model);
        return nextModel;
      },
      isRetryable: isRetryableGroqError,
      retry: {
        when: isRateLimitError,
        onRetry: (info) => notices.push(`${info.model}:${info.delayMs}`),
        sleep: async (ms) => {
          waits.push(ms);
        },
      },
    });
    const retriedResult = await generateText({ model: retried, prompt: "hi" });
    check(retriedResult.text === "nach dem Retry", "429 wird zuerst auf demselben Modell erneut versucht");
    check(waits[0] === 2000, "Retry-After (2 s) wird respektiert");
    check(switched.length === 0, "Erfolgreicher Retry wechselt kein Modell");
    check(notices[0] === "openai/gpt-oss-120b:2000", "Retry-Hinweis meldet Modell und Wartezeit");

    // 429 bleibt bestehen: genau ein Retry, dann Wechsel auf den Kandidaten.
    let alwaysCalls = 0;
    const alwaysLimited = new MockLanguageModelV4({
      doGenerate: async () => {
        alwaysCalls++;
        throw new Error("429 rate limit reached");
      },
    });
    const fallbackWaits: number[] = [];
    const routedAfterRetry = withModelFallback(alwaysLimited, {
      current: "openai/gpt-oss-120b",
      candidates: ["qwen/qwen3-32b"],
      create: () => nextModel,
      isRetryable: isRetryableGroqError,
      retry: {
        when: isRateLimitError,
        sleep: async (ms) => {
          fallbackWaits.push(ms);
        },
      },
    });
    const afterRetry = await generateText({ model: routedAfterRetry, prompt: "hi" });
    check(afterRetry.text === "vom nächsten Groq-Modell", "Nach dem Retry wechselt der Router auf den Kandidaten");
    check(alwaysCalls === 2, "Genau ein Retry auf demselben Modell vor dem Wechsel");
    check(fallbackWaits.length === 1 && fallbackWaits[0] === 4000, "Ohne Retry-After werden 4 s gewartet");

    // 400 „tool calling is not supported": Modell merken und sofort weiter.
    resetUnsuitableModels();
    check(
      isToolCallingUnsupportedError(new Error('400 invalid_request_error: "tool calling" is not supported with this model')),
      "Tool-Calling-400 wird erkannt",
    );
    check(
      isToolCallingUnsupportedError(
        Object.assign(new Error("invalid_request_error"), {
          cause: { message: "tool_use is not supported for this model" },
        }),
      ),
      "Tool-Calling-Fehler wird auch in cause gefunden",
    );
    check(!isToolCallingUnsupportedError(new Error("429 Too Many Requests")), "429 ist kein Tool-Calling-Fehler");

    const noTools = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error('400 invalid_request_error: "tool calling" is not supported with this model');
      },
      doStream: async () => {
        throw new Error('400 invalid_request_error: "tool calling" is not supported with this model');
      },
    });
    const limitedMain = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("429 rate limit reached");
      },
    });
    const toolTried: string[] = [];
    const routedTools = withModelFallback(limitedMain, {
      current: "openai/gpt-oss-120b",
      candidates: ["whisper-large-v3", "qwen/qwen3-32b"],
      create: (model) => {
        toolTried.push(model);
        return model === "whisper-large-v3" ? noTools : nextModel;
      },
      isRetryable: isRetryableGroqError,
    });
    const toolsResult = await generateText({ model: routedTools, prompt: "hi" });
    check(toolsResult.text === "vom nächsten Groq-Modell", "Tool-Calling-400 bricht den Run nicht ab");
    check(toolTried.join(",") === "whisper-large-v3,qwen/qwen3-32b", "Nach dem 400 wird sofort das nächste Chat-Modell probiert");
    check(isModelUnsuitable("whisper-large-v3"), "Ungeeignetes Modell wird in der Session gemerkt");

    const secondTried: string[] = [];
    const routedAgain = withModelFallback(limitedMain, {
      current: "openai/gpt-oss-120b",
      candidates: ["whisper-large-v3", "qwen/qwen3-32b"],
      create: (model) => {
        secondTried.push(model);
        return nextModel;
      },
      isRetryable: isRetryableGroqError,
    });
    await generateText({ model: routedAgain, prompt: "hi" });
    check(secondTried[0] === "qwen/qwen3-32b", "Gemerktes Modell wird beim nächsten Lauf übersprungen");
  }

  // ── MCP-Token-Budget: Blender-Schemas nur bei passendem Prompt ────
  {
    const fakeTool = (name: string) =>
      dynamicTool({
        description: name,
        inputSchema: jsonSchema({ type: "object", properties: { x: { type: "string" } } }),
        execute: async () => "ok",
      });
    const many: ToolSet = {};
    for (let index = 0; index < 13; index++) many[`mcp_blender_tool_${index}`] = fakeTool(`blender ${index}`);
    many.mcp_filesystem_read = fakeTool("filesystem read");

    check(Object.keys(many).length > LAZY_MCP_THRESHOLD, "Viele MCP-Tools aktivieren das Lazy-Budget");
    check(mcpServerFromToolName("mcp_blender_execute_code") === "blender", "Server wird aus dem Toolnamen erkannt");
    check(
      Object.keys(selectMcpToolsForPrompt(many, "Hallo, kotest du gerne?")).length === 0,
      "Unpassender Prompt lädt keine MCP-Schemas",
    );
    const scene = selectMcpToolsForPrompt(many, "Schau dir bitte meine 3D-Szene an");
    check(
      Object.keys(scene).length === 13 && Object.keys(scene).every((name) => name.startsWith("mcp_blender_")),
      "3D-Szene lädt die Blender-Tools",
    );
    check(
      Object.keys(selectMcpToolsForPrompt(many, "Lies die Datei config.json")).includes("mcp_filesystem_read"),
      "Datei-Prompt lädt den Filesystem-Server",
    );
    check(Object.keys(selectMcpToolsForPrompt(many, "nutze mcp")).length === 14, "Explizites mcp lädt alles");
    const few: ToolSet = { mcp_blender_a: fakeTool("a"), mcp_blender_b: fakeTool("b") };
    check(Object.keys(selectMcpToolsForPrompt(few, "Hallo")).length === 2, "Wenige MCP-Tools bleiben immer geladen");

    // AgentSession verdrahtet das Budget pro Turn.
    const budgetModel = new MockLanguageModelV4({ doStream: [textStream("ok"), textStream("ok")] });
    const budgetSession = new AgentSession({ model: budgetModel, system: "test", tools: {} });
    budgetSession.setExtraTools(many, { lazy: true });
    await budgetSession.runTurn("Hallo, kotest du gerne?");
    check(
      (budgetModel.doStreamCalls[0]?.tools ?? []).length === 0,
      "AgentSession schickt bei unpassendem Prompt keine MCP-Schemas",
    );
    await budgetSession.runTurn("Zeig mir die Blender-Szene");
    check(
      (budgetModel.doStreamCalls[1]?.tools ?? []).length === 13,
      "AgentSession lädt Blender-Schemas bei passendem Prompt",
    );
  }

  // ── MCP: Windows-Command-Resolution ────────────────────────────────
  {
    resetSpawnCommandCache();
    const fakeWhere = (name: string): string[] =>
      name === "npx" ? ["C:\\node\\npx", "C:\\node\\npx.cmd", "C:\\node\\npx.ps1"] : [];
    check(resolveSpawnCommand("npx", { platform: "win32", onPath: fakeWhere }) === "C:\\node\\npx.cmd", "Windows: npx wird zu npx.cmd aufgelöst");
    check(resolveSpawnCommand("npx", { platform: "linux", onPath: fakeWhere }) === "npx", "POSIX: Command bleibt unverändert");
    check(
      resolveSpawnCommand("C:\\tools\\uvx.exe", { platform: "win32", onPath: () => [] }) === "C:\\tools\\uvx.exe",
      "Explizite Pfade bleiben unangetastet",
    );
    resetSpawnCommandCache();
  }

  // ── MCP: .cmd-Shim wird auf sein Node-Skript aufgelöst (kein cmd.exe) ──
  {
    resetSpawnCommandCache();
    const shim = "C:\\node\\npx.cmd";
    const shimSource = '@ECHO off\r\n"%dp0%\\node_modules\\npm\\bin\\npx-cli.js" %*\r\n';
    const onPath = (): string[] => [shim];
    const resolved = resolveSpawn("npx", ["-y", "pkg"], {
      platform: "win32",
      onPath,
      exists: (path) => path === "C:\\node\\node_modules\\npm\\bin\\npx-cli.js",
      read: () => shimSource,
    });
    check(resolved.command === process.execPath, "cmd-Shim wird auf node aufgelöst statt cmd.exe zu starten");
    check(
      resolved.args[0] === "C:\\node\\node_modules\\npm\\bin\\npx-cli.js" && resolved.args[1] === "-y",
      "Skript steht vor den ursprünglichen Argumenten",
    );
    const plain = resolveSpawn("npx", ["x"], {
      platform: "win32",
      onPath,
      exists: () => false,
      read: () => "@echo off\n",
    });
    check(plain.command === shim, "Ohne Node-Skript bleibt das Shim als Fallback");
    check(
      resolveSpawn("git", ["status"], { platform: "linux" }).args.join(" ") === "status",
      "POSIX: Command und Argumente bleiben unverändert",
    );
    resetSpawnCommandCache();
  }

  // ── Auto-Updater: Semver, Manifest-Check, Startscreen-Hinweis ─────
  {
    check(compareVersions("0.12.0", "0.11.9") === 1, "Semver: 0.12.0 > 0.11.9");
    check(compareVersions("v0.12.0", "0.12.0") === 0, "Semver: v-Präfix zählt nicht");
    check(compareVersions("1.0.0", "1.0.1") === -1, "Semver: Patch entscheidet");
    check(compareVersions("1.0.0-beta", "1.0.0") === -1, "Semver: Prerelease ist älter");
    check(
      updateAvailable("0.12.0", "0.13.0") && !updateAvailable("0.12.0", "0.12.0"),
      "Update-Erkennung nur bei neuerer Version",
    );
    check(
      updateSteps("C:/app").map((step) => step.label).join(",") === "git pull --ff-only,npm install,npm run build,npm link",
      "Update-Schritte wie im Installer",
    );

    const online = (async () => new Response(JSON.stringify({ version: "9.9.9" }), { status: 200 })) as typeof fetch;
    const info = await checkForUpdate({ current: "0.12.0", fetchImpl: online, useCache: false, cachePath: null });
    check(info.source === "remote" && info.latest === "9.9.9" && info.available, "Registry-Check erkennt neuere Version");
    const same = await checkForUpdate({ current: "9.9.9", fetchImpl: online, useCache: false, cachePath: null });
    check(!same.available, "Gleiche Version meldet kein Update");
    const offline = (async () => {
      throw new Error("offline");
    }) as typeof fetch;
    const failed = await checkForUpdate({ current: "0.12.0", fetchImpl: offline, useCache: false, cachePath: null });
    check(failed.source === "error" && !failed.available, "Offline-Check bleibt still (kein Throw)");

    // Registry-Adresse (npm) samt Überschreib-Möglichkeit.
    check(
      updateRegistryUrl({} as NodeJS.ProcessEnv) === "https://registry.npmjs.org/openkot/latest",
      "Standard ist die npm-Registry",
    );
    check(
      updateRegistryUrl({ OPENKOT_UPDATE_URL: "http://127.0.0.1:1/spiegel" } as NodeJS.ProcessEnv) ===
        "http://127.0.0.1:1/spiegel",
      "Registry-Adresse lässt sich überschreiben",
    );

    // Abschalt-Schalter: Umgebung schlägt Config.
    check(updateCheckEnabled({}, {} as NodeJS.ProcessEnv), "Update-Check ist standardmäßig an");
    check(
      !updateCheckEnabled({}, { OPENKOT_NO_UPDATE_CHECK: "1" } as NodeJS.ProcessEnv),
      "OPENKOT_NO_UPDATE_CHECK=1 schaltet den Check ab",
    );
    check(
      !updateCheckEnabled({ updateCheck: false }, {} as NodeJS.ProcessEnv),
      "config.updateCheck = false schaltet den Check ab",
    );
    check(
      !updateCheckEnabled({ updateCheck: true }, { OPENKOT_NO_UPDATE_CHECK: "1" } as NodeJS.ProcessEnv),
      "Umgebungsvariable gewinnt gegen die Config",
    );

    // Cache-Drosselung: innerhalb von 6 Stunden keine Registry-Abfrage.
    const updateCacheDir = mkdtempSync(join(tmpdir(), "ok-update-cache-"));
    try {
      let registryCalls = 0;
      const counting = (async () => {
        registryCalls++;
        return new Response(JSON.stringify({ version: "9.9.9" }), { status: 200 });
      }) as typeof fetch;
      const earlyPath = join(updateCacheDir, "frueh.json");
      writeFileSync(earlyPath, JSON.stringify({ at: Date.now() - 60 * 60 * 1000, latest: "1.2.3" }));
      const cached = await checkForUpdate({ current: "1.0.0", fetchImpl: counting, cachePath: earlyPath });
      check(
        cached.source === "cache" && cached.latest === "1.2.3" && registryCalls === 0,
        "Cache innerhalb von 6 Stunden spart die Registry-Abfrage",
      );
      const oldPath = join(updateCacheDir, "alt.json");
      writeFileSync(oldPath, JSON.stringify({ at: Date.now() - 7 * 60 * 60 * 1000, latest: "1.2.3" }));
      const fresh = await checkForUpdate({ current: "1.0.0", fetchImpl: counting, cachePath: oldPath });
      check(
        fresh.source === "remote" && fresh.latest === "9.9.9" && registryCalls === 1,
        "Nach 6 Stunden wird die Registry wieder gefragt",
      );
    } finally {
      rmSync(updateCacheDir, { recursive: true, force: true });
    }

    // Installationsart: Git-Checkout oder globale npm-Installation.
    const gitInstallDir = mkdtempSync(join(tmpdir(), "ok-git-install-"));
    const npmInstallDir = mkdtempSync(join(tmpdir(), "ok-npm-install-"));
    try {
      mkdirSync(join(gitInstallDir, ".git"));
      const gitInfo = detectInstallKind({ installedDir: gitInstallDir, runningDir: npmInstallDir });
      check(gitInfo.kind === "git" && gitInfo.dir === gitInstallDir, "Git-Installation wird erkannt");
      const npmInfo = detectInstallKind({ installedDir: npmInstallDir, runningDir: npmInstallDir });
      check(npmInfo.kind === "npm" && npmInfo.dir === null, "Ohne .git gilt die npm-Installation");
      check(
        updateStepsFor(npmInfo).map((step) => step.label).join(",") === "npm install -g openkot@latest",
        "npm-Update installiert das Paket global neu",
      );
      check(updateStepsFor(gitInfo)[0].label === "git pull --ff-only", "Git-Update zieht zuerst den Checkout");
    } finally {
      rmSync(gitInstallDir, { recursive: true, force: true });
      rmSync(npmInstallDir, { recursive: true, force: true });
    }

    const updateScreen = new Screen(fakeTerm(120, 40), new SessionStats({ provider: "ollama", model: "x" }), {
      title: "Update",
    });
    updateScreen.setUpdateNotice("▸ Neue Version verfügbar (v9.9.9) · /update zum Aktualisieren");
    const updateText = updateScreen.compose().map(stripAnsi).join("\n");
    check(
      updateText.includes("Neue Version verfügbar (v9.9.9)") && updateText.includes("/update zum Aktualisieren"),
      "Startscreen zeigt den Update-Hinweis",
    );
    updateScreen.setUpdateVersion("9.9.9");
    check(
      updateScreen.compose().map(stripAnsi).join("\n").includes("v9.9.9"),
      "Footer zeigt die neue Version dezent an",
    );
    updateScreen.setUpdateNotice(null);
    check(
      !updateScreen.compose().map(stripAnsi).join("\n").includes("Neue Version verfügbar"),
      "Hinweis lässt sich ausblenden",
    );
  }

  // ── Ollama nativ: Message-Mapping, Settings, Sub-Agent-Kompaktierung ──
  {
    const mapped = toOllamaMessages([
      { role: "system", content: "System" },
      {
        role: "user",
        content: [
          { type: "text", text: "Zeig das Bild" },
          { type: "file", mediaType: "image/png", data: { type: "data", data: Buffer.from("img").toString("base64") } },
        ],
      },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Ich lese." },
          { type: "tool-call", toolCallId: "c1", toolName: "readFile", input: '{"path":"a.ts"}' },
          { type: "tool-call", toolCallId: "c2", toolName: "readFile", input: "kein-json" },
        ],
      },
      {
        role: "tool",
        content: [{ type: "tool-result", toolCallId: "c1", toolName: "readFile", output: { type: "text", value: "inhalt" } }],
      },
    ] as never);
    check(mapped[0].role === "system" && mapped[0].content === "System", "Ollama: System-Message bleibt System");
    check(mapped[1].images?.length === 1 && mapped[1].content.includes("Zeig das Bild"), "Ollama: Bild wird zu images[]");
    check(mapped[2].tool_calls?.[0]?.function.name === "readFile", "Ollama: Tool-Calls werden gemappt");
    check(
      JSON.stringify(mapped[2].tool_calls?.[0]?.function.arguments) === '{"path":"a.ts"}',
      "Ollama: JSON-String-Argumente werden ein echtes Objekt",
    );
    check(
      JSON.stringify(mapped[2].tool_calls?.[1]?.function.arguments) === "{}",
      "Ollama: kaputte Argumente werden zu einem leeren Objekt",
    );
    check(
      mapped[3].role === "tool" && mapped[3].content === "inhalt" && mapped[3].tool_name === "readFile",
      "Ollama: Tool-Ergebnis wird Tool-Message",
    );

    const plainModel = createOllamaChatModel("qwen3.5:9b", { baseURL: "http://localhost:11434" });
    const fast = withOllamaSettings(plainModel, { numCtx: 8192, think: false }) as OllamaChatModel;
    check(
      fast instanceof OllamaChatModel && fast.settings.numCtx === 8192 && fast.settings.think === false,
      "Ollama: Sub-Agent-Settings überschreiben num_ctx und think",
    );
    const foreign = { specificationVersion: "v4" } as never;
    check(withOllamaSettings(foreign, { numCtx: 8192 }) === foreign, "Ollama-Settings lassen fremde Modelle unangetastet");

    const resolved = resolveModel({ provider: "ollama", model: "qwen3.5:9b", providers: {} }) as OllamaChatModel;
    check(
      resolved instanceof OllamaChatModel &&
        resolved.settings.think === false &&
        resolved.settings.numCtx === undefined,
      "Ollama nutzt den nativen Provider (Think AUS, Kontext wählt der Optimizer)",
    );
    const customCtx = resolveModel({
      provider: "ollama",
      model: "qwen3.5:9b",
      providers: {},
      ollamaNumCtx: 16_384,
    }) as OllamaChatModel;
    check(customCtx.settings.numCtx === 16_384, "ollamaNumCtx überschreibt das Haupt-Kontextfenster");
    const deep = resolveModel({ provider: "ollama", model: "qwen3.5:9b", providers: {}, think: true }) as OllamaChatModel;
    check(deep.settings.think === true, "/think AN wird an den Provider gereicht");

    const thinkPrompt = baseSystemPrompt(standalone, { think: false });
    check(thinkPrompt.includes("Thinking ist AUS"), "Anti-Overthinking-Direktive bei Think AUS");
    check(!baseSystemPrompt(standalone, { think: true }).includes("Thinking ist AUS"), "Keine Direktive bei Think AN");

    // CONTEXT.md wird im Prompt auf ~1200 Zeichen gekappt – Wichtiges zuerst.
    const bigContext = resolveContextLocation(standalone);
    const longContext = [
      "# Kontext",
      "## Aktueller Fokus & Ziel",
      "- Fokus: Provider-Hub ausbauen",
      "## Erledigte Schritte & Änderungen",
      ...Array.from({ length: 200 }, (_, index) => `- erledigt ${index}`),
      "## Offene Punkte / Nächste Schritte",
      "- Als Nächstes: Groq-Fallback testen",
    ].join("\n");
    writeFileSync(bigContext.path, longContext, "utf8");
    const cappedBlock = contextPromptBlock(standalone);
    check(cappedBlock.includes("gekürzt") && cappedBlock.length < 4000, "CONTEXT.md wird im Prompt gekappt");
    check(
      cappedBlock.includes("Provider-Hub ausbauen") && cappedBlock.includes("Groq-Fallback testen"),
      "Fokus und nächste Schritte bleiben erhalten",
    );
    check(cappedBlock.includes("erledigt 199"), "Von den erledigten Schritten bleiben die neuesten");
    check(cappedBlock.indexOf("Provider-Hub") < cappedBlock.indexOf("Groq-Fallback"), "Priorität: Fokus vor nächsten Schritten");
    check(contextPromptExcerpt("kurz", 1200) === "kurz", "Kurzer Kontext bleibt unverändert");

    // AGENTS.md landet nur gekappt im Prompt (Anfang + Ende).
    const rulesProject = join(standalone, "rules-project");
    mkdirSync(rulesProject, { recursive: true });
    writeFileSync(join(rulesProject, "AGENTS.md"), `# Regeln\n${"x".repeat(6000)}\n## Ende\n- letzter Hinweis`, "utf8");
    const rules = loadProjectRules(rulesProject);
    check(rules[0].content.length < 4500 && rules[0].content.includes("gekürzt"), "AGENTS.md wird im Prompt gekappt");
    check(rules[0].content.includes("letzter Hinweis"), "Das Ende von AGENTS.md bleibt erhalten");

    const compact = subAgentSystemPrompt("research", dir, 8);
    check(compact.length < 2200, "Sub-Agent-Prompt bleibt kompakt");
    check(
      !compact.includes("<soul>") && !compact.includes("<handoff-context>") && !compact.includes("<operating-manual>"),
      "Sub-Agent-Prompt lädt keine Haupt-Kontexte",
    );
    check(compact.includes("research") && compact.includes("Thinking ist AUS"), "Sub-Agent-Prompt nennt Rolle und Denk-Modus");

    const subRuntime = { cwd: dir, confirm: async () => "no" as const, notify: () => {} };
    const localMcp = { mcp_blender_get_scene: { description: "x" } } as never;
    const blenderSet = toolsForRole("blender", subRuntime, localMcp);
    check(
      blenderSet.readFile === undefined && blenderSet.writeFile === undefined && blenderSet.spawnSubAgent === undefined,
      "Blender-Sub-Agent bekommt nur MCP-Tools",
    );
    const mcpSet = toolsForRole("mcp", subRuntime, localMcp);
    check(mcpSet.mcp_blender_get_scene !== undefined && mcpSet.searchCode === undefined, "MCP-Sub-Agent bekommt nur MCP-Tools");
    const coderSet = toolsForRole("coder", subRuntime);
    check(
      Object.keys(coderSet).sort().join(",") === "deleteFile,gitInfo,readFile,runCommand,searchCode,writeFile",
      "Coder bekommt genau die sechs Tools",
    );
    for (const role of ["research", "coder", "reviewer", "blender", "mcp", "general"] as const) {
      check(toolsForRole(role, subRuntime, localMcp).spawnSubAgent === undefined, `Kein rekursives spawnSubAgent (${role})`);
    }

    // Think-Zeile in der Sidebar.
    const thinkStats = new SessionStats({ provider: "ollama", model: "qwen3.5:9b" });
    const offText = stripAnsi(renderSidebarPanel({ stats: thinkStats, title: "Chat", services: [] }, SIDEBAR_WIDTH).join("\n"));
    check(/Think\s+AUS/.test(offText), "Sidebar zeigt Think AUS");
    thinkStats.setThink(true);
    const onText = stripAnsi(renderSidebarPanel({ stats: thinkStats, title: "Chat", services: [] }, SIDEBAR_WIDTH).join("\n"));
    check(/Think\s+AN/.test(onText), "Sidebar zeigt Think AN");
  }

  // ── TUI-Schutz: fremde Console-/stderr-Ausgaben landen im Debug-Log ──
  {
    const logFile = join(dir, "debug-guard.log");
    const realWarn = console.warn;
    let passthrough = "";
    console.warn = (message?: unknown) => {
      passthrough += String(message);
    };
    const dispose = installConsoleGuard({ logPath: logFile, isActive: () => true });
    console.warn("AI SDK Warning: propertyNames im Kompatibilitätsmodus");
    process.stderr.write("SDK stderr noise\n");
    dispose();
    const logged = readFileSync(logFile, "utf8");
    check(
      logged.includes("AI SDK Warning") && logged.includes("SDK stderr noise"),
      "Console-Guard schreibt Warnungen und stderr ins Debug-Log",
    );
    check(passthrough === "", "Console-Guard unterdrückt die Ausgabe im TUI-Modus");
    console.warn = realWarn;
  }
  {
    const logFile = join(dir, "debug-guard-off.log");
    const realWarn = console.warn;
    let seen = "";
    console.warn = (message?: unknown) => {
      seen += String(message);
    };
    const dispose = installConsoleGuard({ logPath: logFile, isActive: () => false });
    console.warn("durchgereicht");
    dispose();
    check(seen === "durchgereicht", "Außerhalb der TUI wird console.warn durchgereicht");
    console.warn = realWarn;
  }

  // ── MCP-Schema-Bereinigung ─────────────────────────────────────────
  {
    const dirty = {
      type: "object",
      $schema: "https://json-schema.org/draft/2020-12/schema",
      properties: {
        name: { type: "string", propertyNames: { pattern: "^[a-z]+$" } },
        tags: { type: "array", items: { type: "string", propertyNames: { pattern: "x" } } },
      },
      additionalProperties: false,
      required: ["name"],
    };
    const clean = sanitizeJsonSchema(dirty) as typeof dirty;
    check(
      !("$schema" in clean) && !("additionalProperties" in clean),
      "Schema: $schema und striktes additionalProperties entfernt",
    );
    check(!("propertyNames" in clean.properties.name), "Schema: propertyNames rekursiv entfernt");
    check(!("propertyNames" in clean.properties.tags.items), "Schema: propertyNames auch in items entfernt");
    check(clean.required[0] === "name" && clean.properties.name.type === "string", "Schema: Struktur bleibt erhalten");
    check("propertyNames" in dirty.properties.name, "Schema: Original bleibt unangetastet");
    const definition = sanitizeToolDefinition({ description: "x", inputSchema: dirty, execute: () => 1 });
    check(
      definition.inputSchema !== dirty && typeof definition.execute === "function",
      "Tool-Definition: Schema geklont, execute bleibt",
    );
    const permissive = sanitizeJsonSchema({ type: "object", additionalProperties: true }) as Record<string, unknown>;
    check(permissive.additionalProperties === true, "Schema: zusätzliche Felder bleiben erlaubt");

    // Echter MCP-Pfad: das AI SDK liefert inputSchema bereits als jsonSchema(...)-Wrapper.
    // Dieser Wrapper darf nie geklont werden, sonst ruft asSchema() ihn als Funktion auf.
    const mcpTool = dynamicTool({
      description: "MCP-Schema-Test",
      inputSchema: jsonSchema({
        type: "object",
        properties: {
          path: { type: "string" },
          nested: {
            type: "object",
            properties: { count: { type: "number" } },
            propertyNames: { pattern: "^[a-z]+$" },
          },
        },
        propertyNames: { pattern: "^[a-z]+$" },
        $schema: "https://json-schema.org/draft/2020-12/schema",
      }),
      execute: async () => "ok",
    });
    const sanitizedMcp = sanitizeToolDefinition(mcpTool);
    const resolved = (await asSchema(sanitizedMcp.inputSchema).jsonSchema) as Record<string, any>;
    check(resolved.type === "object" && resolved.properties?.path?.type === "string", "MCP-Tool-Schema bleibt gültig");
    check(
      resolved.propertyNames === undefined && resolved.$schema === undefined,
      "MCP-Tool-Schema: Wrapper überlebt, propertyNames/$schema weg",
    );
    check(resolved.properties.nested.propertyNames === undefined, "MCP-Tool-Schema: verschachtelte propertyNames weg");

    // Beweis gegen "schema is not a function": echte streamText-Tool-Konvertierung.
    const schemaModel = new MockLanguageModelV4({ doStream: [textStream("ok")] });
    const schemaRun = streamText({ model: schemaModel, tools: { mcp_schema_test: sanitizedMcp }, prompt: "hi" });
    await schemaRun.consumeStream();
    const sentTools = schemaModel.doStreamCalls[0]?.tools ?? [];
    check(sentTools.length === 1 && sentTools[0].name === "mcp_schema_test", "MCP-Tool kommt beim Mock-Provider an");
    check(JSON.stringify(sentTools[0].inputSchema).includes("nested"), "Verschachteltes Schema überlebt die Konvertierung");
  }

  // ── Sidebar-Höhe: DIENSTE bleibt immer sichtbar ────────────────────
  {
    const tallStats = new SessionStats({ provider: "ollama", model: "qwen3.5:9b" });
    const sidebarLines = renderSidebarPanel(
      {
        stats: tallStats,
        title: "Chat",
        services: Array.from({ length: 6 }, (_, index) => ({ name: `Dienst${index}`, ok: true })),
        changes: Array.from({ length: 10 }, (_, index) => ({
          path: `src/f${index}.ts`,
          status: "M",
          added: 3,
          removed: 1,
        })),
        subAgents: Array.from({ length: 5 }, (_, index) => ({
          role: "research",
          task: `Aufgabe ${index}`,
          startedAt: Date.now(),
          tool: "readFile",
        })),
      },
      SIDEBAR_WIDTH,
      24,
    );
    check(sidebarLines.length === 24, "Sidebar wird auf die Terminalhöhe geclampt");
    const sidebarText = stripAnsi(sidebarLines.join("\n"));
    check(sidebarText.includes("DIENSTE") && sidebarText.includes("Dienst5"), "DIENSTE bleibt trotz Sub-Agents sichtbar");
    const servicesRow = sidebarLines.findIndex((line) => stripAnsi(line).includes("DIENSTE"));
    const subAgentRow = sidebarLines.findIndex((line) => stripAnsi(line).includes("SUB-AGENTS"));
    check(subAgentRow === -1 || subAgentRow < servicesRow, "Sub-Agents stehen nie unter DIENSTE");
    check(sidebarLines.every((line) => visibleWidth(line) === SIDEBAR_WIDTH), "Geclampte Sidebar bleibt exakt 38 breit");
    const tiny = renderSidebarPanel({ stats: tallStats, title: "Chat", services: [] }, SIDEBAR_WIDTH, 10);
    check(tiny.length <= 10, "Sehr kleine Höhen bleiben hart begrenzt");
  }


  // ── @-Resolver: aktuelles Mention-Token erkennen ───────────────────
  {
    check(
      JSON.stringify(currentMention("@diff", 5)) === JSON.stringify({ token: "diff", start: 0, end: 5 }),
      "@-Mention am Anfang wird erkannt",
    );
    check(
      JSON.stringify(currentMention("schau @src/tui", 14)) === JSON.stringify({ token: "src/tui", start: 6, end: 14 }),
      "@-Mention nach Leerzeichen wird erkannt",
    );
    check(currentMention("mail@test.de", 12) === null, "E-Mail wird nicht als @-Mention erkannt");
    check(
      JSON.stringify(currentMention("(@context)", 9)) === JSON.stringify({ token: "context", start: 1, end: 9 }),
      "@-Mention nach Klammer wird erkannt",
    );
    check(currentMention("kein at", 7) === null, "Ohne @ gibt es keine Mention");
  }

  // ── Fuzzy-Dateifilter: schnell und treffsicher ─────────────────────
  {
    const files = [
      "src/tui/screen.ts",
      "src/tui/chat.ts",
      "src/agent/smartContext.ts",
      "src/mcp/manager.ts",
      "package.json",
      "README.md",
    ];
    const tui = fuzzyMatchFiles(files, "tui", 8);
    check(tui.includes("src/tui/screen.ts") && tui.includes("src/tui/chat.ts"), "Fuzzy findet tui-Dateien");
    const pkg = fuzzyMatchFiles(files, "pack", 8);
    check(pkg[0] === "package.json", "Fuzzy priorisiert package.json bei 'pack'");
    const mcp = fuzzyMatchFiles(files, "mcp", 8);
    check(mcp[0] === "src/mcp/manager.ts", "Fuzzy findet mcp-Pfade");
    const none = fuzzyMatchFiles(files, "zzzzzz", 8);
    check(none.length === 0, "Fuzzy liefert leer bei keinem Treffer");
    check((fuzzyMatchScore("abc", "a-b-c") ?? 999) < 50, "Fuzzy-Score bewertet Teilsequenzen");
    check(fuzzyMatchScore("xyz", "abc") === null, "Fuzzy-Score ist null ohne Match");

    // Performance: 5000 Pfade unter 5 ms filtern.
    const many = Array.from({ length: 5000 }, (_, index) => `src/module${index}/component${index}.ts`);
    many.push("src/tui/screen.ts");
    const t0 = Date.now();
    const filtered = fuzzyMatchFiles(many, "screen", 8);
    const ms = Date.now() - t0;
    check(filtered.includes("src/tui/screen.ts"), "Fuzzy findet Treffer im großen Index");
    check(ms < 150, `Fuzzy-Filter bleibt schnell (${ms}ms)`);
  }

  // ── @-Resolver / Context-Picker: Specials + Dateien ────────────────
  {
    const cwd = standalone;
    const files = ["src/tui/screen.ts", "src/tui/chat.ts", "src/mcp/manager.ts", "package.json"];
    const items = pickContextItems({ token: "", files, cwd, limit: 8, statSize: () => 120, countLines: () => 3 });
    check(items[0]?.value === "diff", "Leeres @ zeigt zuerst @diff");
    check(items.some((item) => item.value === "context"), "@context ist im Dropdown vorhanden");
    check(items.some((item) => item.value === "mcp"), "@mcp ist im Dropdown vorhanden");
    check(items.length <= 8, "Dropdown ist auf 8 Einträge begrenzt");

    const filtered = pickContextItems({ token: "con", files, cwd, limit: 8, statSize: () => 120, countLines: () => 3 });
    check(filtered.some((item) => item.value === "context"), "Filter 'con' findet @context");
    check(!filtered.some((item) => item.value === "diff"), "Filter 'con' blendet @diff aus");

    const mcpItems = pickContextItems({ token: "mcp", files, cwd, limit: 8, statSize: () => 120, countLines: () => 3 });
    check(mcpItems[0]?.value === "mcp" || mcpItems.some((item) => item.value === "mcp"), "Filter 'mcp' findet @mcp");

    const resolvedMcp = buildSpecialContext("mcp", cwd, { mcpText: "- blender [stdio] connected\n  Tools: get_scene_info" });
    check(resolvedMcp.text.includes("get_scene_info"), "@mcp Resolver übernimmt MCP-Status");

    const resolvedContext = buildSpecialContext("context", cwd);
    check(resolvedContext.text.includes("@context"), "@context Resolver liefert CONTEXT-Block");

    // @-Pill-Inhalt: Datei mit Zeilennummern und Kürzungs-Hinweis.
    const bigFile = join(cwd, "big.ts");
    writeFileSync(bigFile, Array.from({ length: 2000 }, (_, i) => `const line${i} = ${i}; // padding ${'x'.repeat(60)}`).join("\n"), "utf8");
    const expanded = expandAttachments([{ kind: "file", value: "big.ts", label: "@big.ts", tokens: 0 }], cwd);
    check(expanded.prompt.includes("   1 |"), "Datei-Kontext enthält Zeilennummern");
    check(expanded.prompt.includes("[gekürzt, restliche Zeilen per readFile lesbar]"), "Große Datei wird budgetiert gekürzt");
  }
  // ── Diff-Workspace Git-Helfer ─────────────────────────────────────
  {
    const repo = mkdtempSync(join(tmpdir(), "ok-diff-git-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: repo });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });
      writeFileSync(join(repo, "a.txt"), "one\n", "utf8");
      execFileSync("git", ["add", "."], { cwd: repo });
      execFileSync("git", ["commit", "-qm", "init"], { cwd: repo });

      writeFileSync(join(repo, "a.txt"), "one\ntwo\n", "utf8");
      writeFileSync(join(repo, "b.txt"), "new\n", "utf8");
      const statuses = fileStageStatuses(repo);
      check(statuses.some((s) => s.path === "a.txt" && s.unstaged), "fileStageStatuses erkennt unstaged Änderung");
      check(statuses.some((s) => s.path === "b.txt" && s.untracked), "fileStageStatuses erkennt untracked Datei");

      const diff = diffForFile("a.txt", repo, false);
      check(diff.includes("+two"), "diffForFile liefert Datei-Diff");

      const stagedRes = stageFile("a.txt", repo);
      check(stagedRes.ok, "stageFile staged Datei");
      const stagedStatuses = fileStageStatuses(repo);
      check(stagedStatuses.some((s) => s.path === "a.txt" && s.staged), "Datei ist nach stageFile staged");

      const unstagedRes = unstageFile("a.txt", repo);
      check(unstagedRes.ok, "unstageFile entfernt Datei aus Index");
      const afterUnstage = fileStageStatuses(repo);
      check(afterUnstage.some((s) => s.path === "a.txt" && !s.staged && s.unstaged), "Datei ist nach unstageFile wieder unstaged");

      const discardRes = discardFile("b.txt", repo, true);
      check(discardRes.ok && !existsSync(join(repo, "b.txt")), "discardFile löscht untracked Datei");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }

  // ── Slash-Routing: Instant-Kommandos ──────────────────────────────
  {
    check(isInstantSlashCommand("/btw warum?"), "/btw ist ein Instant-Slash-Command");
    check(isInstantSlashCommand("/commit"), "/commit ist ein Instant-Slash-Command");
    check(!isInstantSlashCommand("/mic"), "/mic ist kein Command mehr");
  }

  // ── Git: non-blockende Varianten für die TUI ───────────────────────
  {
    const repo = mkdtempSync(join(tmpdir(), "ok-async-git-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: repo });
      writeFileSync(join(repo, "a.txt"), "hello\n", "utf8");
      const asyncChanges = await changedFilesAsync(repo);
      check(
        asyncChanges.some((change) => change.path === "a.txt" && change.status === "neu"),
        "changedFilesAsync findet untracked Dateien",
      );
      check((await defaultBranchAsync(repo)) === null, "defaultBranchAsync antwortet ohne Blockieren");
      check(isInsideGitRepoFast(repo), "repoRootFast erkennt ein frisch initialisiertes Repo");
      check(repoRootFast(process.cwd()) === resolve(process.cwd()), "repoRootFast findet das Projekt-Repo");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }

  // ── Zweistufige Memory-/Persona-Architektur (~/.openkot + Projekt) ─
  {
    const memHome = mkdtempSync(join(tmpdir(), "ok-memhome-"));
    const project = join(memHome, "projekte", "Mein App");
    mkdirSync(project, { recursive: true });
    try {
      // Globale Basis ~/.openkot/
      const base = ensureGlobalBase(memHome);
      check(base === join(memHome, ".openkot"), "Globale Basis ist ~/.openkot");
      check(
        existsSync(join(base, "SOUL.md")) && existsSync(join(base, "MEMORY.md")),
        "Basis enthält SOUL.md und MEMORY.md",
      );
      check(
        existsSync(join(base, "config.json")) && existsSync(join(base, "projects")),
        "Basis enthält config.json und projects/",
      );

      // Projekt-Store
      const store = ensureProjectStore(project, memHome);
      const slug = projectSlug(project);
      check(store === join(base, "projects", slug), "Projekt-Store liegt unter projects/<slug>");
      check(
        existsSync(join(store, "sessions")) && existsSync(join(store, "project.json")),
        "Store hat sessions/ und project.json",
      );
      check(slug.startsWith("mein-app-"), "Slug ist lesbar aus dem Projektnamen");
      check(projectSlug(project) === slug, "Slug ist stabil");
      if (process.platform === "win32") {
        check(projectSlug(project.toUpperCase()) === slug, "Slug ignoriert Groß-/Kleinschreibung (Windows)");
      }

      // Scope-Isolation beim Speichern
      addMemory("liebt TypeScript", "global", project, memHome);
      addMemory("baut eine TUI", "project", project, memHome);
      check(
        readFileSync(join(base, "MEMORY.md"), "utf8").includes("TypeScript"),
        "Globaler Fakt landet in ~/.openkot/MEMORY.md",
      );
      check(
        readFileSync(join(store, "MEMORY.md"), "utf8").includes("TUI"),
        "Projekt-Fakt landet im Projekt-Store",
      );
      addMemory("nur lokal", "global", project, memHome, "project-only");
      check(
        !readFileSync(join(base, "MEMORY.md"), "utf8").includes("nur lokal"),
        "project-only schreibt nicht global",
      );
      addMemory("nur global", "project", project, memHome, "global-only");
      check(
        readFileSync(join(base, "MEMORY.md"), "utf8").includes("nur global"),
        "global-only schreibt global",
      );

      // Persona-Ebenen: Override verdrängt die globale Seele
      mkdirSync(join(project, ".openkot"), { recursive: true });
      writeFileSync(join(project, ".openkot", "SOUL.md"), `${SOUL_OVERRIDE_MARKER}\n# Projekt-Seele\n`, "utf8");
      const overrideSouls = loadSouls(project, memHome);
      check(
        overrideSouls.length === 1 && overrideSouls[0].scope === "local",
        "Override verdrängt die globale SOUL.md",
      );
      writeFileSync(join(project, ".openkot", "SOUL.md"), "# Projekt-Seele (ergänzend)\n", "utf8");
      check(
        loadSouls(project, memHome).some((soul) => soul.scope === "global"),
        "Ohne Marker bleibt die globale Seele erhalten",
      );

      // /init legt das Profil an
      rmSync(join(project, ".openkot"), { recursive: true, force: true });
      const profile = createProjectProfile(project);
      check(
        profile.ok &&
          existsSync(join(project, ".openkot", "SOUL.md")) &&
          existsSync(join(project, ".openkot", "MEMORY.md")),
        "/init legt SOUL.md und MEMORY.md im Projekt an",
      );
    } finally {
      rmSync(memHome, { recursive: true, force: true });
    }
  }

  // ── Checkpoints: Shadow-Backup pro Turn & Rollback ────────────────
  {
    const home = mkdtempSync(join(tmpdir(), "ok-cp-home-"));
    const project = join(home, "projekt");
    mkdirSync(project, { recursive: true });
    try {
      const file = join(project, "app.ts");
      writeFileSync(file, "alt\n", "utf8");
      const manager = new CheckpointManager({ cwd: project, sessionId: "session-1", home, now: () => 1000 });
      manager.begin(1, "erste Aufgabe");
      manager.record(file, "alt\n");
      writeFileSync(file, "neu\n", "utf8");
      const createdFile = join(project, "neu.ts");
      writeFileSync(createdFile, "inhalt\n", "utf8");
      manager.record(createdFile, null);
      const checkpoint = manager.commit();
      check(checkpoint !== null, "Turn mit Dateiänderungen erzeugt einen Checkpoint");
      check(
        existsSync(join(manager.dir, `${checkpoint!.id}.json`)),
        "Checkpoint wird unter projects/<slug>/checkpoints persistiert",
      );

      const reloaded = new CheckpointManager({ cwd: project, sessionId: "session-1", home });
      check(reloaded.hasCheckpoint(1), "Checkpoint überlebt einen Neustart");

      const summary = reloaded.revertFrom(1);
      check(summary.reverted === 2 && summary.files === 2, "Revert stellt beide Dateien wieder her");
      check(readFileSync(file, "utf8") === "alt\n", "Bearbeitete Datei hat den Vorher-Inhalt");
      check(!existsSync(createdFile), "Neu erstellte Datei wird wieder entfernt");

      const toDelete = join(project, "weg.ts");
      writeFileSync(toDelete, "wichtig\n", "utf8");
      const second = new CheckpointManager({ cwd: project, sessionId: "session-2", home });
      second.begin(5, "löschen");
      second.record(toDelete, "wichtig\n");
      rmSync(toDelete);
      second.commit();
      second.revertTurn(5);
      check(
        existsSync(toDelete) && readFileSync(toDelete, "utf8") === "wichtig\n",
        "Gelöschte Datei wird wiederhergestellt",
      );

      const other = new CheckpointManager({ cwd: project, sessionId: "session-3", home });
      check(!other.hasCheckpoint(1), "Checkpoints anderer Sessions bleiben isoliert");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }

  // ── Nachrichten-Auswahl (Rewind-Picker) ────────────────────────────
  {
    const rows = [
      { title: "Frage 1", sub: "Antwort 1", meta: "#1", hasCheckpoint: true },
      { title: "Frage 2", sub: "Antwort 2", meta: "#2", hasCheckpoint: false },
    ];
    const state = createMessagePicker(0);
    moveMessagePicker(state, 1, rows.length);
    check(state.index === 1, "Picker navigiert nach unten");
    moveMessagePicker(state, 1, rows.length);
    check(state.index === 0, "Picker wrappt am Ende");
    const lines = renderMessagePicker(rows, state, 120, 40);
    const text = stripAnsi(lines.join("\n"));
    check(text.includes("NACHRICHTEN") && text.includes("Frage 2"), "Picker zeigt die Nachrichten");
    check(text.includes("Snapshot"), "Picker markiert vorhandene Checkpoints");
    check(
      text.includes("rückgängig") && text.includes("bearbeiten") && text.includes("löschen") && text.includes("kopieren"),
      "Picker erklärt alle Aktionen",
    );
    check(new Set(lines.map((line) => visibleWidth(line))).size === 1, "Picker-Zeilen sind gleich breit");
  }

  // ── Rollierende Kontext-Diät (contextCompactor) ───────────────────
  {
    const big = Array.from(
      { length: 200 },
      (_, i) => `${String(i + 1).padStart(5)}  const wert${i + 1} = "${"x".repeat(16)}";`,
    ).join("\n");
    const messages: ModelMessage[] = [
      { role: "user", content: "turn 1" },
      {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "r1", toolName: "readFile", input: { path: "src/tui.ts", startLine: 1, endLine: 120 } }],
      },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "r1", toolName: "readFile", output: { type: "text", value: big } }] },
      { role: "user", content: "turn 2" },
      {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "r2", toolName: "readFile", input: { path: "src/app.ts", startLine: 1, endLine: 4 } }],
      },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "r2", toolName: "readFile", output: { type: "text", value: "    1  import chalk from \"chalk\";" } }] },
      { role: "user", content: "turn 3" },
      {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "r3", toolName: "runCommand", input: { command: "npm test" } }],
      },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "r3", toolName: "runCommand", output: { type: "text", value: `Exit-Code: 0\n${"ok\n".repeat(400)}` } }] },
    ];

    const idle = compactContext(messages, { contextWindow: 1_000_000 });
    check(
      idle.compacted === 1 && idle.after < idle.before,
      "Tool-Diät läuft schon unter der Schwelle (alte Turns werden zusammengefasst)",
    );
    check(
      JSON.stringify(idle.messages).includes("[Bereits gelesen: src/tui.ts"),
      "Auch ohne Kontextdruck wird die alte Datei-Ausgabe zusammengefasst",
    );
    check(DEFAULT_COMPACT_THRESHOLD === 0.5, "Standard-Schwelle fürs Auto-Kürzen ist 50 %");

    // Hohe Schwelle: hier soll nur die Tool-Diät (Stufe 1) geprüft werden.
    const diet = compactContext(messages, { contextWindow: 1200, keepTurns: 1, threshold: 0.95 });
    check(diet.triggered && diet.compacted >= 1, "Über der Schwelle werden Tool-Ausgaben zusammengefasst");
    check(diet.after < diet.before, "Kontext-Diät senkt die Token-Schätzung");
    const json = JSON.stringify(diet.messages);
    check(
      json.includes("[Bereits gelesen: src/tui.ts Zeilen 1–120 ->"),
      "Ältere Datei-Ausgabe wird zu einer 1–2-Zeilen-Zusammenfassung",
    );
    check(!json.includes("x".repeat(100)), "Der große Datei-Inhalt ist wirklich raus");
    check(json.includes("turn 3"), "Der letzte Turn bleibt unberührt");
    check(json.includes("npm test"), "Der neuere Tool-Call bleibt erhalten");

    const planMessages: ModelMessage[] = [
      { role: "user", content: "bau um" },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "p1",
            toolName: "updatePlan",
            input: { tasks: [{ title: "Analyse", status: "done" }, { title: "Umbau", status: "active" }] },
          },
        ],
      },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "p1", toolName: "updatePlan", output: { type: "text", value: "Plan aktualisiert" } }] },
      { role: "user", content: "weiter" },
      { role: "assistant", content: "ok" },
    ];
    const planLines = latestPlanLines(planMessages);
    check(planLines?.lines.length === 2 && planLines.lines[0].includes("Analyse"), "Task-Liste wird aus updatePlan gelesen");
    check(topicOfFileContent("    1  import { x } from \"./themes.js\";").startsWith("Imports"), "Thema einer Datei wird erkannt");
  }

  // ── Task-Erkennung & TASKS-Block ───────────────────────────────────
  {
    const detected = detectPlanInText("Plan:\n1. Datei lesen\n2. Umbauen\n3. Testen\n");
    check(detected?.length === 3, "Nummerierte Schritte werden als Plan erkannt");
    check(detectPlanInText("nur ein satz") === null, "Ohne Liste gibt es keinen Plan");
    check(detectPlanInText("- [x] fertig\n- [ ] offen")?.length === 2, "Checkboxen werden erkannt");

    const plan = createPlan([{ title: "A" }, { title: "B" }, { title: "C" }], "stream", 1);
    check(plan.tasks[0].status === "active", "Erster Task ist aktiv");
    const advanced = advancePlan(plan, 2);
    check(
      advanced.tasks[0].status === "done" && advanced.tasks[1].status === "active",
      "advancePlan schaltet einen Task weiter",
    );
    const donePlan = advancePlan(advancePlan(advanced, 3), 4);
    check(donePlan.finishedAt !== null, "Fertiger Plan hat finishedAt");
    const merged = mergeDetectedPlan(plan, "1. A\n2. B\n3. C", 5);
    check(merged?.tasks.length === 3, "Gleiche Liste aktualisiert den Plan");
    const toolPlan = planFromTool([{ title: "X", status: "active" }], 6);
    check(mergeDetectedPlan(toolPlan, "1. ganz\n2. anders", 7) === toolPlan, "updatePlan hat Vorrang vor Stream-Erkennung");

    // Automatischer Task-Abschluss: Zieldateien und erfolgreicher Run.
    check(
      taskFiles("Baue src/agent/plan.ts und README.md um").join(",") === "src/agent/plan.ts,readme.md",
      "Zieldateien werden aus Task-Titeln gelesen",
    );
    const filePlan = createPlan(
      [{ title: "src/agent/plan.ts umbauen" }, { title: "Tests grün" }, { title: "README.md aktualisieren" }],
      "tool",
      1,
    );
    const afterFile = completeTasksForFiles(filePlan, ["C:/dev/openKot/src/agent/plan.ts"], 2);
    check(afterFile.tasks[0].status === "done", "Task mit geänderter Zieldatei wird automatisch erledigt");
    check(afterFile.tasks[1].status !== "done", "Unbeteiligte Tasks bleiben offen");
    const finished = finishPlan(afterFile, 3);
    check(
      finished.tasks.every((task) => task.status === "done") && finished.finishedAt !== null,
      "Erfolgreicher Run schließt alle Rest-Tasks ab",
    );
    check(planProgress(finished).percent === 100, "Fortschritt steht dann auf 100%");
    check(finishPlan(finished, 4) === finished, "Bereits fertige Pläne bleiben unverändert");

    check(taskBar(0, 3, 10) === "░".repeat(10), "Task-Balken startet leer");
    check(taskBar(1, 3, 10) === "███░░░░░░░", "Task-Balken zeigt den Anteil");
    check(taskBar(3, 3, 10) === "█".repeat(10), "Task-Balken ist bei 100% voll");

    const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
    const sidebarText = renderSidebarPanel(
      {
        stats,
        title: "Tasks",
        services: [],
        tasks: [
          { title: "Analyse", status: "done" },
          { title: "Umsetzung", status: "active" },
          { title: "Test", status: "open" },
        ],
      },
      SIDEBAR_WIDTH,
    ).join("\n");
    check(sidebarText.includes("TASKS (1/3)"), "Sidebar zeigt TASKS mit Zähler");
    check(sidebarText.includes("33%"), "Sidebar zeigt den Fortschritt in Prozent");
    check(
      sidebarText.includes("✓ Analyse") && sidebarText.includes("▸ Umsetzung") && sidebarText.includes("• Test"),
      "Task-Zeilen haben Status-Symbole",
    );
    const finishedText = renderSidebarPanel(
      {
        stats,
        title: "Tasks",
        services: [],
        tasks: [
          { title: "A", status: "done" },
          { title: "B", status: "done" },
        ],
      },
      SIDEBAR_WIDTH,
    ).join("\n");
    check(finishedText.includes("2/2 erledigt"), "Fertige Liste bleibt als ✓ n/n sichtbar");
  }

  // ── Struktur-Vorschau für große Dateien ────────────────────────────
  {
    const outline = structureOutline([
      "import x from \"y\";",
      "export async function runAgentTurn(options: TurnOptions) {",
      "  if (x) {",
      "  }",
      "export class Foo {",
      "  private bar(): void {",
      "## Markdown-Titel",
    ]);
    check(outline.some((line) => line.includes("runAgentTurn")), "Struktur zeigt Funktions-Signaturen");
    check(outline.some((line) => line.includes("class Foo")), "Struktur zeigt Klassen");
    check(outline.some((line) => line.includes("Markdown-Titel")), "Struktur zeigt Markdown-Überschriften");
    check(!outline.some((line) => line.includes("if (x)")), "Kontrollfluss zählt nicht als Struktur");
    check(outline.every((line) => /^\s*\d+ │ /.test(line)), "Jede Struktur-Zeile hat eine Zeilennummer");
  }

  // ── Key-Parser: Umlaute & Paste bleiben UTF-8-verlustfrei ─────────
  {
    const parseAll = (input: string): Key[] => {
      const keys: Key[] = [];
      let rest = input;
      for (;;) {
        const parsed = parseKeySequence(rest);
        if (!parsed) break;
        keys.push(parsed.key);
        rest = parsed.rest;
      }
      return keys;
    };
    const textOf = (input: string): string => parseAll(input).map((key) => key.text ?? "").join("");

    for (const word of ["für", "weißt", "können", "Äpfel", "Öl", "Übung", "€"]) {
      check(textOf(word) === word, `Umlaute bleiben erhalten: ${word}`);
    }
    const pasted = "für weißt können Äpfel Öl Übung";
    const pasteKeys = parseAll(`\x1b[200~${pasted}\x1b[201~`);
    check(
      pasteKeys.length === 1 && pasteKeys[0].name === "paste" && pasteKeys[0].text === pasted,
      "Paste-Chunk bleibt UTF-8-verlustfrei",
    );
    check(parseKeySequence("\x0b")?.key.name === "ctrl-k", "Ctrl+K wird als ctrl-k geparst");
    check(parseKeySequence("\x1bOP")?.key.name === "f1", "F1 (SS3) wird geparst");
    check(parseKeySequence("\x1b[11~")?.key.name === "f1", "F1 (CSI) wird geparst");

    // Mausrad: SGR-Sequenzen und Richtung (auch mit Modifier-Bits / m-Release).
    const wheelUp = parseKeySequence("\x1b[<64;10;10M");
    check(
      wheelUp?.key.name === "mouse" && wheelUp.key.mouse?.button === 64 && wheelUp.key.mouse.release === false,
      "Mausrad hoch wird geparst (\\x1b[<64;10;10M)",
    );
    const wheelDown = parseKeySequence("\x1b[<65;10;10M");
    check(wheelDown?.key.mouse?.button === 65, "Mausrad runter wird geparst (\\x1b[<65;10;10M)");
    const wheelRelease = parseKeySequence("\x1b[<65;10;10m");
    check(
      wheelRelease?.key.mouse?.release === true && wheelDirection(wheelRelease.key.mouse!.button) === -1,
      "Mausrad wird auch bei m (release) erkannt",
    );
    check(wheelDirection(64) === 1 && wheelDirection(65) === -1, "Rad-Richtung aus dem Button-Code");
    check(wheelDirection(68) === 1 && wheelDirection(69) === -1, "Shift/Ctrl-Bits ändern die Rad-Richtung nicht");
    check(wheelDirection(0) === 0 && wheelDirection(35) === 0, "Normale Klicks sind kein Rad");

    // Alle Wheel-Varianten (Modifier-Bits) bleiben Rad-Events.
    for (const button of [64, 65, 68, 69, 72, 73, 80, 81]) {
      const parsed = parseKeySequence(`\x1b[<${button};10;10M`);
      const expected = button % 2 === 0 ? 1 : -1;
      check(
        parsed?.key.name === "mouse" && wheelDirection(parsed.key.mouse!.button) === expected,
        `SGR-Wheel ${button} erkennt die Rad-Richtung`,
      );
    }

    // X10-Mausrad (Fallback älterer Terminals) wird als Maus erkannt, nie als Text.
    const x10Up = parseKeySequence(`\x1b[M${String.fromCharCode(96, 42, 42)}`);
    check(
      x10Up?.key.name === "mouse" && wheelDirection(x10Up.key.mouse!.button) === 1,
      "X10-Mausrad hoch wird als Maus erkannt",
    );
    const x10Down = parseKeySequence(`\x1b[M${String.fromCharCode(97, 42, 42)}`);
    check(
      x10Down?.key.name === "mouse" && wheelDirection(x10Down.key.mouse!.button) === -1,
      "X10-Mausrad runter wird als Maus erkannt",
    );
    check(
      parseAll(`\x1b[M${String.fromCharCode(96, 42, 42)}`).every((key) => key.name !== "char"),
      "X10-Sequenz erzeugt keinen Geister-Text",
    );
    const x10Split = new KeyStream();
    check(x10Split.feed(`\x1b[M${String.fromCharCode(96)}`).length === 0, "Unvollständige X10-Maus wird gepuffert");
    const x10Done = x10Split.feed(String.fromCharCode(42, 42));
    check(x10Done.length === 1 && x10Done[0].name === "mouse", "Geteilte X10-Maus wird erkannt");

    // Alle Pfeil-/Modifier-Kombinationen: bekannter Key oder still geschluckt,
    // aber niemals Geister-Text in der Eingabe.
    const combos: Array<[string, string | null]> = [
      ["\x1b[A", "up"],
      ["\x1b[B", "down"],
      ["\x1b[C", "right"],
      ["\x1b[D", "left"],
      ["\x1bOA", "up"],
      ["\x1bOD", "left"],
      ["\x1b[1;2A", "shift-up"],
      ["\x1b[1;2B", "shift-down"],
      ["\x1b[1;2C", "shift-right"],
      ["\x1b[1;2D", "shift-left"],
      ["\x1b[1;5C", "ctrl-right"],
      ["\x1b[1;5D", "ctrl-left"],
      ["\x1b[1;5A", null],
      ["\x1b[1;5B", null],
      ["\x1b[1;6C", "ctrl-shift-right"],
      ["\x1b[1;6D", "ctrl-shift-left"],
      ["\x1b[1;6A", null],
      ["\x1b[1;6B", null],
      ["\x1b[H", "home"],
      ["\x1b[F", "end"],
      ["\x1b[1~", "home"],
      ["\x1b[4~", "end"],
      ["\x1b[1;2H", "shift-home"],
      ["\x1b[1;2F", "shift-end"],
    ];
    for (const [sequence, expected] of combos) {
      const keys = parseAll(sequence);
      const label = sequence.replace(/\x1b/g, "ESC");
      check(keys.every((key) => key.name !== "char"), `${label} erzeugt keinen Geister-Text`);
      if (expected) check(keys[0]?.name === expected, `${label} wird als ${expected} geparst`);
    }

    // Windows-Terminal-Erweiterungen (win32-input-mode, CSI-u) werden geschluckt.
    check(parseAll("\x1b[38;0;65;1;0;0;0;0_").length === 0, "win32-input-mode-Sequenz erzeugt keinen Text");
    check(parseAll("\x1b[65;1u").length === 0, "CSI-u-Sequenz erzeugt keinen Text");

    // Fragmentierte Chunks werden gepuffert und vollständig geparst.
    const fragmented = new KeyStream();
    check(fragmented.feed("\x1b[1;2").length === 0, "Unvollständige CSI wird gepuffert");
    const completed = fragmented.feed("A");
    check(completed.length === 1 && completed[0].name === "shift-up", "Geteilte CSI wird als Shift+Up erkannt");

    // Chunk-Batching: ein stdin-Chunk = ein Batch, Renders erst am Ende.
    const batchLog: string[] = [];
    const batchStream = new KeyStream({
      onBatchStart: () => batchLog.push(`start:${batchStream.isBatching}`),
      onBatchEnd: (keys) => batchLog.push(`end:${batchStream.isBatching}:${keys.length}`),
    });
    const batchKeys = batchStream.feed("\x1b[A\x1b[B");
    check(batchKeys.length === 2, "Ein Chunk mit zwei Sequenzen liefert zwei Keys");
    check(batchLog.join(",") === "start:true,end:false:2", "Ein stdin-Chunk ergibt genau einen Batch");
    const win32 = new KeyStream();
    check(win32.feed("\x1b[38;0;65").length === 0, "Unvollständige win32-Sequenz wird gepuffert");
    check(win32.feed(";1;0_").length === 0, "Vollständige win32-Sequenz bleibt stumm");

    // Nach dem Esc-Timeout wird eine Fortsetzung rekonstruiert statt getippt.
    const loneSplit = new KeyStream();
    loneSplit.feed("\x1b");
    check(loneSplit.expire()[0]?.name === "escape", "Alleiniges Esc kommt nach Timeout");
    const recovered = loneSplit.feed("[1;5D");
    check(recovered.length === 1 && recovered[0].name === "ctrl-left", "Fortsetzung nach Esc-Timeout wird als Sequenz gelesen");

    // In Chunks zerrissene Mausrad-Salve: kein einziges Zeichen darf als Text landen.
    const chunked = new KeyStream();
    const splitKeys = [...chunked.feed("\x1b[<64;22"), ...chunked.feed(";43M")];
    check(splitKeys.every((key) => key.name !== "char"), "Zerrissene Mausrad-Salve erzeugt keine char-Events");
    check(
      splitKeys.length === 1 && splitKeys[0].name === "mouse" && splitKeys[0].mouse?.button === 64,
      "Mausrad wird erst nach dem vollständigen zweiten Chunk erkannt",
    );
    check(chunked.pending === "", "Puffer ist nach der Mausrad-Salve leer");

    // Verwaiste SGR-Reste (ESC ging im Vorchunk verloren) werden geschluckt.
    check(parseAll("[55555;22;43M").length === 0, "Verwaister SGR-Maus-Rest wird geschluckt");
    check(parseAll("[<64;22;43M").length === 0, "Verwaister SGR-Maus-Rest mit < wird geschluckt");
    const tail = new KeyStream();
    check(tail.feed("[<64;22").length === 0, "Unvollständiger Maus-Rest wird gepuffert");
    check(tail.feed(";43M").length === 0, "Vollständiger Maus-Rest bleibt stumm");
    check(tail.pending === "", "Puffer ist nach dem Maus-Rest leer");

    // Timeout-Fälle: alleiniges Esc ausliefern, normalen Text freigeben.
    const lone = new KeyStream();
    lone.feed("\x1b");
    check(lone.expire()[0]?.name === "escape", "Alleiniges Esc wird nach Timeout ausgeliefert");
    const typed = new KeyStream();
    typed.feed("[12");
    check(typed.expire().map((key) => key.text ?? "").join("") === "[12", "Nicht-Maus-Text wird nach Timeout freigegeben");
  }

  // ── Mausrad-Scrollen: Position bleibt bei neuem Stream-Text stehen ─
  {
    const fakeTerm = (columns: number, rows: number) =>
      ({ size: () => ({ columns, rows }), takeResized: () => false }) as unknown as Terminal;
    const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
    const scrollScreen = new Screen(fakeTerm(80, 24), stats, { title: "Scroll" });
    for (let i = 0; i < 80; i++) scrollScreen.writeLine(`Zeile ${String(i).padStart(2, "0")}`);
    scrollScreen.compose(); // Layout einmal vermessen
    scrollScreen.scrollLines(5);
    check(scrollScreen.scrolledBack === 5, "Mausrad scrollt um einzelne Zeilen (5)");
    const firstVisible = stripAnsi(scrollScreen.compose()[2]);
    // Währenddessen streamt neuer Text herein – die Position muss bleiben.
    scrollScreen.write("Neuer Stream-Text\n");
    scrollScreen.write("Noch mehr Stream-Text\n");
    check(
      stripAnsi(scrollScreen.compose()[2]) === firstVisible,
      "Scroll-Position bleibt bei neuem Stream-Text erhalten",
    );
    check(scrollScreen.scrolledBack > 5, "Offset wächst mit, damit die Ansicht stehen bleibt");
    scrollScreen.scrollLines(-1000);
    check(scrollScreen.scrolledBack === 0, "Zurück bis ans Ende setzt den Pin zurück");
  }

  // ── Zugriffs-Pill & Popup (ask/auto/full) ─────────────────────────
  {
    const cfg = (mode?: "ask" | "auto" | "full"): CkConfig => ({
      provider: "ollama",
      model: "x",
      providers: {},
      permissionMode: mode,
    });
    check(permissionMode(cfg()) === "auto", "Default-Zugriffsstufe ist auto");
    check(
      permissionMode(cfg("ask")) === "ask" && permissionMode(cfg("full")) === "full",
      "Zugriffsstufe kommt aus der Config",
    );
    check(permissionLabel("ask") === "Genehmigung anfordern", "Ask ist verständlich beschriftet");
    check(permissionLabel("auto") === "Für mich genehmigen", "Auto ist verständlich beschriftet");
    check(permissionLabel("full") === "Uneingeschränkter Zugriff", "Full ist verständlich beschriftet");
    check(
      stripAnsi(renderPermissionPill("full")).includes("Uneingeschränkter Zugriff"),
      "Pill zeigt den Modus",
    );

    const state = createPermissionMenu("auto", 2, 10);
    check(state.index === 1, "Menü startet auf dem aktiven Modus");
    const lines = renderPermissionMenu(state, "auto", 120);
    const text = stripAnsi(lines.join("\n"));
    check(text.includes("ZUGRIFF") && text.includes("✓"), "Menü zeigt Titel und aktive Option");
    check(text.includes("fragt bei Löschungen"), "Optionen haben Erklärungen");
    check(new Set(lines.map((line) => visibleWidth(line))).size === 1, "Menü-Zeilen sind gleich breit");
    check(permissionMenuHitTest(5, state.y + 1, 120, state) === 0, "Klick trifft die erste Option");
    check(permissionMenuHitTest(5, state.y + 3, 120, state) === 1, "Klick trifft die zweite Option");
    check(permissionMenuHitTest(5, state.y + 20, 120, state) === null, "Klick außerhalb trifft nichts");
  }

  // ── Eingabe-Undo/Redo ─────────────────────────────────────────────
  {
    const stack = new InputUndoStack(3);
    check(!stack.canUndo && !stack.canRedo, "Undo-Stack startet leer");
    stack.push({ value: "a", cursor: 1, anchor: null });
    stack.push({ value: "ab", cursor: 2, anchor: null });
    const undone = stack.undo({ value: "abc", cursor: 3, anchor: null });
    check(undone?.value === "ab" && undone.cursor === 2, "Undo stellt den letzten Snapshot wieder her");
    check(stack.canRedo, "Nach Undo gibt es Redo");
    const redone = stack.redo({ value: "ab", cursor: 2, anchor: null });
    check(redone?.value === "abc", "Redo bringt den Stand zurück");
    stack.push({ value: "x", cursor: 1, anchor: null });
    check(!stack.canRedo, "Neue Eingabe leert den Redo-Stapel");
    for (let i = 0; i < 10; i++) stack.push({ value: `v${i}`, cursor: 0, anchor: null });
    let undos = 0;
    while (stack.undo({ value: "cur", cursor: 0, anchor: null })) undos++;
    check(undos === 3, "Undo-Stack ist auf die maximale Tiefe begrenzt");
  }

  // ── Layout-Fixes: Wortumbruch, Meta-Pills, Tool-Pfade, Footer ─────
  {
    const text = "Das ist ein ziemlich langer Text, der sauber an Wortgrenzen umbrechen soll und nicht mitten im Wort zerreißt.";
    const wrapped = wrapAnsi(text, 24);
    check(wrapped.every((line) => visibleWidth(line) <= 24), "Wortumbruch hält die Breite ein");
    const originalWords = text.split(/\s+/);
    const wrappedWords = wrapped
      .map((line) => stripAnsi(line).trim())
      .filter(Boolean)
      .flatMap((line) => line.split(/\s+/));
    check(wrappedWords.join(" ") === originalWords.join(" "), "Kein Wort wird mitten im Wort zerrissen");

    const longWord = wrapAnsi("x".repeat(50), 12);
    check(longWord.every((line) => visibleWidth(line) <= 12), "Überlange Wörter werden hart gekappt");
    check(longWord.map(stripAnsi).join("") === "x".repeat(50), "Harte Trennung verliert keine Zeichen");

    const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
    const fakeTerm = (columns: number, rows: number) =>
      ({ size: () => ({ columns, rows }), takeResized: () => false }) as unknown as Terminal;
    const pillScreen = new Screen(fakeTerm(80, 20), stats, { title: "Pills" });
    pillScreen.writeActions("  ▸ qwen · 2.9s · 24 tok/s", [
      { action: "copy-answer", ref: 1, label: "Kopieren" },
      { action: "regen-answer", ref: 1, label: "Neu" },
    ]);
    const pillRows = pillScreen.compose().map((line) => stripAnsi(line));
    const metaRow = pillRows.find((row) => row.includes("[Kopieren]"));
    check(metaRow !== undefined, "Meta-Zeile rendert die Pills");
    check(
      metaRow !== undefined && metaRow.indexOf("[Kopieren]") < 60,
      "Pills sitzen kompakt hinter dem Text statt am rechten Rand",
    );
    check(
      metaRow !== undefined && metaRow.indexOf("[Neu]") - metaRow.indexOf("[Kopieren]") <= 15,
      "Pills folgen direkt aufeinander",
    );

    check(describeToolPath(".", true) === "Projekt-Root (verzeichnis)", "readFile '.' wird lesbar angezeigt");
    check(describeToolPath("src/tui.ts") === "src/tui.ts", "Normale Pfade bleiben unverändert");

    const footer = stripAnsi(renderFooterBar({ folder: process.cwd(), branch: "main", stats }, 160).line);
    check(
      footer.includes("[Markieren: AUS]") && footer.includes("Ctrl+P"),
      "Footer zeigt den Markieren-Umschalter und die Keybinds",
    );
    check(!footer.includes("Auswahl:"), "Footer hat keinen sperrenden Auswahl-Modus mehr");
  }

  // ── Ollama VRAM-Fehler: klare Meldung statt JSON, kein blinder Retry ──
  {
    const oom = new Error('Ollama HTTP 500: {"error":"llama-server reported out-of-memory: cudaMalloc failed"}');
    check(isOllamaOutOfMemoryError(oom), "VRAM-Fehler wird erkannt");
    check(describeAgentError(oom) === OLLAMA_VRAM_HINT, "VRAM-Fehler wird verständlich erklärt");
    check(
      !isOllamaOutOfMemoryError(new Error("Ollama HTTP 500: internal error")),
      "Normale 500er sind kein VRAM-Fehler",
    );
    const wrapped = new Error("Anfrage fehlgeschlagen");
    (wrapped as { cause?: unknown }).cause = oom;
    check(isOllamaOutOfMemoryError(wrapped), "VRAM-Fehler wird auch in cause erkannt");

    // Abgestürzter Model-Runner (voller Kontext, GPU-Treiber-Reset): kein rohes JSON.
    const runner = new Error('Ollama HTTP 500: {"error":"model runner has unexpectedly stopped"}');
    check(isOllamaOutOfMemoryError(runner), "Model-Runner-Absturz wird als Speicherproblem erkannt");
    const runnerText = describeAgentError(runner);
    check(runnerText === OLLAMA_VRAM_HINT, "Model-Runner-Absturz wird verständlich erklärt");
    check(!runnerText.includes('"error"') && !runnerText.includes("{"), "keine rohe JSON-Meldung im Chat");
    check(runnerText.includes("/ollama stop") && runnerText.includes("/models"), "Meldung nennt konkrete Tipps");
    check(
      isOllamaOutOfMemoryError(new Error('Ollama HTTP 500: {"error":"resource limitations"}')),
      "resource limitations wird erkannt",
    );
  }

  // ── Ollama OOM: Modelle entladen, ein Retry mit num_ctx 8192, dann Abbruch ──
  {
    const originalFetch = globalThis.fetch;
    const chatBodies: Array<Record<string, unknown>> = [];
    const unloaded: Array<Record<string, unknown>> = [];
    let chatCalls = 0;
    globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
      const target = String(url);
      if (target.endsWith("/api/ps")) {
        return new Response(JSON.stringify({ models: [{ name: "alt:7b", size: 1 }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (target.endsWith("/api/generate")) {
        unloaded.push(JSON.parse(String(init?.body)));
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
      }
      if (target.endsWith("/api/tags")) {
        return new Response(
          JSON.stringify({ models: [{ name: "gross:70b", size: 9 }, { name: "klein:1b", size: 1 }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      chatCalls++;
      chatBodies.push(JSON.parse(String(init?.body)));
      if (chatCalls === 1) {
        // Abgestürzter Model-Runner statt klassischem cudaMalloc – gleiche Rettung.
        return new Response('{"error":"model runner has unexpectedly stopped"}', {
          status: 500,
        });
      }
      return new Response(JSON.stringify({ message: { content: "ok" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    try {
      const model = createOllamaChatModel("qwen3.5:9b", { baseURL: "http://127.0.0.1:11434", numCtx: 32768 });
      const result = await model.doGenerate({
        prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      } as never);
      check(JSON.stringify(result.content).includes("ok"), "OOM-Retry liefert die Antwort");
      check(chatCalls === 2, "Genau ein Retry bei VRAM-Fehler");
      check(
        (chatBodies[1].options as Record<string, unknown>).num_ctx === 8192,
        "Retry nutzt num_ctx 8192",
      );
      check(
        unloaded.some((body) => body.model === "alt:7b" && body.keep_alive === 0),
        "Vor dem Retry werden geladene Modelle entladen",
      );
    } finally {
      globalThis.fetch = originalFetch;
    }

    // Auch der reduzierte Kontext reicht nicht: sofort abbrechen, mit Vorschlägen.
    let failingChats = 0;
    globalThis.fetch = (async (url: unknown) => {
      const target = String(url);
      if (target.endsWith("/api/ps")) {
        return new Response(JSON.stringify({ models: [] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (target.endsWith("/api/generate")) {
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
      }
      if (target.endsWith("/api/tags")) {
        return new Response(
          JSON.stringify({ models: [{ name: "gross:70b", size: 9 }, { name: "klein:1b", size: 1 }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      failingChats++;
      return new Response('{"error":"llama-server reported out-of-memory: cudaMalloc failed"}', {
        status: 500,
      });
    }) as typeof fetch;
    try {
      const model = createOllamaChatModel("qwen3.5:9b", { baseURL: "http://127.0.0.1:11434", numCtx: 32768 });
      let failure: unknown;
      try {
        await model.doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }] } as never);
      } catch (error) {
        failure = error;
      }
      check(failingChats === 2, "Nach dem reduzierten Kontext gibt es keinen weiteren Versuch");
      const message = describeAgentError(failure);
      check(message.includes("Speichermangel"), "Endgültiger VRAM-Fehler wird verständlich gemeldet");
      check(message.includes("klein:1b"), "Meldung nennt ein kleineres lokales Modell");
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  // ── Ollama: eingebettete Text-Tool-Calls werden echte tool_calls ──
  {
    const originalFetch = globalThis.fetch;
    const chatBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
      const target = String(url);
      if (!target.endsWith("/api/chat")) throw new Error(`Unerwarteter Request: ${target}`);
      chatBodies.push(JSON.parse(String(init?.body)));
      return new Response(
        JSON.stringify({
          message: { content: '```json\n{"name":"writeFile","arguments":{"path":"a.txt","content":"hi"}}\n```' },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    try {
      clearModelOptimizerCache();
      const model = createOllamaChatModel("qwen2.5-coder:7b", { baseURL: "http://127.0.0.1:11434" });
      const result = await model.doGenerate({
        prompt: [{ role: "user", content: [{ type: "text", text: "schreib a.txt" }] }],
        tools: [
          {
            type: "function",
            name: "writeFile",
            description: "Schreibt eine Datei. ".repeat(20),
            inputSchema: { type: "object", properties: { path: { type: "string", description: "x".repeat(120) } } },
          },
        ],
      } as never);
      let toolName = "";
      let toolInput = "";
      for (const part of result.content) {
        if (part.type === "tool-call") {
          toolName = part.toolName;
          toolInput = part.input;
        }
      }
      check(
        toolName === "writeFile" && JSON.parse(toolInput).path === "a.txt",
        "Eingebetteter JSON-Tool-Call wird ein echter tool_call",
      );
      check(!JSON.stringify(result.content).includes("```json"), "Tool-Block verschwindet aus dem sichtbaren Text");
      check(
        (chatBodies[0]?.options as Record<string, unknown>).num_ctx === 16_384,
        "Ohne Nutzer-Einstellung wählt der Optimizer num_ctx (7B -> 16k)",
      );
      const sentTool = (
        chatBodies[0]?.tools as Array<{
          function: { description: string; parameters: { properties: { path: { description: string } } } };
        }>
      )[0];
      check(
        sentTool.function.description.length <= 90 &&
          sentTool.function.parameters.properties.path.description.length === 60,
        "Tool-Beschreibung und Schema werden für lokale Modelle komprimiert",
      );
    } finally {
      globalThis.fetch = originalFetch;
      clearModelOptimizerCache();
    }
  }

  // ── Ollama-Streaming: eingebetteter Text-Tool-Call im NDJSON-Stream ──
  {
    const originalFetch = globalThis.fetch;
    const streamBody =
      [
        JSON.stringify({
          message: { content: '```json\n{"name":"readFile","arguments":{"path":"a.ts"}}\n```' },
          done: false,
        }),
        JSON.stringify({ done: true, done_reason: "stop" }),
      ].join("\n") + "\n";
    globalThis.fetch = (async () =>
      new Response(streamBody, { status: 200, headers: { "content-type": "application/x-ndjson" } })) as typeof fetch;
    try {
      const model = createOllamaChatModel("qwen2.5-coder:7b", { baseURL: "http://127.0.0.1:11434" });
      const result = await model.doStream({
        prompt: [{ role: "user", content: [{ type: "text", text: "lies a.ts" }] }],
      } as never);
      const parts: Array<Record<string, unknown>> = [];
      const reader = result.stream.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value as unknown as Record<string, unknown>);
      }
      const call = parts.find((part) => part.type === "tool-call");
      check(
        call?.toolName === "readFile" && JSON.parse(String(call.input)).path === "a.ts",
        "Streaming: eingebetteter Text-Tool-Call wird ein echter tool_call",
      );
      check(
        !parts.some((part) => part.type === "text-delta" && String(part.delta).includes("```")),
        "Streaming: Tool-Block bleibt aus dem sichtbaren Text",
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  // ── Ollama-Streaming: Textblöcke um Tool-Calls sauber getrennt ──────
  {
    const originalFetch = globalThis.fetch;
    const streamBody =
      [
        JSON.stringify({ message: { content: "Vorher. " }, done: false }),
        JSON.stringify({
          message: { tool_calls: [{ function: { name: "readFile", arguments: { path: "a.ts" } } }] },
          done: false,
        }),
        JSON.stringify({ message: { content: "Nachher." }, done: false }),
        JSON.stringify({ done: true, done_reason: "stop" }),
      ].join("\n") + "\n";
    globalThis.fetch = (async () =>
      new Response(streamBody, { status: 200, headers: { "content-type": "application/x-ndjson" } })) as typeof fetch;
    try {
      const model = createOllamaChatModel("qwen2.5-coder:7b", { baseURL: "http://127.0.0.1:11434" });
      const result = await model.doStream({
        prompt: [{ role: "user", content: [{ type: "text", text: "lies a.ts" }] }],
      } as never);
      const parts: Array<Record<string, unknown>> = [];
      const reader = result.stream.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value as unknown as Record<string, unknown>);
      }
      const startIds = parts.filter((part) => part.type === "text-start").map((part) => part.id);
      const endIds = parts.filter((part) => part.type === "text-end").map((part) => part.id);
      check(startIds.join(",") === "text-0,text-1", "Streaming: nach dem Tool-Call beginnt ein neuer Textblock");
      check(endIds.join(",") === "text-0,text-1", "Streaming: jeder Textblock wird geschlossen");
      const before = parts.findIndex((part) => part.type === "text-delta" && String(part.delta).includes("Vorher"));
      const call = parts.findIndex((part) => part.type === "tool-call");
      const after = parts.findIndex((part) => part.type === "text-delta" && String(part.delta).includes("Nachher"));
      check(before >= 0 && call > before && after > call, "Streaming: Reihenfolge Text, Tool, Text");
      check(
        parts.findIndex((part) => part.type === "text-end" && part.id === "text-0") < call,
        "Streaming: Textblock endet vor dem Tool-Call",
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  // ── Footer & Top-Bar: lange Texte überlappen nie ─────────────────────
  {
    const footerStats = new SessionStats({ provider: "ollama", model: "x" });
    footerStats.restore({ turns: 1, inputTokens: 9000, outputTokens: 3000, toolCalls: 2, contextTokens: 12_345 });
    const longFolder = "C:/Users/jemand/Dokumente/Entwicklung/ein-sehr-langes-projekt/unterordner";
    const longBranch = `feature/${"sehr-langer-branch-name-".repeat(4)}`;
    for (const width of [80, 120]) {
      const footer = renderFooterBar(
        { folder: longFolder, branch: longBranch, stats: footerStats, chatSelect: false },
        width,
      );
      const plain = stripAnsi(footer.line);
      check(visibleWidth(footer.line) === width, `Footer ist exakt ${width} Spalten breit`);
      check(plain.includes("[Markieren: AUS]"), `Footer behält die Shortcut-Pill bei ${width} Spalten`);
      check(plain.includes("…"), `Footer kürzt den langen Pfad bei ${width} Spalten mit …`);
      // Rechte Pills beginnen erst nach dem gekürzten Pfad – keine Überlappung.
      check(
        plain.indexOf("[Markieren: AUS]") > plain.indexOf("…"),
        `Shortcut-Pill liegt hinter dem gekürzten Pfad (${width})`,
      );
      check(footer.selectHit !== null, `Markieren-Pill bleibt bei ${width} Spalten klickbar`);
    }
    // Extrem schmal: es läuft trotzdem nichts über.
    for (const width of [16, 24, 40]) {
      const tight = renderFooterBar({ folder: longFolder, branch: longBranch, stats: footerStats }, width);
      check(visibleWidth(tight.line) === width, `Footer bleibt bei ${width} Spalten exakt`);
    }

    const top = renderTopBar(
      {
        title: `Sehr langer Session-Titel ${"mit vielen Wörtern ".repeat(3)}`,
        branch: longBranch,
        status: "Achtung: sehr langer Status mit vielen Wörtern",
        scrolledBack: 12,
      },
      80,
    );
    check(visibleWidth(top) === 80, "Top-Bar ist bei 80 Spalten exakt breit");
    const topWide = renderTopBar(
      { title: "Kurzer Titel", branch: "main", status: "Bereit" },
      120,
    );
    check(visibleWidth(topWide) === 120, "Top-Bar ist bei 120 Spalten exakt breit");
    check(stripAnsi(topWide).includes("Kurzer Titel") && stripAnsi(topWide).includes("Bereit"), "Top-Bar zeigt Titel und Status");
  }

  // ── Streaming: Emoji-Filter und Text-Trennung um Tool-Calls ─────────
  {
    const geometry = "▸ • ▪ ✓ ▲ ▼ ↓ × █ │ ╭─╮│╰─╯ ▀▄ ▁▃▆ ▰▱";
    check(sanitizeEmoji(geometry) === geometry, "geometrische UI-Zeichen bleiben erhalten");
    check(
      sanitizeEmoji("Fertig 🌭: Datei geschrieben") === "Fertig: Datei geschrieben",
      "Emoji wird entfernt und Leerzeichen geglättet",
    );
    check(sanitizeEmoji("Hallo 👨‍👩‍👧 Welt") === "Hallo Welt", "ZWJ-Emoji verschwindet komplett");
    check(sanitizeEmoji("Flagge 🇩🇪 hier") === "Flagge hier", "Flaggen-Emoji wird entfernt");
    check(sanitizeEmoji("ohne Emoji") === "ohne Emoji", "Text ohne Emoji bleibt unverändert");

    // Surrogate-Pair über zwei Chunk-Grenzen: erst das hohe, dann das niedrige.
    const filter = createEmojiStreamFilter();
    const first = filter.push("Hallo \uD83C");
    const second = filter.push("\uDF2D Welt");
    const rest = filter.flush();
    check(!`${first}${second}${rest}`.includes("🌭"), "gesplittetes Emoji wird über Chunk-Grenzen erkannt");
    check(`${first}${second}${rest}` === "Hallo Welt", "kein doppelter Leerraum nach dem Entfernen");
    const probe = createEmojiStreamFilter();
    check(probe.push("▸ ✓ ▰▱") + probe.flush() === "▸ ✓ ▰▱", "Streaming lässt Geometrie unangetastet");

    // Text vor Tool-Call + Tool + Text danach darf nie zusammenkleben.
    const chunks: string[] = [];
    const renderer = createStreamRenderer({ sink: (chunk) => chunks.push(chunk), spinner: false });
    renderer.handle({ type: "text", text: "Fang an:" });
    renderer.handle({ type: "tool-start", name: "writeFile", input: {} });
    renderer.handle({ type: "tool-end", name: "writeFile", ok: true });
    renderer.handle({ type: "text", text: "Fein, weiter." });
    renderer.finish();
    const streamed = chunks.join("");
    check(!streamed.includes("Fang an:Fein"), "Text vor und nach dem Tool klebt nicht zusammen");
    check(streamed.includes("Fang an:\n\n"), "Textblock endet mit Absatz vor dem Tool-Call");
    check(streamed.includes("Fein, weiter."), "Text nach dem Tool-Call erscheint vollständig");

    // Screen: offener Text wird vor einer Karte abgeschlossen, nie gemischt.
    const flushTerm = (columns: number, rows: number) =>
      ({ size: () => ({ columns, rows }), takeResized: () => false }) as unknown as Terminal;
    const flushScreen = new Screen(flushTerm(100, 30), new SessionStats({ provider: "ollama", model: "x" }), {
      title: "Flush",
    });
    flushScreen.write("Fang an:");
    flushScreen.writeCard("KARTE");
    flushScreen.write("Fein");
    const flushed = flushScreen.compose().map(stripAnsi).join("\n");
    check(!flushed.includes("Fang an:Fein"), "offener Text wird vor einer Karte abgeschlossen");
    check(
      flushed.indexOf("Fang an:") < flushed.indexOf("KARTE") && flushed.indexOf("KARTE") < flushed.indexOf("Fein"),
      "Reihenfolge bleibt Text, Karte, Text",
    );
  }

  // ── Ollama-Verwaltung: ps, list, stop, warm über HTTP (ohne Subprozess) ──
  {
    const calls: Array<{ url: string; body?: Record<string, unknown> }> = [];
    const fakeFetch = (async (url: unknown, init?: { body?: unknown }) => {
      const target = String(url);
      calls.push({ url: target, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (target.endsWith("/api/ps")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ models: [{ name: "a:1b", size: 100, size_vram: 50 }, { name: "b:2b", size: 200 }] }),
        };
      }
      if (target.endsWith("/api/tags")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ models: [{ name: "gross:70b", size: 900 }, { name: "klein:1b", size: 100 }] }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }) as never;

    const running = await getRunningOllamaModels("http://127.0.0.1:11434", fakeFetch);
    check(running.length === 2 && running[0].sizeVram === 50, "ps liest geladene Modelle");
    const installed = await listOllamaTags(undefined, fakeFetch);
    check(installed.length === 2, "list liest installierte Modelle");
    check((await smallestOllamaModels(undefined, 1, fakeFetch))[0] === "klein:1b", "kleinstes Modell wird zuerst vorgeschlagen");

    calls.length = 0;
    const stopped = await stopOllamaModels(undefined, undefined, fakeFetch);
    check(stopped.join(",") === "a:1b,b:2b", "stop entlädt alle geladenen Modelle");
    const unloadBodies = calls.filter((entry) => entry.url.endsWith("/api/generate")).map((entry) => entry.body);
    check(unloadBodies.length === 2 && unloadBodies.every((body) => body?.keep_alive === 0), "stop nutzt keep_alive: 0");

    await warmOllamaModel(undefined, "a:1b", fakeFetch);
    check(calls.at(-1)?.body?.keep_alive === "10m", "warm lädt mit keep_alive 10m vor");
    const stoppedLines = await ollamaCommand("stop", undefined, fakeFetch);
    check(stoppedLines[0].includes("✓ Ollama-Speicher freigegeben"), "/ollama stop meldet freigegebenen Speicher");

    // Smart-Dual: Modellwechsel zwischen Planer und Coder gibt VRAM frei.
    calls.length = 0;
    const unloaded = await switchOllamaModel("http://127.0.0.1:11434", "a:1b", "c:3b", fakeFetch);
    check(unloaded.join(",") === "a:1b", "Modus-Wechsel entlädt das alte Modell");
    check(
      calls.some(
        (entry) => entry.url.endsWith("/api/generate") && entry.body?.model === "a:1b" && entry.body?.keep_alive === 0,
      ),
      "Modus-Wechsel nutzt keep_alive: 0",
    );
    calls.length = 0;
    check(
      (await switchOllamaModel(undefined, "a:1b", "b:2b", fakeFetch)).length === 0,
      "bereits geladenes Zielmodell bleibt unangetastet",
    );
    check(
      calls.every((entry) => !entry.url.endsWith("/api/generate")),
      "kein Entladen, wenn das Ziel schon im Speicher ist",
    );
    calls.length = 0;
    check(
      (await switchOllamaModel(undefined, "a:1b", "a:1b", fakeFetch)).length === 0 && calls.length === 0,
      "gleiches Modell löst keinen Wechsel aus",
    );

    // /api/show: Familie und Parameter für den Optimizer.
    const shown = parseOllamaShow({
      details: { family: "qwen2", parameter_size: "7.6B" },
      model_info: { "general.parameter_count": 7_615_000_000 },
    });
    check(
      shown.family === "qwen2" && Math.round(shown.parametersB ?? 0) === 8,
      "/api/show liefert Familie und Parameterzahl",
    );
    check(
      parseOllamaShow({ details: { family: "llama", parameter_size: "8B" } }).parametersB === 8,
      "parameter_size ist der Fallback ohne parameter_count",
    );
    const showFetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ details: { family: "gemma3", parameter_size: "12B" } }),
    })) as never;
    check(
      (await showOllamaModel("gemma3:12b", undefined, showFetch)).parametersB === 12,
      "showOllamaModel fragt den Server ab",
    );
  }

  // ── Local-Model-Optimizer: Familie, Größe, Kontext, Sampling ──────
  {
    check(detectModelFamily("qwen2.5-coder:14b") === "qwen", "Qwen wird erkannt");
    check(detectModelFamily("deepseek-r1:8b") === "deepseek", "DeepSeek wird erkannt");
    check(detectModelFamily("gemma3:12b") === "gemma", "Gemma wird erkannt");
    check(detectModelFamily("gpt-oss:120b") === "gpt-oss", "gpt-oss wird erkannt");
    check(detectModelFamily("codestral:22b") === "codestral", "Codestral wird erkannt");
    check(
      detectParameterSize("qwen2.5-coder:14b") === 14 && detectParameterSize("phi-4") === null,
      "Parameter-Größe kommt aus dem Namen",
    );
    check(recommendedNumCtx({ vramBytes: 16 * 1024 ** 3 }) === 32_768, "16 GB VRAM -> 32k Kontext");
    check(recommendedNumCtx({ vramBytes: 8 * 1024 ** 3 }) === 16_384, "8 GB VRAM -> 16k Kontext");
    check(recommendedNumCtx({ vramBytes: 4 * 1024 ** 3 }) === 8_192, "Kleine GPU -> 8k Kontext");
    check(recommendedNumCtx({ parametersB: 7 }) === 16_384, "Ohne VRAM entscheidet die Modellgröße");
    check(
      recommendedNumCtx({ vramBytes: 16 * 1024 ** 3, parametersB: 70 }) === 16_384,
      "Riesiges Modell bekommt trotz 16 GB VRAM nur 16k (KV-Cache)",
    );
    check(recommendedNumCtx({ parametersB: 70 }) === 8_192, "Ohne VRAM: großes Modell -> 8k");
    // /api/show-Details und VRAM werden gelernt, wenn der Name nichts verrät.
    rememberModelDetails("geheim:latest", { family: "qwen2", parametersB: 32 });
    rememberVramBytes(16 * 1024 ** 3);
    const learned = optimizeLocalModel("geheim:latest");
    check(
      learned.family === "qwen" && learned.parametersB === 32 && learned.numCtx === 16_384,
      "Gelernte Server-Details und VRAM fließen ins Profil",
    );
    clearModelOptimizerCache();
    check(optimizeLocalModel("geheim:latest").family === "unknown", "Cache leeren vergisst Server-Details");
    const profile = optimizeLocalModel("qwen2.5-coder:14b", { vramBytes: 10 * 1024 ** 3 });
    check(
      profile.family === "qwen" && profile.parametersB === 14 && profile.numCtx === 16_384,
      "Profil kombiniert Familie, Größe und Kontext",
    );
    check(
      profile.temperature === 0.15 && profile.topP === 0.9 && profile.repeatPenalty === 1.05,
      "Coding-Sampling ist präzise",
    );
    check(codingSampling("plan").temperature > codingSampling("build").temperature, "Plan Mode ist etwas offener");
    check(
      compactToolDescription("Liest eine Datei. Sehr lange Erklärung danach.") === "Liest eine Datei.",
      "Beschreibung bleibt ein Satz",
    );
    check(compactToolDescription("x".repeat(200), 40).length === 40, "Beschreibung wird hart gekappt");
    const compacted = compactSchema({
      type: "object",
      properties: { a: { type: "string", description: "y".repeat(100) } },
    }) as { properties: { a: { description: string } } };
    check(compacted.properties.a.description.length === 60, "Schema-Beschreibungen werden gekürzt");
  }

  // ── Universal-Tool-Call-Parser: eingebettete Aufrufe + JSON-Reparatur ──
  {
    const fenced = 'Ich lese das.\n```json\n{"name":"readFile","arguments":{"path":"src/app.ts"}}\n```';
    const calls = extractTextToolCalls(fenced);
    check(
      calls.length === 1 && calls[0].name === "readFile" && calls[0].arguments.path === "src/app.ts",
      "JSON-Block wird als Tool-Call erkannt",
    );
    const tagged = extractTextToolCalls('<tool_call>{"tool":"searchCode","parameters":{"pattern":"foo"}}</tool_call>');
    check(
      tagged.length === 1 && tagged[0].name === "searchCode" && tagged[0].arguments.pattern === "foo",
      "XML-Tag wird erkannt",
    );
    const repaired = extractTextToolCalls("```json\n{'name': 'readFile', 'arguments': {'path': 'a.ts',},}\n```");
    check(repaired.length === 1 && repaired[0].arguments.path === "a.ts", "Defektes JSON wird repariert");
    check(extractTextToolCalls("nur eine normale Antwort").length === 0, "Prosa erzeugt keine Tool-Calls");
    check(
      stripTextToolCalls(fenced).includes("Ich lese das.") && !stripTextToolCalls(fenced).includes("readFile"),
      "Tool-Block wird aus dem sichtbaren Text entfernt",
    );
    const help = editFileContextHelp(
      "const a = 1;\nconst b = 2;\nfunction foo() {\n  return 3;\n}\n",
      "function foo() {\n  return 4;\n}",
    );
    check(
      help.includes("Ähnlichste Stelle ab Zeile 3") && help.includes("function foo()"),
      "editFile-Hilfe zeigt die ähnlichste Stelle mit Zeilennummern",
    );
  }

  // ── editFile-Bremse gegen Endlosschleifen ────────────────────────────
  {
    const guard = createEditFileGuard();
    check(!guard.check("a.ts").blocked, "Erster editFile-Versuch ist frei");
    check(guard.fail("a.ts").hint === null, "Erster Fehlversuch ohne Stopp-Hinweis");
    check(guard.fail("a.ts").hint === EDIT_FILE_STOP_HINT, "Zweiter Fehlversuch bringt den Stopp-Hinweis");
    check(guard.check("a.ts").blocked, "Der dritte Versuch auf derselben Datei wird blockiert");
    check(!guard.check("b.ts").blocked, "Andere Dateien bleiben erlaubt");
    guard.succeed("a.ts");
    check(!guard.check("a.ts").blocked, "Ein Erfolg hebt die Bremse auf");
    guard.fail("a.ts");
    guard.fail("a.ts");
    guard.reset();
    check(!guard.check("a.ts").blocked, "Turn-Reset hebt alle Bremsen auf");

    // Integration durch das echte editFile-Tool.
    const guardDir = mkdtempSync(join(tmpdir(), "ok-edit-guard-"));
    try {
      writeFileSync(join(guardDir, "app.ts"), "const a = 1;\n");
      const runtime = {
        cwd: guardDir,
        confirm: async () => "yes" as const,
        notify: () => undefined,
        editGuard: createEditFileGuard(),
      } as unknown as ToolRuntime;
      const editFile = createAgentTools("full", runtime).editFile as unknown as {
        execute: (input: { path: string; oldText: string; newText: string }) => Promise<string>;
      };
      const first = String(await editFile.execute({ path: "app.ts", oldText: "gibt es nicht", newText: "x" }));
      const second = String(await editFile.execute({ path: "app.ts", oldText: "gibt es nicht", newText: "x" }));
      const third = String(await editFile.execute({ path: "app.ts", oldText: "gibt es nicht", newText: "x" }));
      check(!first.includes("STOPP"), "Erster Fehlversuch im Tool ohne Stopp-Hinweis");
      check(second.includes("STOPP") && second.includes("writeFile"), "Zweiter Fehlversuch nennt writeFile");
      check(third.includes("Nichts ausgeführt"), "Dritter Versuch wird vor der Ausführung blockiert");
      check(readFileSync(join(guardDir, "app.ts"), "utf8") === "const a = 1;\n", "Blockierte Versuche ändern nichts");
      // Auch ein jetzt passender Aufruf bleibt gesperrt – das Modell muss auf writeFile wechseln.
      const stillBlocked = String(
        await editFile.execute({ path: "app.ts", oldText: "const a = 1;", newText: "const a = 2;" }),
      );
      check(stillBlocked.includes("Nichts ausgeführt"), "Passender Aufruf bleibt nach zwei Fehlern gesperrt");
      // Andere Datei ist nicht betroffen und läuft normal.
      writeFileSync(join(guardDir, "other.ts"), "const b = 1;\n");
      const success = String(
        await editFile.execute({ path: "other.ts", oldText: "const b = 1;", newText: "const b = 2;" }),
      );
      check(success.includes("Bearbeitet"), "Andere Datei wird normal bearbeitet");
      check(
        readFileSync(join(guardDir, "other.ts"), "utf8") === "const b = 2;\n",
        "Erfolgreicher Schreibvorgang landet in der Datei",
      );
    } finally {
      rmSync(guardDir, { recursive: true, force: true });
    }
  }

  // ── configureMcpServer: Zahlen/Booleans in args werden zu Text ──────
  {
    const captured: Array<{ name: string; command: string; args: string[] }> = [];
    const runtime = {
      cwd: process.cwd(),
      confirm: async () => "yes" as const,
      notify: () => undefined,
      configureMcpServer: async (input: { name: string; command: string; args: string[] }) => {
        captured.push(input);
        return "verbunden";
      },
    } as unknown as ToolRuntime;
    const mcpTools = createAgentTools("full", runtime);
    let modelCalls = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        modelCalls++;
        if (modelCalls === 1) {
          return {
            content: [
              {
                type: "tool-call" as const,
                toolCallId: "call-1",
                toolName: "configureMcpServer",
                input: JSON.stringify({ name: "blender", command: "uvx", args: ["--port", 8888, true] }),
              },
            ],
            finishReason: { unified: "tool-calls" as const, raw: undefined },
            usage,
            warnings: [],
          };
        }
        return {
          content: [{ type: "text" as const, text: "fertig" }],
          finishReason: { unified: "stop" as const, raw: undefined },
          usage,
          warnings: [],
        };
      },
    });
    await generateText({
      model,
      tools: { configureMcpServer: mcpTools.configureMcpServer },
      messages: [{ role: "user", content: "verbinde blender" }],
    });
    check(captured.length === 1, "configureMcpServer wird ausgeführt");
    check(captured[0]?.args.join(",") === "--port,8888,true", "Zahlen und Booleans in args werden zu Text");
    check(captured[0]?.command === "uvx", "Startbefehl bleibt erhalten");
  }

  // ── Theme-System & Settings-Modal ─────────────────────────────────
  {
    check(THEME_NAMES.length === 4, "Vier Theme-Presets");
    check(applyTheme("cobalt") === "cobalt" && activeThemeName() === "cobalt", "Theme wechselt auf Cobalt");
    check(THEMES.cobalt.colors.background === "#0B0E14", "Cobalt nutzt den dunklen Blau-Hintergrund");
    check(THEMES.monochrome.colors.coral === "#C0C0C0", "Monochrome bleibt ohne bunte Akzente");
    check(THEMES.emerald.colors.background === "#0B0F0D", "Emerald nutzt den Sage-Hintergrund");
    check(THEMES.amber.colors.gradient[0] === "#A47148", "Amber startet im Espresso-Braun");
    check(THEMES.amber.colors.scrollTrack === "#3A3A42", "Scrollbar-Schiene hat eine sichtbare eigene Farbe");
    for (const name of THEME_NAMES) {
      const colors = THEMES[name].colors;
      check(
        colors.selectionBg !== colors.surfaceActive && colors.selectionBg !== colors.background,
        `Textauswahl hebt sich in ${name} vom Hintergrund ab`,
      );
      check(/^#[0-9A-F]{6}$/i.test(colors.selectionFg), `Textauswahl in ${name} hat eine Vordergrundfarbe`);
    }
    check(applyTheme("quatsch") === "amber", "Unbekanntes Theme fällt auf Amber zurück");

    const scopeConfig = (mode: "hybrid" | "project-only" | "global-only"): CkConfig => ({
      provider: "ollama",
      model: "qwen2.5-coder",
      providers: {},
      memoryScope: mode,
    });
    check(memoryScopeText(scopeConfig("hybrid")) === "Allgemein + Projekt", "Gedächtnis-Label: hybrid");
    check(memoryScopeText(scopeConfig("project-only")) === "Nur dieses Projekt", "Gedächtnis-Label: project-only");
    check(memoryScopeText(scopeConfig("global-only")) === "Nur Allgemein", "Gedächtnis-Label: global-only");

    // Smart-Dual: Planer/Coder-Modelle mit Provider-Fallback.
    const dualConfig: CkConfig = { provider: "ollama", model: "qwen2.5-coder", providers: {} };
    check(!dualModeEnabled(dualConfig), "Smart-Dual ist ohne Modus-Modelle aus");
    check(
      modeModelInfo(dualConfig, "plan").model === "qwen2.5-coder",
      "ohne Planer-Slot gilt im Plan Mode das aktive Modell",
    );
    const dualOn: CkConfig = {
      ...dualConfig,
      planner: { provider: "google", model: "gemini-2.5-flash" },
      coder: { model: "qwen2.5-coder:14b" },
    };
    check(dualModeEnabled(dualOn), "Smart-Dual ist mit Modus-Modellen an");
    check(
      modeModelInfo(dualOn, "plan").provider === "google" && modeModelInfo(dualOn, "plan").model === "gemini-2.5-flash",
      "Planer nutzt seinen eigenen Provider",
    );
    check(
      modeModelInfo(dualOn, "build").provider === "ollama" && modeModelInfo(dualOn, "build").model === "qwen2.5-coder:14b",
      "Coder ohne Provider-Slot nutzt den aktiven Provider",
    );

    const values: SettingsValues = {
      theme: "amber",
      tone: "pro",
      permissionMode: "auto",
      autoCompress: true,
      memoryScope: "hybrid",
      provider: "ollama",
      model: "qwen3.5:9b",
      plannerModel: "",
      coderModel: "",
      updateCheck: true,
      effort: "medium",
      localModels: ["qwen3.5:9b", "llama3.2:3b"],
      cloudModels: [{ provider: "openai", model: "gpt-4o-mini" }],
    };
    check(SETTINGS_SECTIONS.length === 4, "Settings hat vier Bereiche");
    check(
      SETTINGS_SECTIONS.map((section) => section.id).join(",") === "model,theme,tone,automation",
      "Reihenfolge: Modell, Aussehen, Schreibstil, Automatik",
    );
    check(settingsRows("theme", values).length === 4, "Aussehen listet alle Presets");
    check(settingsRows("automation", values).some((row) => row.value === "An"), "Automatik zeigt die Schalter");
    check(
      settingsRows("automation", values).some((row) => row.id === "update-check" && row.value === "An"),
      "Automatik bietet den Update-Hinweis-Schalter",
    );
    check(
      settingsRows("automation", values).find((row) => row.id === "memory-hybrid")?.current === true,
      "Gedächtnis-Speicherort ist hybrid (Default)",
    );
    check(
      settingsRows("automation", values).some((row) => row.id === "memory-project-only") &&
        settingsRows("automation", values).some((row) => row.id === "memory-global-only"),
      "Gedächtnis bietet Projekt-Isolation und Nur-Allgemein",
    );
    check(
      settingsRows("model", values).filter((row) => row.kind === "model").length === 3,
      "Modell-Bereich listet lokale und Cloud-Modelle",
    );
    check(
      settingsRows("model", values).some((row) => row.id === "action-models") &&
        settingsRows("model", values).some((row) => row.id === "action-connect"),
      "Modell-Bereich bietet Hub- und Connect-Aktionen",
    );
    const dualRows = settingsRows("model", values).filter(
      (row) => row.id === "dual-planner" || row.id === "dual-coder",
    );
    check(dualRows.length === 2, "Modell-Bereich bietet Smart-Dual für Planer und Coder");
    check(
      dualRows.every((row) => row.value === "wie aktiv"),
      "Smart-Dual zeigt ohne Auswahl das aktive Modell",
    );
    const dualState = createSettingsState("model");
    dualState.row = settingsRows("model", values).findIndex((row) => row.id === "dual-planner");
    check(
      activateSettingsRow(dualState, values).some((action) => action.type === "assign-dual" && action.slot === "planner"),
      "Planer-Zeile öffnet die Modell-Zuordnung",
    );
    check(
      activateSettingsRow(
        { ...dualState, row: settingsRows("model", values).findIndex((row) => row.id === "dual-coder") },
        { ...values, coderModel: "qwen2.5-coder:7b" },
      ).some((action) => action.type === "assign-dual" && action.slot === "coder"),
      "Coder-Zeile öffnet die Modell-Zuordnung",
    );
    check(
      settingsRows("model", { ...values, plannerModel: "gemini-2.5-flash" }).some(
        (row) => row.id === "dual-planner" && row.value === "gemini-2.5-flash",
      ),
      "Smart-Dual zeigt das gewählte Planer-Modell",
    );
    const effortRows = settingsRows("model", values).filter((row) => row.id.startsWith("effort-"));
    check(effortRows.length === 4, "Einstellungen bieten alle vier Denktiefen");
    check(effortRows.find((row) => row.id === "effort-medium")?.current === true, "Ausgewogen ist standardmäßig aktiv");
    const effortState = createSettingsState("model");
    effortState.row = settingsRows("model", values).findIndex((row) => row.id === "effort-max");
    check(
      activateSettingsRow(effortState, values).some(
        (action) => action.type === "apply" && (action as { patch: SettingsPatch }).patch.effort === "max",
      ),
      "Denktiefe-Zeile setzt die Stufe",
    );

    const lines = renderSettingsBox({ state: createSettingsState("theme"), values, width: 120 });
    const text = stripAnsi(lines.join("\n"));
    check(text.includes("EINSTELLUNGEN"), "Settings-Modal hat einen Titel");
    check(
      text.includes("[1 Modell & KI-Anbieter]") &&
        text.includes("[2 Aussehen]") &&
        text.includes("[3 Schreibstil]") &&
        text.includes("[4 Automatik & Gedächtnis]"),
      "Settings zeigt alle vier Bereiche",
    );
    check(text.includes("Bernstein") && text.includes("Schwarz-Weiß"), "Aussehen zeigt die Theme-Namen");
    const automationText = stripAnsi(
      renderSettingsBox({ state: createSettingsState("automation"), values, width: 120 }).join("\n"),
    );
    check(
      automationText.includes("Gedächtnis: Allgemein + Projekt") && !automationText.includes("Memory-Scope"),
      "Gedächtnis-Optionen sind menschlich beschriftet (kein Memory-Scope)",
    );
    check(
      automationText.includes("Projektdateien direkt") &&
        automationText.includes("hält lange Chats klein"),
      "Jede Automatik-Option hat eine kurze Erklärung",
    );
    check(
      automationText.includes("Genehmigung anfordern") &&
        automationText.includes("Uneingeschränkter Zugriff"),
      "Alle drei Zugriffsstufen stehen in den Einstellungen",
    );
    check(text.includes("Speichern & Schließen"), "Settings hat einen klaren Footer");
    check(new Set(lines.map((line) => visibleWidth(line))).size === 1, "Settings-Zeilen sind gleich breit");

    const state = createSettingsState("theme");
    const preview = handleSettingsKey(state, { name: "down" }, values);
    check(
      preview.handled && preview.actions[0]?.type === "apply" && (preview.actions[0] as { patch: SettingsPatch }).patch.theme === "cobalt",
      "Aussehen-Durchschalten zeigt die Farben live",
    );
    state.row = 0;
    const picked = handleSettingsKey(state, { name: "enter" }, values);
    check(
      picked.actions[0]?.type === "apply" && (picked.actions[0] as { patch: SettingsPatch }).patch.theme === "amber",
      "Enter wählt das markierte Theme",
    );
    handleSettingsKey(state, { name: "char", text: "4" }, values);
    check(state.section === 3, "Zifferntaste springt direkt zum Bereich");
    handleSettingsKey(state, { name: "tab" }, values);
    check(state.section === 0, "Tab wechselt den Bereich (mit Wrap)");
    const closed = handleSettingsKey(state, { name: "escape" }, values);
    check(closed.actions[0]?.type === "close", "Esc schließt das Modal");

    const modelState = createSettingsState("model");
    const modelPick = handleSettingsKey(modelState, { name: "enter" }, values);
    check(
      modelPick.actions[0]?.type === "select-model" &&
        (modelPick.actions[0] as { provider: string; model: string }).provider === "ollama" &&
        (modelPick.actions[0] as { provider: string; model: string }).model === "qwen3.5:9b",
      "Enter auf einem Modell wählt es aus",
    );
    const hubAction = handleSettingsKey(modelState, { name: "char", text: "m" }, values);
    check(hubAction.actions[0]?.type === "open-models", "M öffnet den Model-Hub");
    const connectAction = handleSettingsKey(modelState, { name: "char", text: "c" }, values);
    check(connectAction.actions[0]?.type === "open-connect", "C öffnet /connect");

    const automationState = createSettingsState("automation");
    const accessPick = handleSettingsKey(automationState, { name: "enter" }, values);
    check(
      accessPick.actions[0]?.type === "apply" &&
        (accessPick.actions[0] as { patch: SettingsPatch }).patch.permissionMode === "ask",
      "Zugriffsstufe Genehmigung anfordern ist wählbar",
    );
    automationState.row = 2;
    const fullPick = handleSettingsKey(automationState, { name: "enter" }, values);
    check(
      fullPick.actions[0]?.type === "apply" &&
        (fullPick.actions[0] as { patch: SettingsPatch }).patch.permissionMode === "full",
      "Vollzugriff ist in den Einstellungen wählbar",
    );
    automationState.row = 3;
    const compressToggle = handleSettingsKey(automationState, { name: "enter" }, values);
    check(
      compressToggle.actions[0]?.type === "apply" &&
        (compressToggle.actions[0] as { patch: SettingsPatch }).patch.autoCompress === false,
      "Chat automatisch kürzen lässt sich umschalten",
    );
    automationState.row = settingsRows("automation", values).findIndex((row) => row.id === "memory-hybrid");
    const memoryPick = handleSettingsKey(automationState, { name: "enter" }, values);
    check(
      memoryPick.actions[0]?.type === "apply" &&
        (memoryPick.actions[0] as { patch: SettingsPatch }).patch.memoryScope === "hybrid",
      "Gedächtnis-Speicherort ist wählbar",
    );
    automationState.row = settingsRows("automation", values).findIndex((row) => row.id === "update-check");
    const updateToggle = handleSettingsKey(automationState, { name: "enter" }, values);
    check(
      updateToggle.actions[0]?.type === "apply" &&
        (updateToggle.actions[0] as { patch: SettingsPatch }).patch.updateCheck === false,
      "Update-Hinweis lässt sich abschalten",
    );

    // Integrationstest: Modal wirklich rendern und auf die gerenderten
    // Bildschirmzeilen klicken (x/y exakt aus dem Frame) – so kann kein
    // Zeilen-Offset zwischen Render und Hitbox entstehen.
    {
      const fakeTerm = (columns: number, rows: number) =>
        ({ size: () => ({ columns, rows }), takeResized: () => false }) as unknown as Terminal;
      const stats = new SessionStats({ provider: "ollama", model: "qwen3.5:9b" });
      const renderRows = (section: "theme" | "model"): string[] => {
        const screen = new Screen(fakeTerm(120, 40), stats, { title: "Settings" });
        screen.setOverlay(
          (width) => renderSettingsBox({ state: createSettingsState(section), values, width }),
          null,
          { background: null },
        );
        return screen.compose().map((line) => stripAnsi(line));
      };
      const click = (rows: string[], needle: string): { x: number; y: number } => {
        const y = rows.findIndex((row) => row.includes(needle));
        return { x: y >= 0 ? rows[y].indexOf(needle) : -1, y };
      };

      const themeRows = renderRows("theme");
      const themeClick = click(themeRows, "Blau");
      const themeResult = settingsMouseClick(
        themeClick.x,
        themeClick.y,
        120,
        40,
        createSettingsState("theme"),
        values,
      );
      check(
        themeResult?.kind === "row" &&
          themeResult.actions[0]?.type === "apply" &&
          (themeResult.actions[0] as { patch: SettingsPatch }).patch.theme === "cobalt",
        "Mausklick auf die gerenderte Theme-Zeile schaltet das Theme",
      );

      const footerClick = click(themeRows, "Speichern & Schließen");
      check(
        settingsMouseClick(footerClick.x, footerClick.y, 120, 40, createSettingsState("theme"), values)?.kind ===
          "footer",
        "Mausklick auf Speichern & Schließen trifft den Footer",
      );

      const modelRows = renderRows("model");
      const modelClick = click(modelRows, "Lokal installiert");
      const modelResult = settingsMouseClick(
        modelClick.x,
        modelClick.y,
        120,
        40,
        createSettingsState("model"),
        values,
      );
      check(
        modelResult?.kind === "row" &&
          modelResult.actions[0]?.type === "select-model" &&
          (modelResult.actions[0] as { model: string }).model === "qwen3.5:9b",
        "Mausklick auf die gerenderte Modell-Zeile wählt das Modell",
      );

      check(
        settingsMouseClick(0, 0, 120, 40, createSettingsState("theme"), values)?.kind === "outside",
        "Klick außerhalb der Karte wird als outside erkannt",
      );
    }

    // Maus-Hit-Test nutzt dasselbe Layout wie das Rendering.
    const hitState = createSettingsState("theme");
    const lineCount = settingsLineCount(hitState, values);
    const y0 = Math.floor((40 - lineCount) / 2);
    const x0 = Math.floor((120 - settingsBoxWidth(120)) / 2);
    check(
      settingsHitTest(x0 + 2, y0 + 2, 120, 40, hitState, values)?.kind === "section",
      "Mausklick auf den ersten Reiter trifft den Bereich",
    );
    check(
      settingsHitTest(x0 + 2, y0 + 4, 120, 40, hitState, values)?.kind === "row",
      "Mausklick auf eine Option trifft die Zeile",
    );
    check(
      settingsHitTest(x0 + 2, y0 + 2, 120, 40, hitState, values)?.kind === "section" &&
        (settingsHitTest(x0 + 35, y0 + 2, 120, 40, hitState, values) as { index: number } | null)?.index === 1,
      "Mausklick auf den zweiten Reiter trifft den zweiten Bereich",
    );

    // Jede Optionszeile liefert ihre eigene Hitbox.
    const themeRowCount = settingsRows("theme", values).length;
    let allRowsHit = true;
    for (let row = 0; row < themeRowCount; row++) {
      const hit = settingsHitTest(x0 + 2, y0 + 4 + row, 120, 40, hitState, values);
      if (hit?.kind !== "row" || hit.index !== row) allRowsHit = false;
    }
    check(allRowsHit, "Jede Optionszeile ist einzeln klickbar");

    check(
      settingsHitTest(x0 + 2, y0 + lineCount - 3, 120, 40, hitState, values)?.kind === "footer",
      "Der Button Speichern & Schließen ist klickbar",
    );
    check(
      settingsContainsPoint(x0 + 2, y0 + 1, 120, 40, hitState, values),
      "Punkte in der Karte werden erkannt",
    );
    check(
      !settingsContainsPoint(x0 - 5, y0 - 5, 120, 40, hitState, values),
      "Klick außerhalb der Karte wird erkannt (schließt das Modal)",
    );

    applyTheme("amber");
  }

  // ── Nativer Projekt-Index & @-Popup ──────────────────────────────
  {
    const dir = mkdtempSync(join(tmpdir(), "ck-index-"));
    try {
      mkdirSync(join(dir, "src", "tui"), { recursive: true });
      mkdirSync(join(dir, "node_modules", "pkg"), { recursive: true });
      writeFileSync(join(dir, "package.json"), '{"name":"demo"}', "utf8");
      writeFileSync(
        join(dir, "src", "app.ts"),
        'export function startApp() {}\nexport class AppController {}\nexport type Config = {};\napp.get("/health", () => {});\n',
        "utf8",
      );
      writeFileSync(join(dir, "src", "tui", "screen.ts"), "export const renderScreen = () => {};\n", "utf8");
      writeFileSync(join(dir, "src", "model.py"), "def train_model():\n    pass\n", "utf8");
      writeFileSync(join(dir, "node_modules", "pkg", "junk.ts"), "export const junk = 1;\n", "utf8");
      writeFileSync(join(dir, "logo.png"), Buffer.from([0, 1, 2]));

      const snapshot = indexProject(dir);
      check(
        snapshot.files.includes("src/app.ts") && snapshot.files.includes("package.json"),
        "Index kennt Projektdateien",
      );
      check(!snapshot.files.some((file) => file.includes("node_modules")), "node_modules wird ignoriert");
      check(!snapshot.files.includes("logo.png"), "Binärdateien werden ignoriert");
      check(snapshot.dirs.includes("src/") && snapshot.dirs.includes("src/tui/"), "Ordner sind Teil der Landkarte");
      const names = snapshot.symbols.map((symbol) => symbol.name);
      check(
        names.includes("startApp") && names.includes("AppController") && names.includes("Config"),
        "TS-Symbole werden extrahiert",
      );
      check(names.includes("renderScreen") && names.includes("train_model"), "Weitere Sprachen werden erkannt");
      check(
        snapshot.symbols.some((symbol) => symbol.kind === "route" && symbol.name === "/health"),
        "Routen werden als Symbole erkannt",
      );

      let now = 1000;
      const index = new ProjectIndex(dir, 10_000, () => now);
      check(index.files().includes("src/app.ts"), "Gecachter Index liefert Dateien");
      check(index.findSymbol("appcontroller")[0]?.file === "src/app.ts", "findSymbol liefert Datei und Zeile");
      check(index.searchFiles("screen", 3).includes("src/tui/screen.ts"), "Fuzzy-Suche findet Dateien");
      writeFileSync(join(dir, "src", "neu.ts"), "export function freshFn() {}\n", "utf8");
      check(!index.files().includes("src/neu.ts"), "Innerhalb der TTL bleibt der Index stabil");
      now += 20_000;
      check(index.files().includes("src/neu.ts"), "Nach der TTL wird neu indiziert");

      const popup = mentionPopupItems(index, { token: "app", cwd: dir, limit: 8 });
      check(popup.some((item) => item.value === "src/app.ts"), "@-Popup schlägt passende Dateien vor");
      check(!popup.some((item) => item.value.includes("node_modules")), "@-Popup ignoriert node_modules");
      const dirPopup = mentionPopupItems(index, { token: "tui/", cwd: dir, limit: 8 });
      check(dirPopup.some((item) => item.kind === "dir"), "@-Popup bietet Ordner an");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // ── Kompakter Live-Diff unter Tool-Karten ────────────────────────
  {
    const rendered = renderCompactDiff("src/app.ts", "eins\nzwei\ndrei\n", "eins\nZWEI\ndrei\nvier\n").map(stripAnsi);
    check(rendered[0].includes("src/app.ts"), "Diff nennt die Datei");
    check(rendered.some((line) => /^\s*2\s+-\s*zwei$/.test(line)), "Entfernte Zeile mit Nummer und Minus");
    check(rendered.some((line) => /^\s*2\s+\+\s*ZWEI$/.test(line)), "Hinzugefügte Zeile mit Nummer und Plus");
    check(rendered.some((line) => /^\s*4\s+\+\s*vier$/.test(line)), "Neue Zeilen zählen weiter");
    check(!rendered.some((line) => line.includes("eins")), "Unveränderte Zeilen werden nicht gelistet");

    const big = Array.from({ length: 80 }, (_, index) => `zeile ${index}`).join("\n");
    const truncated = renderCompactDiff("big.ts", "", big, { maxLines: 10 }).map(stripAnsi);
    check(truncated.length <= 12, "Große Diffs bleiben kompakt");
    check(
      truncated.some((line) => line.includes("weitere Zeilen") && line.includes("/diff")),
      "Hinweis auf /diff bei Kürzung",
    );

    const unchanged = renderCompactDiff("same.ts", "abc\n", "abc\n").map(stripAnsi);
    check(
      unchanged.some((line) => line.includes("keine inhaltliche Änderung")),
      "Unveränderte Datei meldet keine Änderung",
    );
  }

  // ── Auto-Verify: Projekt-Setup erkennen und ausführen ────────────
  {
    const projectFiles = new Map<string, string>([
      [join("proj", "package.json"), JSON.stringify({ scripts: { build: "tsc", test: "node --test" } })],
      [join("py", "pyproject.toml"), ""],
      [join("rs", "Cargo.toml"), ""],
      [join("go", "go.mod"), ""],
    ]);
    const read = (path: string): string => projectFiles.get(path) ?? "";
    const exists = (path: string): boolean => projectFiles.has(path);
    const nodeSetup = detectVerifyCommands("proj", read, exists);
    check(
      nodeSetup?.framework === "node" && nodeSetup.build === "npm run build" && nodeSetup.test === "npm test",
      "Node-Setup erkennt build/test",
    );
    check(detectVerifyCommands("py", read, exists)?.test?.includes("pytest") === true, "Python-Setup erkennt pytest");
    check(detectVerifyCommands("rs", read, exists)?.test === "cargo test", "Rust-Setup erkennt cargo");
    check(detectVerifyCommands("go", read, exists)?.build === "go build ./...", "Go-Setup erkennt go build");
    check(detectVerifyCommands("leer", read, exists) === null, "Unbekanntes Setup liefert null");
    check(hasVerifyCommands(nodeSetup) && !hasVerifyCommands(null), "hasVerifyCommands prüft den Inhalt");

    const okRun = await runVerifyCommands(process.cwd(), { framework: "node", test: 'node -e "process.exit(0)"' });
    check(okRun.ok && okRun.report.includes("✓ test"), "Erfolgreiche Prüfung meldet ok");
    const failedRun = await runVerifyCommands(process.cwd(), {
      framework: "node",
      test: 'node -e "console.error(\'kaputt\'); process.exit(1)"',
    });
    check(
      !failedRun.ok && failedRun.report.includes("✗ test") && failedRun.report.includes("kaputt"),
      "Fehlgeschlagene Prüfung wird mit Ausgabe gemeldet",
    );
  }

  // ── OK.md/CLAUDE.md-Auto-Loader und /init-Profil ─────────────────
  {
    const rulesDir = mkdtempSync(join(tmpdir(), "ck-rules-"));
    try {
      writeFileSync(join(rulesDir, "OK.md"), "# Projekt\n- Antworte auf Deutsch\n", "utf8");
      writeFileSync(join(rulesDir, "CLAUDE.md"), "Regel aus Claude\n", "utf8");
      const rules = loadProjectRules(rulesDir);
      check(rules.some((rule) => rule.source.endsWith("OK.md")), "OK.md wird automatisch geladen");
      check(rules.some((rule) => rule.source.endsWith("CLAUDE.md")), "CLAUDE.md wird automatisch geladen");
    } finally {
      rmSync(rulesDir, { recursive: true, force: true });
    }

    const projectDir = mkdtempSync(join(tmpdir(), "ck-profile-"));
    try {
      writeFileSync(
        join(projectDir, "package.json"),
        JSON.stringify({
          name: "demo-app",
          scripts: { build: "tsc", test: "vitest", dev: "vite" },
          dependencies: { react: "^19.0.0" },
        }),
        "utf8",
      );
      writeFileSync(join(projectDir, "tsconfig.json"), "{}", "utf8");
      const profile = detectProjectProfile(projectDir);
      check(
        profile.name === "demo-app" && profile.language === "TypeScript" && profile.framework === "React",
        "Profil erkennt Name, Sprache und Framework",
      );
      check(
        profile.build === "npm run build" && profile.test === "npm test" && profile.dev === "npm run dev",
        "Profil erkennt die Befehle",
      );
      const rendered = renderOkFile(profile);
      check(
        rendered.includes("# OK.md") && rendered.includes("npm run build") && rendered.includes("React"),
        "OK.md enthält Projektinfos und Befehle",
      );
      const created = createProjectOkFile(projectDir);
      check(created.ok && created.created && existsSync(join(projectDir, "OK.md")), "OK.md wird angelegt");
      check(!createProjectOkFile(projectDir).created, "Bestehende OK.md wird nicht überschrieben");

      const rustDir = mkdtempSync(join(tmpdir(), "ck-rust-"));
      try {
        writeFileSync(join(rustDir, "Cargo.toml"), "[package]\nname = \"demo\"\n", "utf8");
        check(detectProjectProfile(rustDir).test === "cargo test", "Rust-Profil erkennt cargo test");
      } finally {
        rmSync(rustDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(projectDir, { recursive: true, force: true });
    }
  }

  // ── Commit-Message-Extraktion (Smart-Git-Assistent) ─────────────────
  {
    check(
      extractCommitMessage("feat(tui): neuer Commit-Dialog") === "feat(tui): neuer Commit-Dialog",
      "Commit-Message bleibt unverändert",
    );
    check(
      extractCommitMessage("Hier ist meine Message:\n\n- `fix: Eingabe mit Umlauten`\n") === "fix: Eingabe mit Umlauten",
      "Commit-Message wird aus Fließtext und Backticks gezogen",
    );
    check(
      extractCommitMessage("Vorschlag:\nchore: aufräumen\nZusatz ohne Typ") === "chore: aufräumen",
      "Conventional-Commit-Zeile gewinnt gegen beliebigen Text",
    );
    check(
      extractCommitMessage("refactor: doppelt\n\nrefactor: letzte gewinnt") === "refactor: letzte gewinnt",
      "die letzte Conventional-Zeile gewinnt",
    );
    check(extractCommitMessage("   \n```\n```") === null, "leere Antwort ergibt keine Commit-Message");
    check(
      extractCommitMessage("\u001b[32mdocs: readme\u001b[0m") === "docs: readme",
      "ANSI-Codes werden aus der Commit-Message entfernt",
    );
  }

  // ── Zwischenablage: stdin bleibt Pipe, vollständiger Text, OSC-52-Fallback ──
  {
    const calls: Array<{ command: string; args: string[]; options: Record<string, unknown> }> = [];
    const successSpawn = ((command: string, args: string[], options: Record<string, unknown>) => {
      calls.push({ command, args, options });
      return { status: 0, error: undefined, stdout: "", stderr: "" };
    }) as never;
    const text = "Hallo äöü ß\nZeile 2: const a = 1;";
    check(copyToClipboard(text, { platform: "win32", spawnImpl: successSpawn, isTty: false }), "Kopieren meldet echten Erfolg");
    check(/powershell(\.exe)?$/i.test(calls[0]?.command ?? ""), "Windows kopiert zuerst über PowerShell");
    check(calls[0]?.options.input === text, "Der vollständige Text geht an den Prozess");
    check(
      JSON.stringify(calls[0]?.options.stdio) === JSON.stringify(["pipe", "pipe", "pipe"]),
      "stdin bleibt ausdrücklich eine Pipe (procHook kann nichts auf ignore setzen)",
    );
    const script = Buffer.from(calls[0]?.args.at(-1) ?? "", "base64").toString("utf16le");
    check(script.includes("Set-Clipboard") && script.includes("UTF8"), "PowerShell-Skript setzt UTF-8 und Set-Clipboard");

    // Fehlschlag: OSC 52 als Fallback – nur wenn ein Terminal da ist.
    const osc: string[] = [];
    const failingSpawn = (() => ({ status: 1, error: undefined })) as never;
    check(
      copyToClipboard("ümlaut", {
        platform: "win32",
        spawnImpl: failingSpawn,
        isTty: true,
        writeOsc52: (sequence) => {
          osc.push(sequence);
          return true;
        },
      }),
      "OSC-52-Fallback meldet Erfolg",
    );
    check(
      osc[0] === `\x1b]52;c;${Buffer.from("ümlaut", "utf8").toString("base64")}\x07`,
      "OSC 52 enthält den Text als Base64",
    );
    check(
      !copyToClipboard("x", { platform: "win32", spawnImpl: failingSpawn, isTty: false }),
      "Ohne Terminal und ohne Prozess gibt es einen ehrlichen Fehlerstatus",
    );
    check(
      clipboardCandidates("darwin")[0][0] === "pbcopy" && clipboardCandidates("linux")[0][0] === "wl-copy",
      "macOS und Linux nutzen ihre eigenen Werkzeuge",
    );
    check(osc52Sequence("ä").includes(Buffer.from("ä", "utf8").toString("base64")), "OSC 52 kodiert UTF-8 als Base64");
  }

  // ── Windows-AppData-Sperren (EACCES): Setup und Hardware-Scan crashen nie ──
  {
    const lockedPath = "C:\\Users\\morit\\AppData\\Local\\WindowsApps";
    // Simuliert einen geschützten Ordner, wie ihn Windows 11 auch Administratoren verweigert.
    const eacces = (path: string): never => {
      const error = new Error(`EACCES: permission denied, stat '${path}'`) as NodeJS.ErrnoException;
      error.code = "EACCES";
      throw error;
    };
    check(safeStat(lockedPath, eacces) === null, "safeStat schluckt EACCES und liefert null");
    check(
      safeExists(lockedPath, () => {
        eacces(lockedPath);
        return true;
      }) === false,
      "safeExists meldet bei EACCES sauber false",
    );
    check(safeStatfs(lockedPath, eacces) === null, "safeStatfs schluckt EACCES beim Speicherplatz-Check");

    const env: NodeJS.ProcessEnv = {
      LOCALAPPDATA: "C:\\Users\\morit\\AppData\\Local",
      PATH: "C:\\Windows\\System32",
    };
    check(resolveOllamaBinary("win32", env, eacces) === "ollama", "Ollama-Suche überlebt gesperrte AppData-Ordner");
    check(freeDiskBytes(lockedPath, eacces) === 0, "Speicherplatz-Check überlebt EACCES ohne Absturz");
    check(
      findUvxBinary({
        platform: "win32",
        env: { USERPROFILE: "C:\\Users\\morit", LOCALAPPDATA: "C:\\Users\\morit\\AppData\\Local" },
        onPath: false,
        exists: eacces,
      }) === null,
      "uvx-Suche überlebt gesperrte AppData-Ordner",
    );
  }

  // ── Sessions: crash-sicheres Speichern (Temp-Datei + atomares Umbenennen) ──
  {
    const sessionDir = mkdtempSync(join(tmpdir(), "ok-session-"));
    try {
      const record = createSession({ provider: "ollama", model: "qwen2.5-coder" });
      record.messages = [{ role: "user", content: "Hallo" }];
      record.transcript = ["Hallo"];
      saveSession(record, sessionDir);
      check(
        readdirSync(sessionDir).length === 1 && readdirSync(sessionDir)[0].endsWith(".json"),
        "Session wird als eine fertige JSON gespeichert",
      );
      check(
        readdirSync(sessionDir).every((file) => !file.endsWith(".tmp")),
        "atomares Speichern hinterlässt keine Temp-Datei",
      );
      const loaded = listSessions(sessionDir);
      check(loaded.length === 1 && loaded[0].messages.length === 1, "gespeicherte Session ist wieder lesbar");
      record.title = "Zweiter Stand";
      saveSession(record, sessionDir);
      check(listSessions(sessionDir)[0].title === "Zweiter Stand", "erneutes Speichern ersetzt die Session");
      check(readdirSync(sessionDir).length === 1, "Ersetzen hinterlässt genau eine Datei");
    } finally {
      rmSync(sessionDir, { recursive: true, force: true });
    }
  }

  // ── Denktiefe (/effort): Config, Optimizer, Provider, Engine, Auswahlkarte ──
  {
    // Grundlagen: Standard medium, deutsche Namen und Ziffern.
    check(effortLevel({ provider: "ollama", model: "x", providers: {} }) === "medium", "Denktiefe ist standardmäßig ausgewogen");
    check(effortLevel({ provider: "ollama", model: "x", providers: {}, effort: "max" }) === "max", "Gespeicherte Denktiefe wird gelesen");
    check(parseEffortLevel("gründlich") === "high", "Deutscher Name wird erkannt");
    check(parseEffortLevel("3") === "high", "Ziffer 3 wählt Gründlich");
    check(parseEffortLevel("maximum") === "max", "Maximum wird erkannt");
    check(parseEffortLevel("quatsch") === null, "Unbekannter Wert wird abgelehnt");
    check(effortLabel("max") === "Maximum (max)", "Etikett nennt deutschen Namen und Stufe");
    // Denktiefe hält Thinking konsistent – auch gegen ein altes think:false.
    check(effortThink("high", false, true) === true, "Gründlich aktiviert Think bei Reasoning-Modellen");
    check(effortThink("max", false, true) === true, "Maximum aktiviert Think bei Reasoning-Modellen");
    check(effortThink("low", true, true) === false, "Schnell schaltet Think ab");
    check(effortThink("high", false, false) === false, "Ohne Reasoning bleibt Think unverändert");
    check(effortThink("medium", true, false) === true, "Ausgewogen lässt Think unberührt");

    // Lokaler Optimizer: Thinking-Fähigkeit und Kontextfenster je Stufe.
    check(supportsThinkingModel("qwen3:8b"), "Qwen3 kann denken");
    check(!supportsThinkingModel("qwen2.5-coder:7b"), "Qwen2.5-Coder denkt nicht");
    check(supportsThinkingModel("deepseek-r1:8b"), "DeepSeek-R1 kann denken");
    check(supportsThinkingModel("gpt-oss:20b"), "gpt-oss kann denken");
    check(effortNumCtx(16_384, "low") === 8_192, "Schnell bleibt bei 8k Kontext");
    check(effortNumCtx(16_384, "medium") === 16_384, "Ausgewogen behält den Optimizer-Wert");
    check(effortNumCtx(16_384, "high") === 24_576, "Gründlich erhöht den Kontext");
    check(effortNumCtx(16_384, "max") === 32_768, "Maximum deckelt bei 32k");

    // Cloud-Provider-Optionen.
    const base = { provider: "openai" as const, model: "gpt-5", providers: {} };
    check(reasoningCapableModel("gpt-5") && !reasoningCapableModel("gpt-4o-mini"), "Reasoning-Modelle werden erkannt");
    check(
      JSON.stringify(effortProviderOptions({ ...base, effort: "high" })) === '{"openai":{"reasoningEffort":"high"}}',
      "OpenAI bekommt reasoningEffort high",
    );
    check(
      JSON.stringify(effortProviderOptions({ ...base, effort: "max" })) === '{"openai":{"reasoningEffort":"high"}}',
      "OpenAI deckelt Maximum auf high",
    );
    check(
      effortProviderOptions({ ...base, model: "gpt-4o-mini", effort: "high" }) === undefined,
      "Nicht-Reasoning-Modell bekommt keine Effort-Option",
    );
    check(
      JSON.stringify(effortProviderOptions({ provider: "anthropic", model: "claude-sonnet-4-5", providers: {}, effort: "max" })) ===
        '{"anthropic":{"thinking":{"type":"enabled","budgetTokens":16384}}}',
      "Anthropic Maximum nutzt 16384 Thinking-Budget",
    );
    check(
      JSON.stringify(effortProviderOptions({ provider: "anthropic", model: "claude-sonnet-4-5", providers: {}, effort: "low" })) ===
        '{"anthropic":{"thinking":{"type":"disabled"}}}',
      "Anthropic Schnell deaktiviert Thinking",
    );
    const googleBudgets: Record<string, number> = {};
    for (const level of ["low", "medium", "high", "max"] as const) {
      const options = effortProviderOptions({ provider: "google", model: "gemini-2.5-flash", providers: {}, effort: level });
      googleBudgets[level] = (options?.google as { thinkingConfig: { thinkingBudget: number } }).thinkingConfig.thinkingBudget;
    }
    check(
      googleBudgets.low === 0 && googleBudgets.medium === 4096 && googleBudgets.high === 12288 && googleBudgets.max === 24576,
      "Google-Budget passt zu allen vier Stufen",
    );

    // Ollama-Provider: think und num_ctx wirklich im Request.
    const originalFetch = globalThis.fetch;
    const bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ message: { content: "ok" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    try {
      clearModelOptimizerCache();
      const prompt = [{ role: "user" as const, content: [{ type: "text" as const, text: "hi" }] }];
      const fast = createOllamaChatModel("qwen3:8b", {
        baseURL: "http://127.0.0.1:11434",
        numCtx: 16_384,
        effort: "low",
        think: true,
      });
      await fast.doGenerate({ prompt } as never);
      check(bodies.at(-1)?.think === false, "Schnell erzwingt think=false");
      check((bodies.at(-1)?.options as Record<string, unknown>).num_ctx === 8_192, "Schnell nutzt 8k-Kontext");

      const deep = createOllamaChatModel("qwen3:8b", {
        baseURL: "http://127.0.0.1:11434",
        numCtx: 16_384,
        effort: "max",
      });
      await deep.doGenerate({ prompt } as never);
      check(bodies.at(-1)?.think === true, "Maximum aktiviert Thinking bei Qwen3");
      check((bodies.at(-1)?.options as Record<string, unknown>).num_ctx === 32_768, "Maximum erhöht den Kontext");
      check(
        effectiveOllamaThink("qwen2.5-coder:7b", { effort: "max" }) === undefined,
        "Nicht-Reasoning-Modell bleibt ohne think",
      );
      check(
        effectiveOllamaThink("qwen2.5-coder:7b", { effort: "low", think: true }) === false,
        "Schnell schaltet think auch bei Nicht-Reasoning aus",
      );
    } finally {
      globalThis.fetch = originalFetch;
    }

    // Engine: providerOptions kommen bis zum Modell-Aufruf durch.
    const captured: Array<Record<string, unknown>> = [];
    const effortModel = new MockLanguageModelV4({
      doStream: async (options) => {
        captured.push(options as unknown as Record<string, unknown>);
        return textStream("ok");
      },
    });
    const effortSession = new AgentSession({ model: effortModel, system: "test" });
    await effortSession.runTurn("hallo", {
      providerOptions: { openai: { reasoningEffort: "high" } },
    });
    check(
      JSON.stringify(captured).includes('"reasoningEffort":"high"'),
      "Engine reicht providerOptions an das Modell weiter",
    );

    // Auswahlkarte: Stufen, Markierung und Maus-Hitboxen.
    const menu = createEffortMenu("high", 10, 5);
    check(menu.index === 2, "Auswahlkarte startet auf der aktiven Stufe");
    const menuText = stripAnsi(renderEffortMenu(menu, "high", 100).join("\n"));
    check(
      menuText.includes("DENKTIEFE") && menuText.includes("Gründlich (high)") && menuText.includes("Maximum (max)"),
      "Auswahlkarte zeigt alle Stufen mit deutschen Namen",
    );
    check(menuText.includes("schnellste Reaktion"), "Auswahlkarte erklärt die Stufen in Alltagssprache");
    check(effortMenuHitTest(11, 6, 100, menu) === 0, "Klick auf die erste Stufe trifft");
    check(effortMenuHitTest(11, 8, 100, menu) === 1, "Klick auf die zweite Stufe trifft");
    check(effortMenuHitTest(1, 6, 100, menu) === null, "Klick außerhalb trifft nichts");

    // Sidebar: Denktiefe nur sichtbar, wenn sie vom Standard abweicht.
    const highStats = new SessionStats({ provider: "ollama", model: "qwen3:8b" });
    highStats.setEffort("high");
    const highSidebar = stripAnsi(
      renderSidebarPanel({ stats: highStats, title: "Test", services: [] }, 38, 40).join("\n"),
    );
    check(highSidebar.includes("Denktiefe") && highSidebar.includes("gründlich"), "Sidebar zeigt die abweichende Denktiefe");
    const mediumStats = new SessionStats({ provider: "ollama", model: "qwen3:8b" });
    const mediumSidebar = stripAnsi(
      renderSidebarPanel({ stats: mediumStats, title: "Test", services: [] }, 38, 40).join("\n"),
    );
    check(!mediumSidebar.includes("Denktiefe"), "Sidebar bleibt bei Ausgewogen still");
    // Kein Widerspruch mehr: Maximum + Reasoning-Modell zeigt Think AN,
    // auch wenn die gespeicherte Think-Einstellung noch aus ist.
    const maxStats = new SessionStats({ provider: "ollama", model: "qwen3:8b" });
    maxStats.setThink(false);
    maxStats.setEffort("max");
    const maxSidebar = stripAnsi(
      renderSidebarPanel({ stats: maxStats, title: "Test", services: [] }, 38, 40).join("\n"),
    );
    check(/Think\s+AN/.test(maxSidebar), "Sidebar zeigt bei Maximum kein widersprüchliches Think AUS");
    check(maxSidebar.includes("maximum"), "Sidebar zeigt weiterhin die Denktiefe Maximum");
    const lowStats = new SessionStats({ provider: "ollama", model: "qwen3:8b" });
    lowStats.setThink(true);
    lowStats.setEffort("low");
    const lowSidebar = stripAnsi(
      renderSidebarPanel({ stats: lowStats, title: "Test", services: [] }, 38, 40).join("\n"),
    );
    check(/Think\s+AUS/.test(lowSidebar), "Schnell zeigt Think AUS, auch wenn es vorher an war");
  }

  console.log(`\n✓ ${checks} Checks bestanden`);
} finally {
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
  rmSync(standalone, { recursive: true, force: true });
}
