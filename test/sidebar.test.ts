import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import childProcess from "node:child_process";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import chalk from "chalk";
import {
  ConfigError,
  DEFAULT_MODELS,
  groqFallbackModels,
  isChatCapableModel,
  isFreeOpenCodeModel as isFreeFromConfig,
  opencodeApiKeyFor,
  PROVIDERS,
  resolveModel,
  type CkConfig,
} from "../src/agent/config.js";
import { compressMessages, estimateMessageTokens } from "../src/agent/compress.js";
import { parsePullLine } from "../src/agent/ollama.js";
import { collectAutoContext, expandMentions, matchMention } from "../src/agent/smartContext.js";
import {
  addMemory,
  DEFAULT_SOUL,
  ensureGlobalMemory,
  ensureGlobalSoul,
  globalMemoryPath,
  globalSoulPath,
  loadSouls,
  memoryEntries,
  parseMemoryEntries,
  projectMemoryPath,
  removeMemory,
} from "../src/agent/context.js";
import { renderMemoryBox } from "../src/tui/memoryView.js";
import { baseSystemPrompt } from "../src/agent/system.js";
import { renderSoulBox } from "../src/tui/soulView.js";
import { parseLooseJson, repairJsonToolCall } from "../src/agent/toolRepair.js";
import { createSession, deleteSession, listSessions, loadSession, saveSession, titleFromMessage } from "../src/session/store.js";
import { padAnsi, sliceAnsi, stripAnsi, truncateAnsi, visibleWidth, wrapAnsi } from "../src/tui/ansi.js";
import { renderBox } from "../src/tui/box.js";
import { mentionCompletion, slashCompletion, suggestFollowUp } from "../src/tui/completion.js";
import {
  connectFieldValue,
  createConnectState,
  handleConnectKey,
  renderConnectModal,
} from "../src/tui/connectModal.js";
import {
  extendSelection,
  lineEnd,
  lineStart,
  nextWordBoundary,
  previousWordBoundary,
  verticalTarget,
  visualCursor,
  visualLines,
  visualVerticalTarget,
} from "../src/tui/editor.js";
import {
  CLOUD_OFFERS,
  cloudRowsFor,
  createHubState,
  CURATED_OLLAMA_MODELS,
  formatBytes,
  hubEntries,
  progressBar,
  renderModelHub,
} from "../src/tui/modelHub.js";
import {
  GOOGLE_FREE_MODELS,
  googleFreeModels,
  groqFreeModels,
  openRouterFreeModels,
  parseModelEntries,
  parseModelIds,
  providerEnvKeys,
  providerPreset,
} from "../src/agent/providerPresets.js";
import {
  isFreeOpenCodeModel,
  normalizeOpenCodeBaseURL,
  openCodeModelEntries,
  parseOpenCodeModelsOutput,
  parseOpenCodeSources,
  prettyModelName,
} from "../src/tui/opencodeImport.js";
import {
  filterPaletteActions,
  PALETTE_ACTIONS,
  PRIMARY_PALETTE_VALUES,
  renderPaletteBox,
} from "../src/tui/palette.js";
import { Screen, diffFrame } from "../src/tui/screen.js";
import {
  contextBar,
  contextLimit,
  estimateCostEur,
  formatClock,
  formatDuration,
  formatEur,
  formatTokens,
  isFreeModel,
  modelPrice,
  progressBar as stepBar,
  sparkline,
  SessionStats,
} from "../src/tui/stats.js";
import { renderSidebarPanel, renderStatsReport, SIDEBAR_WIDTH } from "../src/tui/sidebar.js";
import { isTabBarRow, renderTabBar, tabHitAt, TAB_BAR_HEIGHT } from "../src/tui/tabs.js";
import { installTerminalGuards, readTerminalSize, restoreTerminal, Terminal } from "../src/tui/term.js";
import { applyTheme } from "../src/ui/themes.js";
import { backgroundShellError, isShellCommand, resolveOnPath } from "../src/lib/proc.js";
import { clearClipboardCache, readClipboardCached } from "../src/media/clipboard.js";
import { installProcessHook, uninstallProcessHook } from "../src/lib/procHook.js";
import { applyAskHit, createAskState, formatAskResult, handleAskKey, renderAskPanel, skipAsk } from "../src/tui/askView.js";
import { bestLocalModel, createOnboardingState, handleOnboardingKey, onboardingHitAt, renderOnboarding, selectedTone } from "../src/tui/onboarding.js";
import { moveSlashIndex, renderSlashMenu, slashMenuItems } from "../src/tui/slashMenu.js";

let checks = 0;
function check(condition: boolean, label: string): void {
  assert.ok(condition, label);
  checks++;
}

// 1) Kästchen: jede Zeile hat exakt die gewünschte Breite – auch mit Emoji-Titel.
{
  const lines = renderBox("ZEIT & SPEED", ["Zeit  00:12", "Speed 42 tok/s"], 38);
  check(lines[0].startsWith("╭─"), "Box beginnt oben links");
  check(lines.at(-1)?.startsWith("╰"), "Box endet unten links");
  check(lines.every((line) => visibleWidth(line) === 38), "Box-Zeilen sind exakt 38 Spalten breit");
}

// 2) Sidebar-Panel: Sektionen, feine Linien, exakte Breite.
{
  const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
  const lines = renderSidebarPanel(
    {
      stats,
      title: "Mein Chat",
      services: [
        { name: "Ollama", ok: true, detail: "Connected" },
        { name: "Ripgrep", ok: false, detail: "Fallback aktiv" },
      ],
    },
    SIDEBAR_WIDTH,
  );
  const text = lines.join("\n");
  check(text.includes("KONTEXT"), "Panel hat eine Kontext-Sektion");
  check(text.includes("Kosten") && text.includes("0,00 €"), "Panel zeigt die Kosten in Euro unter den Tokens");
  check(text.includes("SPEED"), "Panel hat eine Speed-Sektion");
  check(text.includes("DIENSTE"), "Panel hat eine Dienste-Sektion");
  check(text.includes("Mein Chat"), "Panel zeigt den Session-Titel");
  check(text.includes("Ollama"), "Panel zeigt Dienste");
  check(text.includes("● Ripgrep"), "Panel zeigt rote Punkte für Offline-Dienste");
  check(lines.every((line) => visibleWidth(line) === SIDEBAR_WIDTH), "Panel-Zeilen sind exakt 38 breit");

  // Fortschrittsbalken erscheint nur während eines laufenden Turns mit Steps.
  check(!text.includes("FORTSCHRITT"), "Ohne laufenden Turn kein Fortschritts-Block");
  stats.beginTurn(15);
  stats.noteStep(3);
  stats.noteToolStart("writeFile");
  const progressText = renderSidebarPanel(
    { stats, title: "Mein Chat", services: [] },
    SIDEBAR_WIDTH,
  ).join("\n");
  check(progressText.includes("FORTSCHRITT"), "Laufender Turn zeigt den Fortschritts-Block");
  check(progressText.includes("3/15"), "Fortschritt zeigt Step und Budget");
  check(progressText.includes("writeFile"), "Fortschritt zeigt das laufende Tool");
  stats.endTurn();
  const afterText = renderSidebarPanel({ stats, title: "Mein Chat", services: [] }, SIDEBAR_WIDTH).join("\n");
  check(!afterText.includes("FORTSCHRITT"), "Nach dem Turn verschwindet der Fortschritt wieder");
}

// 2b) Fortschritt: Live-Sekunden und Bestätigungs-Hinweis.
{
  let now = 0;
  const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" }, () => now);
  stats.beginTurn(15);
  stats.noteStep(1);
  stats.noteToolStart("runCommand");
  now = 4000;
  const toolText = renderSidebarPanel({ stats, title: "Chat", services: [] }, SIDEBAR_WIDTH).join("\n");
  check(toolText.includes("runCommand") && toolText.includes("4s"), "Fortschritt zeigt die Sekunden des laufenden Tools");
  check(toolText.includes("Esc zum Abbrechen"), "Fortschritt nennt den Abbruch-Hinweis");
  stats.noteConfirmWait("runCommand");
  const confirmText = renderSidebarPanel({ stats, title: "Chat", services: [] }, SIDEBAR_WIDTH).join("\n");
  check(confirmText.includes("Wartet auf Bestätigung (J/N)"), "Bestätigung wird in der Sidebar hervorgehoben");
  check(stats.liveStatus() === "Wartet auf Bestätigung (J/N)", "Status zeigt die wartende Bestätigung");
  stats.noteConfirmDone();
  stats.noteToolEnd();
  stats.endTurn();
  const doneText = renderSidebarPanel({ stats, title: "Chat", services: [] }, SIDEBAR_WIDTH).join("\n");
  check(!doneText.includes("Wartet auf Bestätigung"), "Nach der Bestätigung verschwindet der Hinweis");
}

// 3) Kontext-Balken & Sparkline.
{
  check(contextBar(0, 10) === "▫▫▫▫▫▫▫▫▫▫", "Balken 0%");
  check(contextBar(50, 10) === "▪▪▪▪▪▫▫▫▫▫", "Balken 50%");
  check(contextBar(150, 10) === "▪▪▪▪▪▪▪▪▪▪", "Balken clamped bei >100%");

  check(stepBar(0, 10, 10) === "▱▱▱▱▱▱▱▱▱▱", "Step-Balken startet leer");
  check(stepBar(5, 10, 10) === "▰▰▰▰▰▱▱▱▱▱", "Step-Balken halb gefüllt");
  check(stepBar(20, 10, 4) === "▰▰▰▰", "Step-Balken clamped bei Überlauf");
  check(stepBar(3, 0, 4) === "▱▱▱▱", "Step-Balken ohne Budget bleibt leer");

  check(sparkline([], 10) === "", "Leere Sparkline bleibt leer");
  const spark = sparkline([2, 4, 8, 16], 10);
  check(spark.length === 4, "Sparkline zeigt alle Werte");
  check([...spark].every((char) => "▁▂▃▄▅▆▇█".includes(char)), "Sparkline nutzt Block-Glyphen");
  check(spark[0] === "▁" && spark.at(-1) === "█", "Sparkline skaliert min/max");
  check(sparkline([1, 2, 3, 4, 5, 6], 3).length === 3, "Sparkline respektiert die Breite");
}

// 4) Kontextlimits, Preise, Formatierung.
{
  check(contextLimit("ollama", "qwen2.5-coder") === 32_768, "Ollama-Kontext 32k");
  check(contextLimit("anthropic", "claude-sonnet-4-5") === 200_000, "Claude-Kontext 200k");
  check(contextLimit("google", "gemini-2.5-pro") === 1_048_576, "Gemini-Kontext 1M");
  check(contextLimit("ollama", "custom-128k") === 131_072, "Explizites 128k wird erkannt");
  check(modelPrice("ollama", "irgendwas").input === 0, "Ollama ist kostenlos");
  check(isFreeModel("groq", "openai/gpt-oss-120b"), "Groq-Free-Tier kostet nichts");
  check(isFreeModel("openrouter", "openrouter/free"), "openrouter/free kostet nichts");
  check(!isFreeModel("openai", "gpt-4o"), "OpenAI-Modelle sind kostenpflichtig");
  check(modelPrice("openai", "gpt-4o-mini").input === 0.15, "Gepflegte Preisliste kennt GPT-4o mini");
  check(formatEur(0) === "0,00 €" && formatEur(0.004) === "< 0,01 €", "Kleinste Beträge sauber formatiert");
  check(formatEur(0.144) === "0,14 €", "Euro mit Komma und zwei Nachkommastellen");
  const priced = estimateCostEur(modelPrice("openai", "gpt-4o-mini"), { input: 1_000_000, output: 1_000_000 });
  check(Math.abs(priced - 0.69) < 0.0001, "Kosten rechnen Preis mal Tokens mal EUR-Faktor");
  check(formatTokens(8200) === "8.2k", "Tokens kompakt");
  check(formatDuration(65_000) === "01:05", "Dauer als mm:ss");
  check(formatClock(754_000) === "12:34", "Stoppuhr mm:ss");
}

// 5) Live-Statistik mit gefälschter Uhr.
{
  let now = 0;
  const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" }, () => now);
  stats.beginTurn();
  now = 1000;
  stats.noteText("Hallo");
  check(stats.ttftMs() === 1000, "TTFT misst den ersten Token");
  now = 3000;
  stats.noteText(" Welt");
  stats.noteUsage({ inputTokens: 1000, outputTokens: 40 });
  check(Math.round(stats.liveTokensPerSecond() ?? 0) === 20, "tok/s live = 40 Tokens in 2s");
  check(stats.contextTokens === 1040, "Kontext = Prompt + Ausgabe");
  check(stats.recentSpeeds.length > 0, "Sparkline-Samples werden gesammelt");
  now = 3000;
  stats.endTurn();
  check(stats.turns === 1, "Turn gezählt");
  check(stats.costLabel() === "0,00 €", "Ollama-Kosten sind 0,00 €");
  stats.reset();
  check(stats.turns === 0 && stats.contextTokens === 0, "reset nullt die Session");

  // Bezahltes Modell: Kosten in Euro aus Input, Cache und Output.
  const paid = new SessionStats({ provider: "openai", model: "gpt-4o-mini" }, () => 0);
  paid.beginTurn();
  paid.noteUsage({ inputTokens: 1_000_000, outputTokens: 1_000_000, cachedInputTokens: 0 });
  paid.endTurn();
  check(paid.costLabel() === "0,69 €", "Bezahlte Tokens ergeben Euro-Kosten");

  const cachedStats = new SessionStats({ provider: "openai", model: "gpt-4o-mini" }, () => 0);
  cachedStats.beginTurn();
  cachedStats.noteUsage({ inputTokens: 1_000_000, outputTokens: 1_000_000, cachedInputTokens: 1_000_000 });
  cachedStats.endTurn();
  check(cachedStats.sessionCachedInputTokens === 1_000_000, "Gecachte Input-Tokens werden gezählt");
  check(cachedStats.costEur() < paid.costEur(), "Cache-Tokens sind günstiger als frischer Input");

  // Gespeicherte Kosten bleiben beim Laden erhalten.
  const loaded = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" }, () => 0);
  loaded.restore({ turns: 2, inputTokens: 100, outputTokens: 50, toolCalls: 1, costEur: 0.5 });
  check(loaded.costLabel() === "0,50 €", "Kosten aus der Session werden wiederhergestellt");
}

// 6) ANSI-Helfer.
{
  const wrapped = wrapAnsi(chalk.red("abcdefghij"), 4);
  check(wrapped.length === 3, "Umbrechen ergibt drei Zeilen");
  check(wrapped.every((line) => visibleWidth(line) <= 4), "Umbrochene Zeilen passen in die Breite");
  check(truncateAnsi(chalk.green("abcdef"), 3).endsWith("\x1b[0m"), "Gekürzter Text bekommt einen Reset");
  check(visibleWidth(padAnsi("abc", 10)) === 10, "Auffüllen auf Wunschbreite");
  check(stripAnsi(chalk.red("x")).trim() === "x", "stripAnsi entfernt Codes");

  const level = chalk.level;
  chalk.level = 3;
  const sliced = sliceAnsi(`${chalk.red("aa")}${chalk.blue("bb")}${chalk.green("cc")}`, 2, 5);
  check(stripAnsi(sliced) === "bbc", "sliceAnsi schneidet exakt auf sichtbare Spalten");
  check(sliced.includes("\x1b[34m"), "sliceAnsi behält SGR-Wechsel innerhalb des Ausschnitts");
  chalk.level = level;
}

// 7) Screen-Layout: Left-Bar, Sidebar ab 100 Spalten, Footer, Eingabe-Card.
{
  const fakeTerm = (columns: number, rows: number) =>
    ({ size: () => ({ columns, rows }), takeResized: () => false }) as unknown as Terminal;

  const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
  const wide = new Screen(fakeTerm(120, 30), stats, { title: "Test-Chat", branch: "main", folder: "C:\\demo", sidebar: true });
  wide.write("Hallo Welt\nZweite Zeile");
  const wideFrame = wide.compose();
  const wideText = wideFrame.join("\n");
  check(wideFrame.length === 30, "Vollbild nutzt alle Zeilen");
  check(visibleWidth(wideFrame[29]) === 120, "Unterste Zeile wird voll breit gerendert");
  const tiny = new Screen(fakeTerm(80, 8), stats, { title: "Winzig", folder: "C:\\demo" });
  const tinyFrame = tiny.compose();
  check(tinyFrame.length === 8, "Kleines Terminal bekommt exakt rows Zeilen statt mehr");
  check(tinyFrame.every((line) => visibleWidth(line) === 80), "Jede Zeile füllt die volle Breite");
  check(wideText.includes("Test-Chat"), "Top-Bar zeigt den Session-Titel");
  check(wideText.includes("⎇ main"), "Top-Bar zeigt den Branch");
  check(wideText.includes("KONTEXT") && wideText.includes("SPEED") && wideText.includes("DIENSTE"), "Sidebar ab 100 Spalten");
  check(wideText.includes("Ctrl+P"), "Footer zeigt die Palette");
  check(wideText.includes("Zweite Zeile"), "Log-Inhalt wird gerendert");

  const leftWidth = 120 - SIDEBAR_WIDTH - 1;
  const separatorRows = wideFrame.filter((row) => stripAnsi(row)[leftWidth] === "│").length;
  check(separatorRows >= 25, "Feine Trennlinie läuft durch die meisten Zeilen");
  check(wideFrame.every((line) => visibleWidth(line) <= 120), "Keine Zeile ist breiter als das Terminal");

  const narrow = new Screen(fakeTerm(80, 24), stats, { title: "Schmal", branch: null, folder: "C:\\demo", sidebar: true });
  narrow.write("Hallo Welt");
  const narrowText = narrow.compose().join("\n");
  check(!narrowText.includes("DIENSTE"), "Unter 100 Spalten keine Sidebar");
  check(narrowText.includes("kein Repo"), "Ohne Branch steht 'kein Repo'");
  check(narrowText.includes("Ctrl+P"), "Footer bleibt schmal erhalten");

  // Mehrzeilige Eingabe-Card mit Akzentlinie.
  const inputScreen = new Screen(fakeTerm(100, 24), stats, { title: "Eingabe", branch: "main", folder: "C:\\demo" });
  inputScreen.setInput("erste Zeile\nzweite Zeile", 20);
  inputScreen.setInputHint("@ src/x.ts · ~1k tok");
  const inputText = stripAnsi(inputScreen.compose().join("\n"));
  check(inputText.includes("erste Zeile") && inputText.includes("zweite Zeile"), "Mehrzeilige Eingabe wird gezeigt");
  check(inputText.includes("@ src/x.ts"), "Mention-Hinweis erscheint");
  const cardRows = inputText.split("\n").filter((row) => row.includes("erste Zeile") || row.includes("zweite Zeile"));
  check(cardRows.every((row) => row.includes("┃")), "Eingabe-Card hat die Akzentlinie");
}

// 7b) User-Karten: volle Panelbreite, dunkler Grund, Padding oben/unten, 1 Spalte Innenabstand.
{
  const fakeTerm = (columns: number, rows: number) =>
    ({ size: () => ({ columns, rows }), takeResized: () => false }) as unknown as Terminal;
  const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
  const screen = new Screen(fakeTerm(80, 20), stats, { title: "Karte" });
  screen.writeCard("kurz");
  const frame = screen.compose();
  const rows = frame.map((line) => stripAnsi(line));
  const cardIndex = rows.findIndex((row) => row.includes("kurz"));
  check(cardIndex > 0, "User-Karte erscheint im Log");
  check(rows[cardIndex].startsWith("┃ kurz"), "User-Karte hat Gold-Kante und 1 Leerzeichen Abstand");
  check(rows[cardIndex].length === 80, "User-Karte geht über die volle Panelbreite");
  check(rows[cardIndex - 1].replace(/┃/g, "").trim() === "", "Padding-Zeile über der Karte");
  check(rows[cardIndex + 1].replace(/┃/g, "").trim() === "", "Padding-Zeile unter der Karte");
  check(frame.every((line) => visibleWidth(line) === 80), "Karten halten die Terminalbreite exakt");

  const placeholderIndex = rows.findIndex((row) => row.includes("Frage, Aufgabe"));
  check(placeholderIndex > 0 && rows[placeholderIndex - 1].startsWith("┃"), "Eingabe-Card hat Padding oben");
  check(rows[placeholderIndex + 1].startsWith("┃"), "Eingabe-Card hat Padding unten");

  // Footer: Markieren-Umschalter (standardmäßig AUS) statt sperrendem Auswahl-Modus.
  check(
    !rows.some((row) => row.includes("Auswahl:")),
    "Footer hat keinen sperrenden Auswahl-Modus",
  );
  const footerRow = rows.findIndex((row) => row.includes("[Markieren: AUS]"));
  check(footerRow > 0, "Footer zeigt den Markieren-Umschalter (AUS)");
  const toggleX = rows[footerRow].indexOf("[Markieren: AUS]") + 1;
  check(screen.selectAt(toggleX, footerRow), "Markieren-Umschalter ist klickbar");
  screen.setChatSelectMode(true);
  check(
    screen.compose().map((line) => stripAnsi(line)).some((row) => row.includes("[Markieren: AN]")),
    "Umschalter zeigt AN, wenn der Modus aktiv ist",
  );
}

// 7b2) Mode-Pill: Build/Plan sichtbar und klickbar.
{
  const fakeTerm = (columns: number, rows: number) =>
    ({ size: () => ({ columns, rows }), takeResized: () => false }) as unknown as Terminal;
  const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
  const screen = new Screen(fakeTerm(80, 24), stats, { title: "Mode" });
  screen.writeLine("Hallo");
  const buildRows = screen.compose().map((line) => stripAnsi(line));
  const buildRow = buildRows.findIndex((row) => row.includes("Build Mode"));
  check(buildRow > 0, "Eingabezeile zeigt ▸ Build Mode");
  check(screen.modeAt(buildRows[buildRow].indexOf("Build Mode"), buildRow), "Build-Mode-Pill ist klickbar");
  screen.setAgentMode("plan");
  const planRows = screen.compose().map((line) => stripAnsi(line));
  const planRow = planRows.findIndex((row) => row.includes("Plan Mode"));
  check(planRow > 0, "Pill wechselt auf ▸ Plan Mode");
  check(screen.modeAt(planRows[planRow].indexOf("Plan Mode"), planRow), "Plan-Mode-Pill ist klickbar");
  check(!screen.modeAt(0, planRow), "Neben dem Pill trifft nichts");
}

// 7b3) Streaming-Hinweis: bei Platzmangel ganze Segmente weglassen statt mitten im Wort kürzen.
{
  const fakeTerm = (columns: number, rowCount: number) =>
    ({ size: () => ({ columns, rows: rowCount }), takeResized: () => false }) as unknown as Terminal;
  const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
  const hintAt = (columns: number): string => {
    const screen = new Screen(fakeTerm(columns, 24), stats, { title: "Busy", folder: "C:\\demo" });
    screen.writeLine("Hallo");
    screen.setBusy(true);
    const rows = screen.compose().map((line) => stripAnsi(line));
    return rows.find((row) => row.includes("openKot arbeitet")) ?? "";
  };
  const wide = hintAt(120);
  check(wide.includes("Esc/Ctrl+C bricht ab"), "Breiter Hinweis zeigt den vollen Abbruch-Hinweis");
  const medium = hintAt(60);
  check(medium.includes("openKot arbeitet"), "Hinweis bleibt bei mittlerer Breite lesbar");
  check(medium.includes("Esc bricht ab") && !medium.includes("Esc/Ctrl+C bric"), "Esc-Hinweis wird kompakt statt halb abgeschnitten");
  const narrow = hintAt(30);
  check(narrow.includes("openKot arbeitet…"), "Schmaler Hinweis zeigt das kurze Ende sauber");
  check(!narrow.includes("Esc"), "Ohne Platz fällt der Esc-Hinweis ganz weg statt halb zu erscheinen");
}

// 7c) Overlay: schwebt zentriert über dem Layout; Modals sind blickdicht.
{
  const fakeTerm = (columns: number, rows: number) =>
    ({ size: () => ({ columns, rows }), takeResized: () => false }) as unknown as Terminal;
  const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
  const screen = new Screen(fakeTerm(100, 24), stats, { title: "Overlay" });
  screen.write("bleibt sichtbar");
  check(!screen.overlayOpen, "Ohne Aufruf ist kein Overlay offen");
  screen.setOverlay(() => ["╭─ TEST ─╮", "│ hallo │", "╰───────╯"]);
  const frame = screen.compose();
  const text = frame.map((line) => stripAnsi(line)).join("\n");
  check(screen.overlayOpen, "Overlay ist offen");
  check(text.includes("hallo"), "Overlay wird gerendert");
  check(!text.includes("bleibt sichtbar"), "Modals maskieren den Hintergrund blickdicht");
  check(frame.every((line) => visibleWidth(line) === 100), "Overlay hält die Terminalbreite exakt");
  const overlayRow = frame.findIndex((line) => stripAnsi(line).includes("hallo"));
  check(stripAnsi(frame[overlayRow]).indexOf("hallo") > 30, "Overlay sitzt horizontal zentriert");
  screen.setOverlay(null);
  check(!screen.overlayOpen, "Overlay lässt sich schließen");

  // Explizit transparent (kleine Menüs): Hintergrund bleibt sichtbar.
  screen.setOverlay(() => ["MENU"], null, { background: null });
  const transparentText = screen.compose().map((line) => stripAnsi(line)).join("\n");
  check(transparentText.includes("bleibt sichtbar"), "background:null lässt den Hintergrund stehen");
  screen.setOverlay(null);

  // Regression: Overlay über dem zentrierten Startscreen – Rahmen bleibt heil.
  const empty = new Screen(fakeTerm(100, 24), stats, { title: "Leer" });
  empty.setOverlay((width) => renderPaletteBox({ query: "", selected: 0, width }));
  const emptyRows = empty.compose().map((line) => stripAnsi(line));
  const boxStart = emptyRows.findIndex((row) => row.includes("›"));
  const boxEnd = emptyRows.findIndex((row, index) => index > boxStart && row.includes("esc schließen"));
  check(boxStart > 0 && boxEnd > boxStart, "Overlay-Palette ist auf dem Startscreen vollständig");
  check(emptyRows[boxStart].indexOf("›") === 17, "Overlay beginnt exakt zentriert (Panel ab Spalte 16)");
  check(emptyRows[boxStart].indexOf("esc") === 80, "Overlay endet exakt zentriert (rechte Kante Spalte 84)");
  check(
    emptyRows.every((row) => visibleWidth(row) === 100),
    "Overlay hält die Terminalbreite exakt",
  );
}

// 7d0) Tab-Titel: OSC-Sequenz bei jedem Redraw, folgt dem Session-Titel.
{
  const fakeTerm = (columns: number, rows: number) =>
    ({ size: () => ({ columns, rows }), takeResized: () => false }) as unknown as Terminal;
  const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
  const screen = new Screen(fakeTerm(80, 20), stats, { title: "Mein Chat" });
  const written: string[] = [];
  const originalWrite = process.stdout.write.bind(process.stdout);
  (process.stdout as unknown as { write: unknown }).write = (chunk: unknown) => {
    written.push(String(chunk));
    return true;
  };
  try {
    screen.renderNow();
    screen.renderNow();
    screen.setTitle("Neuer Titel");
    screen.renderNow();
  } finally {
    (process.stdout as unknown as { write: typeof originalWrite }).write = originalWrite;
  }
  const output = written.join("");
  check(output.includes("\x1b]0;oK | Mein Chat\x07"), "Tab-Titel enthält oK und den Chat-Titel");
  check(
    (output.match(/\x1b\]0;oK \| Mein Chat\x07/g) ?? []).length === 1,
    "Titel wird nur einmal geschrieben, solange er sich nicht ändert",
  );
  check(output.includes("\x1b]0;oK | Neuer Titel\x07"), "Titel folgt dem Session-Wechsel");
  check(
    written.every((chunk) => chunk.startsWith("\x1b[?2026h") && chunk.endsWith("\x1b[?2026l")),
    "Jeder Frame ist ein einzelner synchronisierter Write",
  );
  check(written.length === 3, "Jeder Redraw schreibt einen vollständigen Frame (kein Teil-Write)");
  check(
    written.every((chunk) => chunk.includes("\x1b[H") && chunk.includes("\x1b[20;1H")),
    "Jeder Frame adressiert absolut von Zeile 1 bis zur untersten Zeile",
  );
  check(written.every((chunk) => !chunk.includes("\n")), "Kein Frame enthält einen Zeilenumbruch");
}

// 7d) Command-Palette: Filter, Auswahl-Highlight und exakte Boxbreite.
{
  check(
    filterPaletteActions("").length === PRIMARY_PALETTE_VALUES.length &&
      filterPaletteActions("").length <= 6,
    "Leere Query zeigt nur die Hauptpunkte",
  );
  check(filterPaletteActions("commit").length >= 1, "Tippen zeigt die restlichen Befehle");
  const filtered = filterPaletteActions("commit");
  check(filtered.some((action) => action.value === "commit"), "Query findet den Commit-Befehl");
  check(filtered.some((action) => action.value === "pr"), "Query findet Commit, Push & PR");
  check(filterPaletteActions("pr").some((action) => action.value === "pr"), "PR ist in der Palette");
  check(filterPaletteActions("neuer").some((action) => action.value === "new"), "Filter greift auf das Label");
  check(filterPaletteActions("zzz").length === 0, "Unbekannte Query bleibt leer");

  const lines = renderPaletteBox({ query: "co", selected: 1, width: 120 });
  check(lines[0].includes("›"), "Palette-Kopf zeigt die Filterzeile");
  check(lines.some((line) => line.includes("▌")), "Ausgewählte Zeile hat den Amber-Marker");
  check(lines.every((line) => visibleWidth(line) === 68), "Palette-Zeilen sind exakt 68 breit");
  const text = stripAnsi(lines.join("\n"));
  check(text.includes("Commit erstellen"), "Palette zeigt den gefilterten Treffer");
  check(text.includes("co▏"), "Query-Zeile zeigt Text und Cursor");
  check(!text.includes("Session laden"), "Nicht passende Befehle werden ausgeblendet");

  const empty = stripAnsi(renderPaletteBox({ query: "zzz", selected: 0, width: 120 }).join("\n"));
  check(empty.includes("keine Treffer"), "Leere Trefferliste hat einen Hinweis");
  check(filterPaletteActions("soul").some((action) => action.value === "soul"), "SOUL.md ist in der Palette");
  check(filterPaletteActions("memory").some((action) => action.value === "memory"), "MEMORY.md ist in der Palette");
}

// 7e) Model-Hub: Kataloge, Download-Fortschritt & Rendering.
{
  check(formatBytes(0) === "0 MB", "0 Bytes bleiben lesbar");
  check(formatBytes(4.7 * 1024 ** 3).startsWith("4.7 GB"), "GB werden mit einer Dezimalstelle gezeigt");
  check(formatBytes(512 * 1024 ** 2) === "512 MB", "MB ohne Dezimalstellen");
  check(progressBar(0, 10) === "▱▱▱▱▱▱▱▱▱▱", "Balken bei 0%");
  check(progressBar(50, 10) === "▰▰▰▰▰▱▱▱▱▱", "Balken bei 50%");
  check(progressBar(100, 10) === "▰▰▰▰▰▰▰▰▰▰", "Balken bei 100%");
  check(progressBar(150, 10) === progressBar(100, 10), "Balken wird bei 100% gedeckelt");

  const pullLine = parsePullLine('{"status":"pulling 8a2c","total":1000,"completed":250}');
  check(pullLine?.status === "pulling 8a2c" && pullLine.completed === 250 && pullLine.total === 1000, "Pull-Zeile wird geparst");
  check(parsePullLine('{"error":"model not found"}')?.error === "model not found", "Fehlerzeilen werden erkannt");
  check(parsePullLine("kein json") === null && parsePullLine("") === null, "Müll bleibt null");

  const config = {
    provider: "ollama",
    model: "qwen2.5-coder:7b",
    providers: { openai: { apiKey: "test-key" } },
  } as CkConfig;
  const state = createHubState("local", { provider: "ollama", model: "qwen2.5-coder:7b" });
  state.installed = [
    { name: "qwen2.5-coder:7b", size: 4.7 * 1024 ** 3 },
    { name: "llama3.2", size: 2 * 1024 ** 3 },
  ];
  state.installedStatus = "ready";
  const localEntries = hubEntries(state, config);
  check(localEntries.some((entry) => entry.kind === "installed" && entry.active), "Aktives lokales Modell ist markiert");
  check(
    localEntries.filter((entry) => entry.kind === "download").length === CURATED_OLLAMA_MODELS.length,
    "Alle kuratierten Modelle erscheinen",
  );
  check(localEntries.some((entry) => entry.badge === "FREE · Lokal"), "Lokale Downloads tragen das FREE-Badge");
  check(localEntries.every((entry) => entry.kind !== "cloud"), "Lokaler Tab mischt keine Cloud-Angebote unter");

  state.pull = {
    model: "qwen3.5:9b",
    status: "pulling manifest",
    percent: 42,
    completed: 2 * 1024 ** 3,
    total: 4.7 * 1024 ** 3,
  };
  const localBox = renderModelHub(state, 120, config);
  const localText = stripAnsi(localBox.join("\n"));
  check(localText.includes("MODEL-HUB"), "Hub-Box hat einen Titel");
  check(localText.includes("INSTALLIERT") && localText.includes("DOWNLOAD"), "Lokaler Tab zeigt beide Sektionen");
  check(localText.includes("42%") && localText.includes("▰"), "Download-Fortschritt wird gerendert");
  check(localText.includes("2.0 GB / 4.7 GB"), "Fortschritt zeigt MB/GB-Angaben");
  check(localBox.every((line) => visibleWidth(line) === 86), "Hub-Zeilen sind exakt 86 breit");
  check(localText.includes("↑↓ wählen"), "Footer erklärt die Tasten");

  state.tab = "cloud";
  state.index = 0;
  state.pull = null;
  state.opencode = {
    status: "ready",
    models: [
      { model: "subq-savant-1.4-free", label: "SubQ Savant 1.4", free: true },
      { model: "big-pickle", label: "Big Pickle", free: true },
    ],
    tokenAvailable: true,
    baseURL: "https://opencode.ai/zen/v1",
  };
  const cloudText = stripAnsi(renderModelHub(state, 120, config).join("\n"));
  check(cloudText.includes("OPENCODE · 1-KLICK VERBINDEN"), "Cloud-Tab zeigt den OpenCode-Import ganz oben");
  check(cloudText.includes("SubQ Savant 1.4"), "Erkannte OpenCode-Modelle werden gelistet");
  check(cloudText.includes("FREE"), "OpenCode-Free-Modelle tragen ein FREE-Tag");
  check(!cloudText.includes("regulär ~5–15") && !cloudText.includes("0,00 €"), "Kein Preis-Spam unter jedem OpenCode-Modell");
  const subqRow = stripAnsi(renderModelHub(state, 120, config).join("\n"))
    .split("\n")
    .find((line) => line.includes("SubQ Savant 1.4"))!;
  check(subqRow.includes("FREE") && subqRow.includes("subq-savant-1.4-free"), "FREE-Tag steht neben Name und Modell-ID");
  check(cloudText.includes("✓ Key · 1-Klick"), "Vorhandener Token wird als verbunden markiert");
  check(cloudText.includes("OPENAI") && cloudText.includes("ANTHROPIC"), "Weitere Provider sind gelistet");
  check(CLOUD_OFFERS.some((offer) => offer.provider === "opencode"), "OpenCode ist im Cloud-Katalog");
  check(
    hubEntries(state, config).find((entry) => entry.kind === "opencode")?.model === "subq-savant-1.4-free",
    "OpenCode-Einträge sind per Enter aktivierbar",
  );

  // Viewport: bei kleiner Terminalhöhe wird um die Auswahl gefenstert.
  state.viewport = 16;
  const windowed = renderModelHub(state, 120, config);
  const windowedText = stripAnsi(windowed.join("\n"));
  check(windowed.length <= 16, "Hub bleibt in der Terminalhöhe");
  check(windowedText.includes("OPENCODE") && windowedText.includes("↓"), "Fenster zeigt Auswahl-Kontext und Mehr-Hinweis");
}

// 7f) Tab-Leiste: dunkle Vollbreiten-Bar, aktiver Tab mit Gold-Linien statt Klammern.
{
  // Farberkennung im Test erzwingen (nicht-TTY würde sonst ohne SGR rendern).
  chalk.level = 3;
  const bar = renderTabBar(["Chat", "Projekt"], 0, 100);
  check(bar.lines.length === TAB_BAR_HEIGHT && TAB_BAR_HEIGHT === 3, "Tab-Leiste hat drei Zeilen");
  check(
    isTabBarRow(1) && isTabBarRow(2) && isTabBarRow(3) && !isTabBarRow(0) && !isTabBarRow(4),
    "Alle drei Zeilen der Tab-Leiste sind klickbar",
  );
  check(bar.lines.every((line) => visibleWidth(line) === 100), "Tab-Leiste füllt die volle Breite exakt");
  const text = bar.lines.map((line) => stripAnsi(line)).join("\n");
  const labelRow = stripAnsi(bar.lines[1]);
  check(text.includes("1: Chat") && text.includes("2: Projekt") && text.includes("+"), "Tab-Leiste zeigt Tabs und [+]");
  check(!text.includes("[") && !text.includes("]"), "Tab-Leiste nutzt keine eckigen Klammern mehr");
  check(labelRow.startsWith(" 1: Chat ×  2: Projekt ×  + "), "Beschriftungszeile zeigt Name, × und +");
  check(bar.lines[0].includes("▔") && bar.lines[2].includes("▁"), "Aktiver Tab hat obere und untere Gold-Linie");
  check(bar.lines[1].includes("\x1b[48;2;28;28;34m"), "Aktiver Tab nutzt den helleren Hintergrund #1C1C22");
  check(bar.lines[0].includes("\x1b[48;2;17;17;20m"), "Leiste nutzt den dunklen Hintergrund #111114");

  const chatHit = bar.hits.find((hit) => hit.kind === "tab" && hit.index === 0);
  check(chatHit !== undefined, "Tab 1 hat eine Hit-Region");
  check(tabHitAt(bar, chatHit!.start + 1)?.kind === "tab", "Klick auf Tab 1 trifft den Tab");
  // Exakt auf den gerenderten X-Koordinaten: jeder Buchstabe des Labels trifft den Tab.
  const projektStart = labelRow.indexOf("2: Projekt");
  check(tabHitAt(bar, projektStart)?.kind === "tab", "Klick auf den Namen von Tab 2 trifft Tab 2");
  check(
    (tabHitAt(bar, projektStart) as { index: number }).index === 1 &&
      (tabHitAt(bar, projektStart + "2: Projekt".length - 1) as { index: number }).index === 1,
    "Label-Anfang und -Ende gehören zu Tab 2",
  );
  const projektClose = bar.hits.find((hit) => hit.kind === "close" && hit.index === 1)!;
  check(
    tabHitAt(bar, projektClose.start)?.kind === "close" &&
      (tabHitAt(bar, projektClose.start) as { index: number }).index === 1,
    "× von Tab 2 schließt Tab 2",
  );
  const closeHit = bar.hits.find((hit) => hit.kind === "close" && hit.index === 1);
  check(closeHit !== undefined && tabHitAt(bar, closeHit!.start)?.kind === "close", "Klick auf × schließt den richtigen Tab");
  const newHit = bar.hits.find((hit) => hit.kind === "new");
  check(newHit !== undefined && tabHitAt(bar, newHit!.start)?.kind === "new", "Klick auf [+] öffnet einen Tab");
  check(tabHitAt(bar, 999) === null, "Klick außerhalb trifft nichts");

  const wide = renderTabBar(["x".repeat(80)], 0, 120);
  check(stripAnsi(wide.lines.join("\n")).includes("…"), "Lange Tab-Titel werden gekürzt");

  const tabScreen = new Screen(
    { size: () => ({ columns: 100, rows: 24 }), takeResized: () => false } as unknown as Terminal,
    new SessionStats({ provider: "ollama", model: "qwen2.5-coder" }),
    { title: "Tabs" },
  );
  tabScreen.setTabs(["Chat", "Projekt"], 1);
  const tabFrame = tabScreen.compose();
  check(stripAnsi(tabFrame[1]).includes("2: Projekt"), "Screen rendert die Tab-Leiste ganz oben");
  check(tabFrame.length === 24, "Tab-Leiste hält die Terminalhöhe ein");
  const screenBar = renderTabBar(["Chat", "Projekt"], 1, 100);
  const newRegion = screenBar.hits.find((hit) => hit.kind === "new")!;
  check(tabScreen.tabAt(newRegion.start)?.kind === "new", "Screen-Hit-Test nutzt dieselbe Geometrie");
  chalk.level = 0;
}

// 7f2) Zentrierter Empty-State: Logo, kompakte Eingabe-Card (max. 76) und Schnellstart-Hints.
{
  const fakeTerm = (columns: number, rows: number) =>
    ({ size: () => ({ columns, rows }), takeResized: () => false }) as unknown as Terminal;
  const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
  const screen = new Screen(fakeTerm(120, 32), stats, { title: "Neu", branch: "main", folder: "C:\\demo" });
  check(screen.isEmptyState, "Frischer Tab ist im Empty-State");
  const frame = screen.compose();
  const rows = frame.map((line) => stripAnsi(line));
  check(rows.every((row) => visibleWidth(row) === 120), "Empty-State-Zeilen sind exakt terminalbreit");
  const hintRow = rows.findIndex((row) => row.includes("Ctrl+P Einstellungen"));
  check(hintRow > 0, "Schnellstart-Hints erscheinen unter der Eingabe");
  check(rows[hintRow].includes("Ctrl+K Befehle"), "Ctrl+K öffnet die Befehle");
  check(rows[hintRow].includes("/models Modelle") && rows[hintRow].includes("/connect Provider") && rows[hintRow].includes("@ Datei anhängen"), "Alle Schnellstart-Hints sind da");
  const logoRow = rows.findIndex((row) => row.trim().length > 0);
  const inputRow = rows.findIndex((row) => row.includes("Frage, Aufgabe oder /command"));
  check(logoRow > 0 && logoRow < inputRow && inputRow < hintRow, "openKot-Logo sitzt über der Eingabe, Hints darunter");
  const versionRow = rows.findIndex((row) => /^\s*v\d+\.\d+\.\d+\s*$/.test(row));
  const sloganRow = rows.findIndex((row) => row.includes("was willst du heute koten"));
  check(versionRow > logoRow && versionRow < inputRow, "Versionsnummer steht unter dem Logo");
  check(sloganRow > versionRow && sloganRow < inputRow, "Slogan steht zwischen Version und Eingabe-Card");
  const sloganOffset = rows[sloganRow].indexOf("was willst du heute koten");
  const sloganLen = "was willst du heute koten".length;
  check(Math.abs(sloganOffset - (120 - sloganLen) / 2) <= 1, "Slogan ist horizontal zentriert");
  const cardStart = rows[inputRow].indexOf("┃");
  const cardWidth = visibleWidth(rows[inputRow].slice(cardStart, cardStart + 76));
  check(cardWidth === 76 && cardStart === 22, "Eingabe-Card ist max. 76 breit und horizontal zentriert");
  check(rows.length === 32 && logoRow >= 6, "Logo-Card-Hint-Block ist vertikal zentriert");
  check(!rows.join("\n").includes("KONTEXT") && !rows.join("\n").includes("Befehle\n"), "Startscreen zeigt keine Sidebar");

  const hit = screen.emptyActionAt(rows[hintRow].indexOf("Ctrl+P Einstellungen") + 1, hintRow);
  check(hit === "settings", "Klick auf Ctrl+P-Hint liefert die Einstellungen");
  const paletteHit = screen.emptyActionAt(rows[hintRow].indexOf("Ctrl+K Befehle") + 1, hintRow);
  check(paletteHit === "palette", "Klick auf Ctrl+K-Hint liefert die Palette-Aktion");
  const modelsHit = screen.emptyActionAt(rows[hintRow].indexOf("/models Modelle") + 2, hintRow);
  check(modelsHit === "models", "Klick auf /models-Hint liefert die Modell-Aktion");
  check(screen.emptyActionAt(1, 1) === null, "Klick außerhalb der Hints trifft nichts");

  // Sobald die erste Nachricht im Log landet, wechselt der Screen in den Chat-Modus.
  screen.writeCard("Hallo");
  check(!screen.isEmptyState, "Mit Nachricht ist der Empty-State vorbei");
  const chatText = stripAnsi(screen.compose().join("\n"));
  check(chatText.includes("Hallo"), "Chat-Ansicht zeigt die User-Karte");
  check(chatText.includes("Neu") && chatText.includes("⎇ main"), "Chat-Ansicht zeigt die Top-Bar");
}

// 7g) Prompt-Editor: Wortgrenzen, Zeilen und vertikale Bewegung.
{
  check(nextWordBoundary("hallo welt", 0) === 5, "Ctrl+Right springt ans Wortende");
  check(previousWordBoundary("hallo welt", 10) === 6, "Ctrl+Left springt zum Wortanfang");
  check(nextWordBoundary("src/tui/chat.ts", 0) === 3, "Wortgrenzen respektieren Pfadtrenner");
  check(previousWordBoundary("src/tui/chat.ts", 12) === 8, "Rückwärts bleibt im Pfadsegment");

  const multi = "erste Zeile\nzweite Zeile\nkurz";
  check(lineStart(multi, 20) === 12, "lineStart findet den Zeilenanfang");
  check(lineEnd(multi, 2) === 11, "lineEnd findet das Zeilenende");
  check(verticalTarget(multi, 2, -1) === null, "Oben am Rand → History darf übernehmen");
  check(verticalTarget(multi, 2, 1) === 14, "Runter behält die Spalte");
  check(verticalTarget(multi, 27, 1) === null, "Unten am Rand → History darf übernehmen");
  check(verticalTarget(multi, 27, -1) === 14, "Hoch landet in der vorherigen Zeile");

  // 7g1) Visuelle Zeilen: echte \n-Zeilen bei breiter Box.
  const wide = 80;
  check(visualLines(multi, wide).length === 3, "Drei \\n-Zeilen sind drei visuelle Zeilen");
  const midCursor = visualCursor(multi, 20, wide);
  check(midCursor.row === 1 && midCursor.col === 8, "Cursor in Zeile 2 kennt Zeile und Spalte");
  const firstUp = visualVerticalTarget(multi, 20, -1, wide, null);
  check(firstUp?.index === 8 && firstUp?.desiredCol === 8, "Hoch behält die Zielspalte in der oberen Zeile");
  const backDown = visualVerticalTarget(multi, firstUp?.index ?? 0, 1, wide, firstUp?.desiredCol ?? null);
  check(backDown?.index === 20 && backDown?.desiredCol === 8, "Runter kehrt zur gemerkten Spalte zurück");
  const fromShort = visualVerticalTarget(multi, 20, 1, wide, 11);
  check(fromShort?.index === 29, "Kurze untere Zeile endet an ihrem Zeilenende");
  const clampUp = visualVerticalTarget(multi, fromShort?.index ?? 0, -1, wide, fromShort?.desiredCol ?? null);
  check(clampUp?.index === 23, "Gemerkte Spalte bleibt trotz geklemmter Zeile erhalten");

  // 7g2) Eine lange Zeile bricht über drei visuelle Zeilen um.
  const long = "abcdefghijklmnopqrstuvwxyz";
  const wrapped = visualLines(long, 10);
  check(wrapped.length === 3, "Lange Zeile bricht über drei visuelle Zeilen");
  check(
    wrapped[0].start === 0 && wrapped[0].end === 10 && wrapped[1].start === 10 && wrapped[2].start === 20 && wrapped[2].end === 26,
    "Umbruchkanten liegen bei 10 und 20",
  );
  const row2 = visualCursor(long, 24, 10);
  check(row2.row === 2 && row2.col === 4 && row2.rows === 3, "Cursor kennt visuelle Zeile 3 und Spalte 4");
  const step1 = visualVerticalTarget(long, 24, -1, 10, null);
  const step2 = visualVerticalTarget(long, step1?.index ?? 0, -1, 10, step1?.desiredCol ?? null);
  check(step1?.index === 14 && step2?.index === 4, "Hoch wandert Zeile für Zeile im umbrochenen Text");
  const down1 = visualVerticalTarget(long, step2?.index ?? 0, 1, 10, step2?.desiredCol ?? null);
  const down2 = visualVerticalTarget(long, down1?.index ?? 0, 1, 10, down1?.desiredCol ?? null);
  check(down1?.index === 14 && down2?.index === 24, "Runter wandert Zeile für Zeile zurück");
  const clampedDown = visualVerticalTarget(long, 19, 1, 10, 9);
  check(clampedDown?.index === 26, "Untere kurze Zeile wird auf ihr Ende geklemmt");

  // 7g3) Wortumbruch in der Eingabe: Wörter bleiben ganz.
  const wrappedWords = visualLines("lange Chat-History Zeile", 12);
  check(
    wrappedWords.map((line) => line.text).join("|") === "lange |Chat-History|Zeile",
    "Wortumbruch trennt keine Wörter",
  );
  const splitLong = visualLines("Chat-History", 6);
  check(
    splitLong.length === 2 && splitLong[0].text === "Chat-H" && splitLong[1].text === "istory",
    "Überlanges Einzelwort wird notfalls hart getrennt",
  );
  const wordCursor = visualCursor("lange Chat-History Zeile", 8, 12);
  check(wordCursor.row === 1 && wordCursor.col === 2, "Cursor-Spalte zählt auf der wortweise umbrochenen Zeile");
  const wordUp = visualVerticalTarget("lange Chat-History Zeile", 8, -1, 12, null);
  check(wordUp?.index === 2 && wordUp?.desiredCol === 2, "Hoch bewegt sich auf wortweise umbrochenen Zeilen");
  const wordDown = visualVerticalTarget("lange Chat-History Zeile", wordUp?.index ?? 0, 1, 12, wordUp?.desiredCol ?? null);
  check(wordDown?.index === 8, "Runter kehrt zur Ausgangsstelle zurück");
  const wordLine = visualLines("lange Chat-History Zeile", 12)[1];
  check(wordLine.start === 6 && wordLine.end === 18, "Auswahl-Bereich deckt das ganze Wort");

  // Shift-Bewegungen: Anker bleibt am Startpunkt der Auswahl.
  const first = extendSelection(5, null, 8);
  check(first.anchor === 5 && first.cursor === 8, "Erste Shift-Bewegung setzt den Anker am Start");
  const kept = extendSelection(8, 5, 3);
  check(kept.anchor === 5 && kept.cursor === 3, "Weitere Shift-Bewegung behält den Anker");
  check(extendSelection(2, 5, -3).cursor === 0, "Auswahl klemmt am Textanfang");
}

// 7h) OpenCode-Import: Config-Parsing, Modell-Liste und Secrets bleiben intern.
{
  const sources = parseOpenCodeSources({
    opencode: {
      provider: {
        opencode: { options: { apiKey: "sk-live-secret", baseURL: "https://opencode.ai" } },
        openai: { options: { apiKey: "sk-openai" } },
      },
    },
    service: { password: "service-secret" },
    env: {},
  });
  check(sources.token === "sk-live-secret", "OpenCode-Provider-Key gewinnt gegen Service-Passwort");
  check(sources.baseURL === "https://opencode.ai/zen/v1", "opencode.ai wird zum Zen-Endpoint normalisiert");
  check(sources.providers.includes("opencode") && sources.providers.includes("openai"), "Provider-Namen werden erkannt");
  check(sources.tokenScope === "provider.opencode.options.apiKey", "Token-Herkunft wird ohne Wert gemerkt");

  const serviceOnly = parseOpenCodeSources({ service: { password: "service-secret" }, env: {} });
  check(serviceOnly.token === undefined, "Internes service.json-Passwort wird NICHT als Zen-Key genutzt");
  const stateOnly = parseOpenCodeSources({ stateService: { password: "state-secret" }, env: {} });
  check(stateOnly.token === undefined, "Auch das State-Service-Passwort bleibt ignoriert");
  const envOnly = parseOpenCodeSources({ env: { OPENCODE_API_KEY: "env-key" } });
  check(envOnly.token === "env-key", "Expliziter OPENCODE_API_KEY wird übernommen");
  const genericKey = parseOpenCodeSources({ env: { CK_API_KEY: "generic" } });
  check(genericKey.token === undefined, "Ein generischer CK_API_KEY gilt nicht als Zen-Key");
  check(normalizeOpenCodeBaseURL(undefined) === "https://opencode.ai/zen/v1", "Ohne URL gilt der Zen-Default");
  check(normalizeOpenCodeBaseURL("https://example.com/v1/") === "https://example.com/v1", "Custom-URLs werden getrimmt");

  const parsed = parseOpenCodeModelsOutput(
    "opencode/subq-savant-1.4-free\nollama/qwen3.5:9b\nopencode/subq-savant-1.4-free\nkaputt",
  );
  check(parsed.length === 2, "Model-Ausgabe wird geparst und dedupliziert");

  const entries = openCodeModelEntries(
    "opencode/gpt-x\nopencode/subq-savant-1.4-free\nollama/qwen2.5-coder\nopencode/big-pickle",
  );
  check(entries.length === 3, "Nur OpenCode-Modelle landen im Import");
  check(entries[0].free && entries[1].free && !entries[2].free, "Free-Modelle stehen vorn");
  check(
    entries.some((entry) => entry.model === "subq-savant-1.4-free" && entry.label === "SubQ Savant 1.4"),
    "SubQ Savant wird hübsch benannt",
  );
  check(!isFreeOpenCodeModel("gpt-x") && isFreeOpenCodeModel("big-pickle"), "Free-Erkennung kennt Suffix und Favoriten");
  check(prettyModelName("deepseek-v4.1-flash-free") === "DeepSeek V4.1 Flash", "Modellnamen werden lesbar");

  // Free-Modelle brauchen keinen Key: öffentlicher Bearer statt 401.
  check(
    isFreeFromConfig("subq-savant-1.4-free") && isFreeFromConfig("big-pickle") && !isFreeFromConfig("gpt-x"),
    "Free-Erkennung lebt in der Config (Suffix + big-pickle)",
  );
  check(opencodeApiKeyFor("subq-savant-1.4-free") === "public", "Free-Modell nutzt den öffentlichen Bearer");
  check(opencodeApiKeyFor("big-pickle") === "public", "big-pickle läuft ohne Key");
  check(opencodeApiKeyFor("gpt-x") === undefined, "Bezahltes Modell ohne Key → In-App-Abfrage");
  check(opencodeApiKeyFor("gpt-x", "sk-zen") === "sk-zen", "Expliziter Zen-Key gewinnt");
  check(opencodeApiKeyFor("gpt-x", "public") === undefined, "public zählt nicht als echter Key für bezahlte Modelle");

  const savedOpencodeKey = process.env.OPENCODE_API_KEY;
  const savedModel = process.env.CK_MODEL;
  delete process.env.OPENCODE_API_KEY;
  delete process.env.CK_MODEL;
  try {
    const free = resolveModel({ provider: "opencode", model: "subq-savant-1.4-free", providers: {} } as CkConfig);
    check(free !== undefined, "Free-Modell wird ohne Key aufgelöst");
    let needsKey = false;
    try {
      resolveModel({ provider: "opencode", model: "gpt-x", providers: {} } as CkConfig);
    } catch (error) {
      needsKey = error instanceof ConfigError;
    }
    check(needsKey, "Bezahltes Modell ohne Key meldet einen ConfigError statt 401");
  } finally {
    if (savedOpencodeKey !== undefined) process.env.OPENCODE_API_KEY = savedOpencodeKey;
    if (savedModel !== undefined) process.env.CK_MODEL = savedModel;
  }

  // Kein Secret im gerenderten Hub – dort kommt nur der Boolean an.
  const secretConfig = { provider: "ollama", model: "x", providers: {} } as CkConfig;
  const secretState = createHubState("cloud", { provider: "ollama", model: "x" });
  secretState.opencode = { status: "ready", models: entries, tokenAvailable: true, baseURL: sources.baseURL };
  const rendered = stripAnsi(renderModelHub(secretState, 120, secretConfig).join("\n"));
  check(!rendered.includes("sk-live-secret") && !rendered.includes("service-secret"), "Tokens erscheinen nie im Hub");
}

// 7i) /connect-Modal: Provider-Auswahl, Felder, maskierte Eingabe – ohne clack.
{
  const config = { provider: "ollama", model: "qwen2.5-coder", providers: {} } as CkConfig;
  const state = createConnectState(config);
  check(state.step === "provider", "Connect-Modal startet mit der Provider-Auswahl");
  const lines = renderConnectModal(state, 120);
  const text = stripAnsi(lines.join("\n"));
  check(lines[0].startsWith("╭─"), "Connect-Modal ist ein Kästchen");
  check(lines.every((line) => visibleWidth(line) === 76), "Connect-Modal hält die Breite");
  check(text.includes("Ollama (lokal, kostenlos)") && text.includes("OpenCode Free / Zen"), "Alle Provider sind gelistet");

  check(handleConnectKey(state, { name: "down" }, config) === "continue", "Pfeil bewegt die Auswahl");
  check(handleConnectKey(state, { name: "enter" }, config) === "continue", "Enter öffnet das Formular");
  check(state.step === "form" && state.provider === "opencode", "OpenCode ist gewählt");
  const ids = state.fields.map((field) => field.id);
  check(ids.includes("apiKey") && ids.includes("baseURL") && ids.includes("model"), "OpenCode fragt Key, URL und Modell ab");
  check(state.fields.find((field) => field.id === "apiKey")?.optional === true, "OpenCode-Key ist optional (Free)");

  handleConnectKey(state, { name: "char", text: "s" }, config);
  handleConnectKey(state, { name: "char", text: "k" }, config);
  const masked = stripAnsi(renderConnectModal(state, 120).join("\n"));
  check(masked.includes("••") && !masked.includes("sk"), "Key-Eingabe wird maskiert gerendert");
  check(connectFieldValue(state, "apiKey") === "sk", "Feldwert bleibt intern vollständig erhalten");

  handleConnectKey(state, { name: "tab" }, config);
  handleConnectKey(state, { name: "tab" }, config);
  check(handleConnectKey(state, { name: "enter" }, config) === "submit", "Enter auf dem letzten Feld startet den Test");
  check(handleConnectKey(state, { name: "escape" }, config) === "continue", "Esc im Formular springt zurück");
  check(state.step === "provider", "Esc führt zur Provider-Auswahl");
  check(handleConnectKey(state, { name: "ctrl-c" }, config) === "cancel", "Ctrl+C schließt das Modal");
}

// 7i2) Free-Tier-Presets: Groq, OpenRouter und Google AI Studio.
{
  const config = { provider: "ollama", model: "qwen2.5-coder", providers: {} } as CkConfig;

  check(providerPreset("groq")?.baseURL === "https://api.groq.com/openai/v1", "Groq-Preset nutzt die OpenAI-kompatible URL");
  check(providerPreset("openrouter")?.baseURL === "https://openrouter.ai/api/v1", "OpenRouter-Preset nutzt seine Base-URL");
  check(providerPreset("google")?.keyPrefix === "AIza", "Google-Preset erwartet AIza-Keys");
  check(providerPreset("ollama") === undefined, "Ollama bleibt ohne Cloud-Preset");

  const groqEntries = groqFreeModels({
    data: [
      { id: "whisper-large-v3" },
      { id: "openai/gpt-oss-120b" },
      { id: "qwen/qwen3.8-27b" },
      { id: "meta-llama/llama-guard-4-12b" },
      { id: "playai-tts" },
      { id: "canopylabs/orpheus-v1-english" },
      { id: "nomic-embed-text-v1.5" },
      { id: "openai/gpt-oss-safeguard-20b" },
      { id: "llama-3.2-11b-vision-preview" },
      { id: "canopylabs/orpheus-arabic-saudi" },
      { id: "canopylabs/sonic-english" },
    ],
  });
  check(groqEntries[0].model === "openai/gpt-oss-120b", "Kuratierte Groq-Favoriten stehen vorn");
  check(
    groqEntries.every((entry) => !/(whisper|guard|tts|playai|orpheus|canopylabs|embed|moderation|vision-preview)/i.test(entry.model)),
    "Nicht-Tool-fähige Modelle fliegen aus dem Chat-Hub",
  );
  check(groqEntries.every((entry) => entry.free), "Groq-Modelle sind Free-Tier");
  check(
    !isChatCapableModel("whisper-large-v3") &&
      !isChatCapableModel("canopylabs/orpheus-arabic-saudi") &&
      isChatCapableModel("openai/gpt-oss-120b"),
    "Chat-Fähigkeit wird an der Modell-ID erkannt (auch canopylabs-TTS)",
  );
  check(
    !providerPreset("groq")?.freeModels.includes("llama-3.3-70b-versatile"),
    "Veraltetes llama-3.3-70b-versatile ist aus dem Groq-Preset entfernt",
  );
  check(DEFAULT_MODELS.groq === "openai/gpt-oss-120b", "Groq-Standardmodell ist openai/gpt-oss-120b");

  const openRouterEntries = openRouterFreeModels({
    data: [
      { id: "openai/gpt-4o", name: "GPT-4o" },
      { id: "meta-llama/llama-3.3-70b:free", name: "Llama 3.3 Free" },
      { id: "openrouter/free", name: "Free Router" },
      { id: "deepseek/deepseek-r1:free" },
    ],
  });
  check(openRouterEntries[0].model === "openrouter/free", "openrouter/free steht oben");
  check(
    openRouterEntries.some((entry) => entry.model === "meta-llama/llama-3.3-70b:free" && entry.label === "Llama 3.3 Free"),
    "Nur :free-Modelle mit API-Namen",
  );
  check(!openRouterEntries.some((entry) => entry.model === "openai/gpt-4o"), "Bezahlte OpenRouter-Modelle werden ausgeblendet");

  check(parseModelIds({ models: ["a", { id: "b" }] }).join(",") === "a,b", "Katalog parst Strings und Objekte");
  check(parseModelEntries({ data: [{ id: "x", name: "X" }] })[0].name === "X", "Katalog behält Anzeigenamen");
  check(parseModelIds(null).length === 0, "Leerer Katalog bleibt leer");

  const google = googleFreeModels();
  check(
    GOOGLE_FREE_MODELS.includes("gemini-2.5-flash") && GOOGLE_FREE_MODELS.includes("gemini-2.5-flash-lite"),
    "AI Studio Free-Modelle sind Flash und Flash Lite",
  );
  check(google.some((entry) => entry.label === "Gemini 2.5 Flash Lite"), "Google-Modelle werden lesbar benannt");

  const env = providerEnvKeys({ GROQ_API_KEY: "gsk_x", OPENROUTER_API_KEY: "sk-or-x", GEMINI_API_KEY: "AIza-x" });
  check(env.length === 3, "Alle drei Free-Tier-Keys werden aus der Umgebung erkannt");
  check(env.find((entry) => entry.provider === "groq")?.baseURL === "https://api.groq.com/openai/v1", "Env-Import kennt die Groq-URL");
  check(env.find((entry) => entry.provider === "google")?.models?.includes("gemini-2.5-flash"), "Env-Import aktiviert Gemini Flash");
  check(providerEnvKeys({}).length === 0, "Ohne Env-Keys wird nichts importiert");

  // /connect-Modal: Presets fragen nur Key und Modell ab.
  const groqState = createConnectState(config, "groq");
  check(groqState.fields.map((field) => field.id).join(",") === "apiKey,model", "Groq-Preset fragt nur Key und Modell");
  check(groqState.fields[0].placeholder === "gsk_…", "Groq-Key-Platzhalter beginnt mit gsk_");
  const googleState = createConnectState(config, "google");
  check(googleState.fields.map((field) => field.id).join(",") === "apiKey,model", "Google-Preset fragt nur Key und Modell");
  const openRouterState = createConnectState(config, "openrouter");
  check(!openRouterState.fields.some((field) => field.id === "baseURL"), "OpenRouter braucht keine manuelle Base-URL");

  // Hub: Live-Katalog und gespeicherte Modelle landen in den Cloud-Sektionen.
  const keyed = {
    provider: "groq",
    model: "openai/gpt-oss-120b",
    providers: { groq: { apiKey: "gsk_test", models: ["qwen/qwen3-32b", "whisper-large-v3"] } },
  } as CkConfig;
  check(
    groqFallbackModels(keyed).join(",") === "qwen/qwen3-32b",
    "Groq-Ausweichmodelle kommen nur aus der dynamischen /models-Liste und sind tool-fähig",
  );
  check(
    groqFallbackModels({ provider: "groq", model: "openai/gpt-oss-120b", providers: {} } as CkConfig).length === 0,
    "Ohne dynamische Modellliste gibt es kein hartcodiertes Ausweichziel",
  );
  const ranked = groqFallbackModels({
    provider: "groq",
    model: "openai/gpt-oss-120b",
    providers: {
      groq: {
        models: [
          "qwen/qwen3-32b",
          "openai/gpt-oss-20b",
          "openai/gpt-oss-120b",
          "moonshotai/kimi-k2-instruct",
          "allam-2-7b",
        ],
      },
    },
  } as CkConfig);
  check(
    ranked.join(",") === "moonshotai/kimi-k2-instruct,qwen/qwen3-32b",
    "Tool-fähige Modelle mit TPM-Fenster stehen vorn in der Ausweich-Kette",
  );
  check(!ranked.includes("openai/gpt-oss-20b"), "gpt-oss-20b ist aus der automatischen Fallback-Kette entfernt");
  check(!ranked.includes("allam-2-7b"), "Modelle ohne Tool-Calling (allam) sind aus der Fallback-Kette entfernt");
  const hubState = createHubState("cloud", { provider: "groq", model: "openai/gpt-oss-120b" });
  hubState.opencode = { status: "ready", models: [], tokenAvailable: false, baseURL: "https://opencode.ai/zen/v1" };
  hubState.cloud = {
    groq: { status: "ready", models: [{ model: "openai/gpt-oss-120b", label: "GPT-OSS 120B", free: true }] },
    google: { status: "ready", models: googleFreeModels() },
  };
  const hubText = stripAnsi(renderModelHub(hubState, 120, keyed).join("\n"));
  check(hubText.includes("GROQ · FREE TIER") && hubText.includes("GPT-OSS 120B"), "Groq-Katalog erscheint im Hub");
  check(hubText.includes("qwen/qwen3-32b"), "Gespeicherte Modelle aus /connect bleiben sichtbar");
  check(!hubText.includes("whisper-large-v3"), "Nicht-Tool-fähige gespeicherte Modelle erscheinen nicht im Hub");
  check(hubText.includes("GOOGLE AI STUDIO") && hubText.includes("gemini-2.5-flash-lite"), "AI-Studio-Free-Modelle erscheinen im Hub");
  check(hubText.includes("Bild · Audio · Video nativ"), "Gemini zeigt die multimodalen Fähigkeiten");
  check(
    hubEntries(hubState, keyed).some((entry) => entry.kind === "cloud" && entry.provider === "groq" && entry.keyed),
    "Groq-Einträge sind mit Key aktivierbar",
  );
  check(cloudRowsFor("openrouter", config).some((row) => row.model === "openrouter/free"), "OpenRouter-Free-Router ist immer da");

  // Env-Key löst Groq und Gemini ohne gespeicherte Config auf.
  const savedGroq = process.env.GROQ_API_KEY;
  const savedGemini = process.env.GEMINI_API_KEY;
  const savedGoogle = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  const savedGoogleApi = process.env.GOOGLE_API_KEY;
  process.env.GROQ_API_KEY = "gsk_test";
  process.env.GEMINI_API_KEY = "AIza-test";
  delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  delete process.env.GOOGLE_API_KEY;
  try {
    check(
      resolveModel({ provider: "groq", model: "openai/gpt-oss-120b", providers: {} } as CkConfig) !== undefined,
      "Groq wird über GROQ_API_KEY aufgelöst",
    );
    check(
      resolveModel({ provider: "google", model: "gemini-2.5-flash", providers: {} } as CkConfig) !== undefined,
      "Gemini wird über GEMINI_API_KEY aufgelöst",
    );
  } finally {
    if (savedGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = savedGroq;
    if (savedGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = savedGemini;
    if (savedGoogle === undefined) delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    else process.env.GOOGLE_GENERATIVE_AI_API_KEY = savedGoogle;
    if (savedGoogleApi === undefined) delete process.env.GOOGLE_API_KEY;
    else process.env.GOOGLE_API_KEY = savedGoogleApi;
  }
}

// 7j) System-Prompt: professioneller Default, "wurst" nur auf Wunsch.
{
  const prompt = baseSystemPrompt(process.cwd());
  check(prompt.includes("Woran arbeiten wir?"), "System-Prompt enthält das sachliche Du-Beispiel (pro)");
  check(!prompt.includes("Was kloppen wir heute?"), "Standard-Ton ist seriös, nicht flapsig");
  check(
    baseSystemPrompt(process.cwd(), { tone: "wurst" }).includes("Was kloppen wir heute?"),
    "Wurst-Modus bringt den lockeren Ton zurück",
  );
  check(
    baseSystemPrompt(process.cwd(), { tone: "balanced" }).includes("Womit machen wir weiter?"),
    "Ausgewogener Ton ist freundlich",
  );
  check(prompt.includes("niemals") && prompt.includes("Wie kann ich Ihnen helfen?"), "System-Prompt verbietet das Siezen konkret");
  check(
    prompt.includes("runCommand") && prompt.includes("explorer.exe") && prompt.includes("xdg-open"),
    "System-Prompt erklärt das lokale Öffnen von Dateien/Ordnern über runCommand",
  );
}

// 7k) Action-Pills & Code-Box: klickbare Regionen mit stabilen Referenzen.
{
  const fakeTerm = (columns: number, rows: number) =>
    ({ size: () => ({ columns, rows }), takeResized: () => false }) as unknown as Terminal;
  const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
  const screen = new Screen(fakeTerm(80, 40), stats, { title: "Pills" });
  screen.writeLine("Antwort");
  screen.writeActions("  ▸ qwen2.5-coder · 1.0s · 40 tok/s", [
    { action: "copy-answer", ref: 7, label: "Kopieren" },
    { action: "regen-answer", ref: 7, label: "Neu" },
  ]);
  const codeRef = screen.writeCodeBlock("ts", "const x = 1;", ["const x = 1;"]);
  screen.writeCard("meine Nachricht", 42);
  const frame = screen.compose();
  const rows = frame.map((line) => stripAnsi(line));
  check(rows.every((row) => visibleWidth(row) === 80), "Pill-/Code-Zeilen halten die Terminalbreite");

  const metaRow = rows.findIndex((row) => row.includes("Kopieren") && !row.includes("╭─"));
  check(metaRow > 0, "Meta-Zeile mit Action-Pills erscheint");
  const copyHit = screen.pillAt(rows[metaRow].indexOf("[Kopieren]") + 1, metaRow);
  check(copyHit?.action === "copy-answer" && copyHit.ref === 7, "Klick auf [Kopieren] trifft die Antwort");
  const neuHit = screen.pillAt(rows[metaRow].indexOf("[Neu]") + 1, metaRow);
  check(neuHit?.action === "regen-answer", "Klick auf [Neu] trifft die Regenerate-Aktion");
  check(screen.pillAt(0, metaRow) === null, "Text neben den Pills ist nicht klickbar");

  const headerRow = rows.findIndex((row) => row.includes("╭─") && row.includes("[Kopieren]"));
  check(headerRow > 0, "Code-Box hat einen Header mit Kopieren-Pill");
  check(rows[headerRow].includes(" ts "), "Header zeigt die Sprache");
  check(rows.some((row) => row.startsWith("│ ") && row.includes("const x = 1;")), "Code steht eingerückt in der Box");
  check(rows.some((row) => row.startsWith("╰")), "Code-Box hat eine untere Linie");
  const codeHit = screen.pillAt(rows[headerRow].indexOf("[Kopieren]") + 1, headerRow);
  check(codeHit?.action === "copy-code" && codeHit.ref === codeRef, "Kopieren im Header gehört zu genau diesem Block");
  check(screen.payloadFor(codeRef) === "const x = 1;", "Code-Inhalt liegt für die Zwischenablage bereit");

  const cardRow = rows.findIndex((row) => row.includes("meine Nachricht"));
  const cardHit = screen.pillAt(3, cardRow);
  check(cardHit?.action === "user-menu" && cardHit.ref === 42, "User-Karte ist das Ziel fürs Kontextmenü");
}

// 7l) Scrollen: exakt geklemmt, Auto-Scroll pausiert nach oben.
{
  const fakeTerm = (columns: number, rows: number) =>
    ({ size: () => ({ columns, rows }), takeResized: () => false }) as unknown as Terminal;
  const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
  const screen = new Screen(fakeTerm(60, 20), stats, { title: "Scroll" });
  for (let i = 0; i < 100; i++) screen.writeLine(`Zeile ${i}`);
  screen.compose(); // setzt das Viewport für die Scroll-Berechnung
  (screen as unknown as { renderNow: () => void }).renderNow = () => {};

  screen.scrollBy(1);
  check(screen.scrolledBack > 0, "Scrollen nach oben setzt den Offset");
  const first = screen.scrolledBack;
  screen.scrollBy(1000);
  const max = screen.scrolledBack;
  check(max > first, "Weiteres Scrollen erhöht den Offset");
  screen.scrollBy(1000);
  check(screen.scrolledBack === max, "Offset wird am Maximum (totalLines - viewport) geklemmt");
  check(screen.compose().map((line) => stripAnsi(line)).some((row) => row.includes("Zeile 0")), "Am Maximum steht die älteste Zeile im Fenster");

  screen.scrollBy(-1000);
  check(screen.scrolledBack === 0, "PageDown bis unten aktiviert Auto-Scroll wieder");
  check(screen.compose().map((line) => stripAnsi(line)).join("\n").includes("Zeile 99"), "Unten ist die neueste Zeile sichtbar");

  // Scrollbar: Pfeile, Schiene, Thumb-Zug und ↓ Zum Neuesten sind klickbar.
  screen.scrollBy(1000);
  const maxOffset = screen.scrolledBack;
  screen.scrollLines(-1000);
  screen.scrollLines(40);
  const ui = screen.compose().map((line) => stripAnsi(line));
  const barColumn = ui[ui.findIndex((row) => row.includes("▲"))].indexOf("▲");
  const upRow = ui.findIndex((row) => row[barColumn] === "▲");
  const downRow = ui.findIndex((row) => row[barColumn] === "▼");
  check(upRow >= 0 && downRow > upRow, "Scrollbar zeigt Hoch- und Runter-Pfeil");
  check(ui.some((row) => row[barColumn] === "│"), "Scroll-Schiene nutzt │");

  const beforeUp = screen.scrolledBack;
  check(screen.scrollbarClick(barColumn, upRow), "Klick auf ▲ wird behandelt");
  check(screen.scrolledBack === beforeUp + 3, "▲ scrollt 3 Zeilen nach oben");
  check(screen.scrollbarClick(barColumn, downRow), "Klick auf ▼ wird behandelt");
  check(screen.scrolledBack === beforeUp, "▼ scrollt 3 Zeilen nach unten");

  const track = screen.compose().map((line) => stripAnsi(line));
  const thumbRows = track.map((row, index) => (row[barColumn] === "█" ? index : -1)).filter((index) => index >= 0);
  check(thumbRows.length > 0 && thumbRows[0] > upRow && thumbRows.at(-1)! < downRow, "Thumb sitzt zwischen den Pfeilen");
  screen.scrollbarClick(barColumn, upRow + 1);
  check(screen.scrolledBack === maxOffset, "Klick oben auf der Schiene springt an den Anfang");
  screen.scrollbarClick(barColumn, downRow - 1);
  check(screen.scrolledBack === 0, "Klick unten auf der Schiene springt ans Ende");
  check(screen.scrollbarActionAt(barColumn, upRow + 1) === "seek", "Schienen-Klick ist ein direkter Sprung");

  // Thumb-Ziehen: Klick greift den Thumb, Motion-Events verschieben ihn.
  screen.scrollLines(40);
  screen.compose();
  const grabRow = screen
    .compose()
    .map((line) => stripAnsi(line))
    .findIndex((row) => row[barColumn] === "█");
  check(screen.scrollbarClick(barColumn, grabRow), "Klick auf den Thumb startet das Ziehen");
  check(screen.scrollbarDragging, "Ziehen ist aktiv");
  check(screen.scrollbarDragTo(barColumn, upRow + 1), "Ziehen auf der Schiene wird verarbeitet");
  check(screen.scrolledBack === maxOffset, "Ziehen nach oben springt an den Anfang");
  screen.scrollbarRelease();
  check(!screen.scrollbarDragging, "Loslassen beendet das Ziehen");

  // ↓ Zum Neuesten: sichtbar nur beim Hochscrollen, Klick setzt Offset auf 0.
  screen.setBusy(true);
  screen.scrollLines(20);
  const withPill = screen.compose().map((line) => stripAnsi(line));
  const pillRow = withPill.findIndex((row) => row.includes("Zum Neuesten"));
  check(pillRow >= 0, "↓ Zum Neuesten erscheint beim Hochscrollen");
  check(/\(\+\d+\)/.test(withPill[pillRow]), "Pill zeigt beim Streamen die Anzahl der Zeilen");
  const pillX = withPill[pillRow].indexOf("↓");
  check(screen.latestClick(pillX, pillRow), "Klick auf ↓ Zum Neuesten wird behandelt");
  check(screen.scrolledBack === 0, "↓ Zum Neuesten setzt den Scroll-Offset sofort auf 0");
  check(
    !screen.compose().map((line) => stripAnsi(line)).some((row) => row.includes("Zum Neuesten")),
    "Pill verschwindet ganz unten wieder",
  );

  const small = new Screen(fakeTerm(60, 20), stats, { title: "Klein" });
  small.writeLine("nur eine Zeile");
  const smallRows = small.compose().map((line) => stripAnsi(line));
  check(!smallRows.some((row) => /[▲▼│█]/.test(row)), "Ohne Überlauf gibt es keine Scrollbar");
}

// 7l2) Scroll-Performance: Event-Batching, Theme-fester Render-Cache, Klemmung.
{
  const fakeTerm = (columns: number, rows: number) =>
    ({ size: () => ({ columns, rows }), takeResized: () => false }) as unknown as Terminal;
  const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
  const screen = new Screen(fakeTerm(80, 24), stats, { title: "Batch" });
  for (let i = 0; i < 60; i++) screen.writeLine(`Zeile ${i}`);
  screen.writeCard("eine Nachricht", 7);
  screen.compose();
  let renders = 0;
  (screen as unknown as { renderNow: () => void }).renderNow = () => {
    renders++;
  };
  screen.scrollLines(3, true);
  screen.scrollLines(3, true);
  screen.scrollLines(3, true);
  check(renders === 0, "Deferred Scroll rendert nicht pro Event");
  check(screen.scrolledBack === 9, "Deferred Scroll summiert die Deltas sofort");
  await new Promise((resolve) => setTimeout(resolve, 80));
  check(renders === 1, "Alle Wheel-Events eines Fensters ergeben genau einen Frame");

  // Theme ist Teil des Cache-Keys: nach dem Wechsel wird neu gerendert.
  const previousLevel = chalk.level;
  chalk.level = 3;
  try {
    applyTheme("amber");
    const amberFrame = screen.compose().join("\n");
    applyTheme("cobalt");
    const cobaltFrame = screen.compose().join("\n");
    check(amberFrame !== cobaltFrame, "Theme-Wechsel invalidiert den Render-Cache");
    check(cobaltFrame.includes("38;2;144;205;244"), "Nach dem Wechsel wird in der neuen Theme-Farbe gerendert");
  } finally {
    chalk.level = previousLevel;
    applyTheme("amber");
  }

  screen.scrollBy(1000);
  screen.clearLog();
  check(screen.scrolledBack === 0, "Scroll-Offset wird nach leerem Log auf 0 geklemmt");

  // Zeilen-Diff: nur geänderte Zeilen werden ans Terminal geschrieben.
  const previous = ["a", "b", "c"];
  const changed = diffFrame(previous, ["a", "X", "c", "d"]);
  check(
    changed.length === 2 && changed[0].row === 1 && changed[0].line === "X" && changed[1].row === 3,
    "Nur geänderte Zeilen landen im Diff",
  );
  check(diffFrame(null, ["a", "b"]).length === 2, "Ohne Vorframe wird alles gezeichnet");
  check(diffFrame(previous, previous).length === 0, "Unveränderter Frame erzeugt keine Ausgabe");

  // Thumb-Proportion: bei kurzem Überlauf nicht die ganze Schiene.
  const nearFull = new Screen(fakeTerm(60, 20), stats, { title: "Fast voll" });
  for (let i = 0; i < 15; i++) nearFull.writeLine(`Zeile ${i}`);
  const nearRows = nearFull.compose().map((line) => stripAnsi(line));
  const nearColumn = nearRows[nearRows.findIndex((row) => row.includes("▲"))].indexOf("▲");
  const nearThumb = nearRows.filter((row) => row[nearColumn] === "█").length;
  const nearTrack = nearRows.filter((row) => row[nearColumn] === "│").length + nearThumb;
  check(nearThumb >= 1 && nearThumb <= Math.max(1, Math.round(nearTrack * 0.6)), "Thumb hat eine saubere Maximalproportion");

  // Chat-Zeilen-Cache: reines Scrollen rendert keine Nachricht neu.
  const cached = new Screen(fakeTerm(80, 24), stats, { title: "Cache" });
  for (let i = 0; i < 40; i++) cached.writeLine(`Zeile ${i}`);
  cached.writeCard("Karte", 3);
  cached.compose(); // Cache füllen
  let entryRenders = 0;
  const cacheAccess = cached as unknown as {
    renderEntryCached: (entry: unknown, width: number) => unknown;
  };
  const originalRender = cacheAccess.renderEntryCached.bind(cached);
  cacheAccess.renderEntryCached = (entry, width) => {
    entryRenders++;
    return originalRender(entry, width);
  };
  cached.scrollLines(6);
  cached.compose();
  check(entryRenders === 0, "Scrollen rendert keine Nachricht neu (Chat-Zeilen-Cache)");
  cached.writeLine("neue Zeile");
  cached.compose();
  check(entryRenders > 0, "Neuer Log-Inhalt baut den Cache neu");
}

// 7m) Input-Menü (@-Dateien) & BTW-Notizkarte.
{
  const fakeTerm = (columns: number, rows: number) =>
    ({ size: () => ({ columns, rows }), takeResized: () => false }) as unknown as Terminal;
  const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
  const screen = new Screen(fakeTerm(80, 24), stats, { title: "Menü" });

  screen.setInputMenu([" ▸ src/a.ts  1 KB · ~250 tok", "   src/b.ts  2 KB · ~500 tok"]);
  const rows = screen.compose().map((line) => stripAnsi(line));
  const menuRow = rows.findIndex((row) => row.includes("src/a.ts"));
  const inputRow = rows.findIndex((row) => row.includes("Frage, Aufgabe"));
  check(menuRow > 0 && menuRow < inputRow, "Datei-Menü sitzt direkt über der Eingabe");
  check(rows.every((row) => visibleWidth(row) === 80), "Menü hält die Terminalbreite");

  screen.setInputMenu(null);
  const id = 9;
  screen.writeBtw(id, "Kurze Antwort", false);
  const btwRows = screen.compose().map((line) => stripAnsi(line));
  const btwRow = btwRows.findIndex((row) => row.includes("BTW"));
  check(btwRow > 0 && btwRows.some((row) => row.includes("Kurze Antwort")), "BTW-Karte wird gerendert");
  const pillX = btwRows[btwRow].indexOf("[Schließen]") + 1;
  check(screen.pillAt(pillX, btwRow)?.action === "close-btw", "[Schließen] ist klickbar");

  screen.updateBtw(id, "Neue Antwort", false);
  check(stripAnsi(screen.compose().join("\n")).includes("Neue Antwort"), "BTW-Karte lässt sich aktualisieren");
  screen.clearBtw();
  check(!stripAnsi(screen.compose().join("\n")).includes("Neue Antwort"), "BTW-Karte lässt sich schließen");

  // Wortumbruch in der Eingabebox: kein zerschnittenes Wort.
  const narrow = new Screen(fakeTerm(40, 24), stats, { title: "Umbruch" });
  narrow.setInput("Chat-History ist wirklich sehr interessant", 12);
  const narrowRows = narrow.compose().map((line) => stripAnsi(line));
  check(narrowRows.some((row) => row.includes("Chat-History")), "Eingabe bricht an Wortgrenzen um (Chat-History bleibt ganz)");
  check(!narrowRows.some((row) => /Chat-Hist(?!ory)/.test(row)), "Kein abgeschnittenes Chat-Hist am Zeilenende");

  // Live-Status laufender Subagenten über der Eingabe.
  const live = new Screen(fakeTerm(80, 24), stats, { title: "Live" });
  live.writeLine("Antwort läuft");
  live.setSubAgents([
    { role: "research", task: "API-Routen prüfen", tool: "searchCode", startedAt: Date.now() },
    { role: "coder", task: "Tests schreiben", tool: null, startedAt: Date.now() },
  ]);
  const liveRows = live.compose().map((line) => stripAnsi(line));
  check(
    liveRows.some((row) => row.includes("Subagent 1/2:") && row.includes("API-Routen prüfen")),
    "Subagenten-Leiste zeigt Aufgabe und Position",
  );
  check(liveRows.some((row) => row.includes("searchCode …")), "Subagenten-Leiste zeigt das laufende Tool");
  live.setSubAgents([]);
  check(
    !live.compose().map((line) => stripAnsi(line)).some((row) => row.includes("Subagent 1/2:")),
    "Ohne laufende Subagenten verschwindet die Leiste",
  );
}

// 7m2) Chat-Textauswahl per Maus: nur im linken Bereich, kopierbarer Text.
{
  const fakeTerm = (columns: number, rows: number) =>
    ({ size: () => ({ columns, rows }), takeResized: () => false }) as unknown as Terminal;
  const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
  const screen = new Screen(fakeTerm(80, 24), stats, { title: "Auswahl" });
  for (let i = 0; i < 20; i++) screen.writeLine(`Zeile ${i} mit Text`);
  const rows = screen.compose().map((line) => stripAnsi(line));
  const targetRow = rows.findIndex((row) => row.includes("Zeile 19"));
  check(screen.beginChatSelection(0, targetRow), "Ziehen im Chat startet die Auswahl");
  screen.extendChatSelection(8, targetRow);
  check(screen.selectedChatText() === "Zeile 19", "Ausgewählter Chat-Text ist bereinigt");
  check(!screen.beginChatSelection(0, 0), "Auswahl außerhalb des Chat-Bereichs startet nicht");

  const previousLevel = chalk.level;
  chalk.level = 3;
  applyTheme("amber");
  try {
    screen.beginChatSelection(0, targetRow);
    screen.extendChatSelection(8, targetRow);
    const highlighted = screen.compose().join("\n");
    check(stripAnsi(highlighted).includes("Zeile 19"), "Hervorhebung verändert den Text nicht");
    check(highlighted.includes("48;2;92;61;30"), "Auswahl bekommt den kontrastreichen Theme-Hintergrund");
  } finally {
    chalk.level = previousLevel;
  }
  screen.clearChatSelection();
  check(!screen.hasChatSelection, "Auswahl lässt sich aufheben");
}

// 7n) SOUL.md: globale Datei, lokale Ergänzung, getrennte Prompt-Blöcke & Vorschau.
{
  const home = mkdtempSync(join(tmpdir(), "ck-home-"));
  try {
    const globalPath = globalSoulPath(home);
    check(!existsSync(globalPath), "Globale SOUL.md fehlt zu Beginn");
    check(ensureGlobalSoul(home) === globalPath && existsSync(globalPath), "Erster Start legt die globale SOUL.md an");
    const content = readFileSync(globalPath, "utf8");
    check(
      content.includes("Identity & Vibe") && content.includes("Core Principles") && content.includes("Boundaries & Escalation"),
      "Standard-Seele hat Identity, Principles und Boundaries",
    );
    check(content === `${DEFAULT_SOUL}\n`, "Standard-Seele entspricht der Vorgabe");
    ensureGlobalSoul(home);
    check(readFileSync(globalPath, "utf8") === content, "Zweiter Start überschreibt die Seele nicht");

    const project = mkdtempSync(join(tmpdir(), "ck-soul-"));
    try {
      writeFileSync(join(project, "SOUL.md"), "# Lokale Seele\n- sprich plattdeutsch\n", "utf8");
      const souls = loadSouls(project, home);
      check(
        souls.length === 2 && souls[0].scope === "global" && souls[1].scope === "local",
        "Globale + lokale Seele werden geladen",
      );
      check(souls[1].content.includes("plattdeutsch"), "Lokale Seele ergänzt die globale");

      const prompt = baseSystemPrompt(project);
      check(prompt.includes("<soul>") && prompt.includes("plattdeutsch"), "Seele landet im eigenen <soul>-Block");
      check(!prompt.includes("<operating-manual>"), "Ohne AGENTS.md kein operating-manual");

      writeFileSync(join(project, "AGENTS.md"), "# Regeln\n- npm test vor dem Commit\n", "utf8");
      const withRules = baseSystemPrompt(project);
      check(
        withRules.includes("<operating-manual>") && withRules.includes("npm test vor dem Commit"),
        "AGENTS.md landet im <operating-manual>-Block",
      );
      check(withRules.indexOf("<soul>") < withRules.indexOf("<operating-manual>"), "Seele steht vor der Betriebsanleitung");

      const view = renderSoulBox(souls, { scroll: 0, status: null }, 120, 60);
      const viewText = stripAnsi(view.join("\n"));
      check(view[0].startsWith("╭─") && view.every((line) => visibleWidth(line) === 90), "SOUL-Vorschau ist eine 90-breite Box");
      check(viewText.includes("GLOBAL") && viewText.includes("LOKAL"), "Vorschau zeigt globale und lokale Seele");
      check(viewText.includes("[o]") && viewText.includes("[l]") && viewText.includes("[r]"), "Vorschau bietet Editor, lokal und Reload");
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

// 7o) MEMORY.md: globale + lokale Einträge, Prompt-Block & Verwaltungs-View.
{
  const home = mkdtempSync(join(tmpdir(), "ck-mhome-"));
  const project = mkdtempSync(join(tmpdir(), "ck-mproj-"));
  try {
    check(!existsSync(globalMemoryPath(home)), "Globale MEMORY.md fehlt zu Beginn");
    ensureGlobalMemory(home);
    check(existsSync(globalMemoryPath(home)), "Globale MEMORY.md wird angelegt");

    const added = addMemory("Antworte immer knapp", "global", project, home);
    check(added.ok && existsSync(added.path), "addMemory schreibt global");
    addMemory("Antworte immer knapp", "global", project, home);
    check(
      parseMemoryEntries(readFileSync(globalMemoryPath(home), "utf8")).length === 1,
      "Duplikate werden nicht doppelt gemerkt",
    );

    addMemory("Dieses Repo nutzt pnpm", "project", project, home);
    check(
      existsSync(projectMemoryPath(project, home)) &&
        projectMemoryPath(project, home).includes(join(".openkot", "projects")),
      "Projekt-Memory liegt im isolierten Store ~/.openkot/projects/<slug>",
    );

    const loaded = memoryEntries(project, home);
    check(loaded.length === 2, "Beide Ebenen werden geladen");
    check(loaded[0].scope === "global" && loaded[1].scope === "project", "Global kommt vor Projekt");
    check(
      memoryEntries(project, home, "project-only").every((entry) => entry.scope === "project"),
      "project-only blendet die globale Memory aus",
    );
    check(
      memoryEntries(project, home, "global-only").every((entry) => entry.scope === "global"),
      "global-only liest nur die globale Memory",
    );

    // Projekt-Profil im Repo: .openkot/MEMORY.md wird in den Prompt geladen.
    const dotMemory = join(project, ".openkot", "MEMORY.md");
    mkdirSync(join(project, ".openkot"), { recursive: true });
    writeFileSync(dotMemory, "# MEMORY.md – Projekt\n\n- Dieses Repo nutzt pnpm\n", "utf8");
    // Eigenes Home setzen: das echte ~/.openkot/MEMORY.md darf das Prompt-Budget
    // dieses Tests nicht verschieben (er prüft das Projekt-Gedächtnis im Prompt).
    const realHome = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    try {
      const prompt = baseSystemPrompt(project);
      check(
        prompt.includes("<long-term-memory>") && prompt.includes("[projekt] Dieses Repo nutzt pnpm"),
        "Gedächtnis landet im <long-term-memory>-Block",
      );
      check(prompt.includes("remember({fact"), "Prompt verweist auf das remember-Tool");
      check(prompt.includes("merk dir") && prompt.includes("✓ Gemerkt"), "Prompt enthält Merk-Regel und Bestätigung");
    } finally {
      if (realHome.HOME === undefined) delete process.env.HOME;
      else process.env.HOME = realHome.HOME;
      if (realHome.USERPROFILE === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = realHome.USERPROFILE;
    }
    rmSync(dotMemory);

    const removed = removeMemory("knapp", "global", project, home);
    check(removed.removed && memoryEntries(project, home).length === 1, "removeMemory entfernt per Teilstring");

    const state = { index: 0, mode: "list" as const, draft: "", draftScope: "global" as const, status: null };
    const view = renderMemoryBox(
      memoryEntries(project, home),
      { global: globalMemoryPath(home), project: projectMemoryPath(project, home) },
      state,
      120,
      40,
    );
    const viewText = stripAnsi(view.join("\n"));
    check(view[0].startsWith("╭─") && view.every((line) => visibleWidth(line) === 90), "Memory-View ist eine 90-breite Box");
    check(
      viewText.includes("Dieses Repo nutzt pnpm") && viewText.includes("[a]") && viewText.includes("[d]"),
      "Memory-View zeigt Einträge und Aktionen",
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(project, { recursive: true, force: true });
  }
}

// 8) /stats-Report.
{
  const stats = new SessionStats({ provider: "openai", model: "gpt-4o-mini" });
  stats.beginTurn();
  stats.noteText("Antwort");
  stats.noteUsage({ inputTokens: 500, outputTokens: 50 });
  stats.endTurn();
  const report = renderStatsReport(stats).join("\n");
  check(report.includes("SESSION-STATISTIK"), "Report hat einen Titel");
  check(report.includes("Turns"), "Report zeigt Turns");
  check(renderStatsReport(stats).every((line) => visibleWidth(line) <= 78), "Report passt in die Breite");
}

// 9) Session-Store (JSON unter einem Temp-Verzeichnis).
{
  const dir = mkdtempSync(join(tmpdir(), "ck-sessions-"));
  try {
    const record = createSession({ provider: "ollama", model: "qwen2.5-coder" });
    record.title = "Testchat";
    record.messages = [{ role: "user", content: "hallo" }];
    record.transcript = ["hallo"];
    saveSession(record, dir);

    const loaded = loadSession(record.id, dir);
    check(loaded?.title === "Testchat", "Session wird als JSON gespeichert und geladen");
    check(loaded?.messages.length === 1, "Nachrichten überleben den Roundtrip");
    check(listSessions(dir).length === 1, "Session erscheint in der Liste");
    check(deleteSession(record.id, dir), "Session lässt sich löschen");
    check(listSessions(dir).length === 0, "Liste ist danach leer");
    check(titleFromMessage("  Bitte erkläre diese Datei  ").includes("erkläre"), "Titel kommt aus der Nachricht");
    check(titleFromMessage("x".repeat(100)).endsWith("…"), "Lange Titel werden gekürzt");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// 10) Kontext-Kompression ab 80 %.
{
  const message = (role: "user" | "assistant", size: number) => ({ role, content: "x".repeat(size) }) as const;
  const messages = [
    message("user", 800),
    message("assistant", 800),
    message("user", 800),
    message("assistant", 800),
    message("user", 800),
  ];
  const below = compressMessages(messages, 100_000);
  check(below.result === null && below.messages.length === 5, "Unter 80 % bleibt der Verlauf unangetastet");

  const compressed = compressMessages(messages, 900);
  check(compressed.result !== null, "Ab 80 % wird komprimiert");
  check(compressed.result!.removed > 0, "Es werden Nachrichten entfernt");
  check(compressed.messages.length < messages.length, "Der Verlauf wird kürzer");
  check(compressed.messages[0].role === "user", "Zusammenfassung beginnt als User-Nachricht");
  check(JSON.stringify(compressed.messages[0]).includes("Kontext komprimiert"), "Zusammenfassung ist markiert");
  check(estimateMessageTokens(compressed.messages) < estimateMessageTokens(messages), "Schätzung sinkt");

  // Tool-Paare bleiben zusammen: die behaltene Sektion startet bei einer User-Nachricht.
  const withTool = [
    { role: "user", content: "frage eins" },
    { role: "assistant", content: [{ type: "tool-call", toolCallId: "1", toolName: "readFile", input: { path: "x" } }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "1", toolName: "readFile", output: { type: "text", value: "y".repeat(800) } }] },
    { role: "user", content: "frage zwei" },
  ] as Parameters<typeof compressMessages>[0];
  const toolCompressed = compressMessages(withTool, 250);
  check(toolCompressed.result !== null, "Tool-Verlauf wird komprimiert");
  check(toolCompressed.messages[1]?.role === "user", "Kein verwaistes Tool-Ergebnis nach der Kompression");
}

// 11) Smart Context: @-Mentions & Auto-Kontext in einem Temp-Repo.
{
  const dir = mkdtempSync(join(tmpdir(), "ck-smart-"));
  const previousCwd = process.cwd();
  try {
    execFileSync("git", ["init", "-q"], { cwd: dir });
    mkdirSync(join(dir, "src", "deep"), { recursive: true });
    writeFileSync(join(dir, "src", "AppController.cs"), "class AppController {}\n", "utf8");
    writeFileSync(join(dir, "src", "deep", "Engine.ts"), "export const engine = 1;\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: dir });
    process.chdir(dir);

    const files = ["src/AppController.cs", "src/deep/Engine.ts"];
    check(matchMention(files, "AppController.cs")[0] === "src/AppController.cs", "Exakter Suffix-Treffer zuerst");
    check(matchMention(files, "src/").length === 2, "Verzeichnis-Token listet Dateien");
    check(matchMention(files, "engine")[0] === "src/deep/Engine.ts", "Teilstring-Suche ist case-insensitiv");
    check(matchMention(files, "gibtsnicht").length === 0, "Kein Treffer bleibt leer");

    const expanded = expandMentions("erkläre @AppController.cs", dir);
    check(expanded.prompt.includes("<smart-context"), "Mention wird als Smart Context angehängt");
    check(expanded.prompt.includes("class AppController"), "Dateiinhalt steckt im Prompt");
    check(expanded.attachments.length === 1 && expanded.attachments[0].tokens > 0, "Token-Vorschau wird berechnet");
    check(expandMentions("nur so", dir).attachments.length === 0, "Ohne Mention keine Anhänge");

    writeFileSync(join(dir, "src", "AppController.cs"), "class AppController { int x; }\n", "utf8");
    const auto = collectAutoContext("was ist im projekt geändert?", dir);
    check(auto.text.includes("Git-Status"), "Auto-Kontext enthält den Git-Status");
    check(auto.tokens > 0, "Auto-Kontext schätzt Tokens");
    check(collectAutoContext("hallo wie gehts", dir).text === "", "Chit-Chat sammelt keinen Kontext");
  } finally {
    process.chdir(previousCwd);
    rmSync(dir, { recursive: true, force: true });
  }
}

// 12) JSON-Tool-Call-Fallback.
{
  check(JSON.stringify(parseLooseJson("{a: 1,}")) === JSON.stringify({ a: 1 }), "Trailing comma wird repariert");
  check(JSON.stringify(parseLooseJson("```json\n{\"a\": 2}\n```")) === JSON.stringify({ a: 2 }), "Codefence wird entfernt");
  check(parseLooseJson("kein json") === null, "Unreparierbar bleibt null");

  const tools = { readFile: {}, writeFile: {} };
  const wrongName = repairJsonToolCall({
    toolCall: { toolCallId: "1", toolName: "read_file", input: JSON.stringify({ name: "readFile", arguments: { path: "x.ts" } }) },
    tools,
  });
  check(wrongName?.toolName === "readFile", "Unbekannter Toolname wird aus dem JSON ersetzt");
  check(wrongName?.input === JSON.stringify({ path: "x.ts" }), "Argumente werden übernommen");

  const brokenJson = repairJsonToolCall({
    toolCall: { toolCallId: "2", toolName: "readFile", input: "{path: 'y.ts'}" },
    tools,
  });
  check(brokenJson?.input === JSON.stringify({ path: "y.ts" }), "Kaputtes JSON wird repariert");

  const validJson = repairJsonToolCall({
    toolCall: { toolCallId: "3", toolName: "readFile", input: JSON.stringify({ path: "ok.ts" }) },
    tools,
  });
  check(validJson === null, "Gültige Calls werden nicht angefasst");
}

// 13) Ghost-Text in der Eingabe-Card.
{
  const fakeTerm = (columns: number, rows: number) =>
    ({ size: () => ({ columns, rows }), takeResized: () => false }) as unknown as Terminal;
  const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
  const screen = new Screen(fakeTerm(110, 28), stats, { title: "Ghost" });

  screen.setGhost("Änderungen jetzt mit /check prüfen");
  check(stripAnsi(screen.compose().join("\n")).includes("Änderungen jetzt mit /check prüfen"), "Ghost-Text erscheint bei leerer Eingabe");

  screen.setInput("abc", 3);
  screen.setGhost("def");
  check(stripAnsi(screen.compose().join("\n")).includes("abcdef"), "Ghost-Text hängt hinter dem Cursor");

  screen.setGhost(null);
  check(!stripAnsi(screen.compose().join("\n")).includes("abcdef"), "Ohne Ghost bleibt nur die Eingabe");
}

// 14) Completion: Slash, @ und Follow-up.
{
  const slash = slashCompletion("/co");
  check(slash !== null, "Slash-Prefix findet Commands");
  check(slash!.matches.includes("commit") && slash!.matches.includes("commands"), "Mehrere Commands matchen");
  check(slash!.completed === "/commands", "Erster Match wird vervollständigt");
  check(slash!.ghost === "mmands", "Ghost-Text ist der Rest des Commands");
  check(slashCompletion("/zzz") === null, "Unbekannter Prefix bleibt null");
  check(slashCompletion("/stats jetzt") === null, "Mit Leerzeichen keine Completion");

  const files = ["src/AppController.cs", "src/deep/Engine.ts"];
  const mention = mentionCompletion("@App", 4, files);
  check(mention?.completed === "@src/AppController.cs", "@-Completion setzt den Pfad ein");
  check(mentionCompletion("@", 1, files) === null, "Leeres @-Token hat keine Completion");

  check(suggestFollowUp({ wroteFiles: 2, ranCommands: 0, toolCalls: 3, hadError: false }).includes("/check"), "Nach Dateiänderungen kommt /check als Vorschlag");
  check(suggestFollowUp({ wroteFiles: 0, ranCommands: 1, toolCalls: 1, hadError: false }).length > 0, "Nach Commands gibt es einen Vorschlag");
  check(suggestFollowUp({ wroteFiles: 0, ranCommands: 0, toolCalls: 0, hadError: true }).length > 0, "Nach Fehlern gibt es einen Vorschlag");
}

// 15. Provider-Invarianten (inkl. OpenRouter & Custom).
{
  check(
    PROVIDERS.includes("groq") && PROVIDERS.includes("openrouter") && PROVIDERS.includes("custom"),
    "Groq, OpenRouter und Custom sind Provider",
  );
  check(PROVIDERS.every((provider) => (DEFAULT_MODELS[provider] ?? "").length > 0), "Jeder Provider hat ein Default-Modell");
}

// 16) Tasten-Parsing: Pfeile, Ctrl, Paste, Umlaute und Emoji.
{
  const term = new Terminal();
  const written: string[] = [];
  const originalWrite = process.stdout.write.bind(process.stdout);
  (process.stdout as unknown as { write: unknown }).write = (chunk: unknown) => {
    written.push(String(chunk));
    return true;
  };
  try {
    term.enter();
    const feed = (data: string) => {
      process.stdin.emit("data", Buffer.from(data, "utf8"));
      return term.nextKey();
    };

    check((await feed("\x1b[A"))?.name === "up", "Pfeil hoch");
    check((await feed("\x1b[B"))?.name === "down", "Pfeil runter");
    check((await feed("\x1b[3~"))?.name === "delete", "Entf-Taste");
    check((await feed("\r"))?.name === "enter", "Enter");
    check((await feed("\n"))?.name === "newline", "Ctrl+J ist Newline");
    check((await feed("\x7f"))?.name === "backspace", "Backspace");
    check((await feed("\x03"))?.name === "ctrl-c", "Ctrl+C");
    check((await feed("\x10"))?.name === "ctrl-p", "Ctrl+P");
    check((await feed("\x08"))?.name === "ctrl-backspace", "Ctrl+Backspace");
    check((await feed("\x1b[1;5D"))?.name === "ctrl-left", "Ctrl+Left");
    check((await feed("\x1b[1;5C"))?.name === "ctrl-right", "Ctrl+Right");
    check((await feed("\x1b[3;5~"))?.name === "ctrl-delete", "Ctrl+Delete");
    check((await feed("\x1b[6;5~"))?.name === "ctrl-page-down", "Ctrl+PageDown");
    check((await feed("\x1b[1;2A"))?.name === "shift-up", "Shift+Up markiert");
    check((await feed("\x1b[1;2B"))?.name === "shift-down", "Shift+Down markiert");
    check((await feed("\x1b[1;2H"))?.name === "shift-home", "Shift+Pos1 markiert bis zum Zeilenanfang");
    check((await feed("\x1b[1;2F"))?.name === "shift-end", "Shift+Ende markiert bis zum Zeilenende");
    check((await feed("\x1b[1;6D"))?.name === "ctrl-shift-left", "Ctrl+Shift+Left markiert wortweise");
    check((await feed("\x1b[1;6C"))?.name === "ctrl-shift-right", "Ctrl+Shift+Right markiert wortweise");
    term.setMouseMotion(true);
    check(written.join("").includes("\x1b[?1002h"), "Motion-Meldungen lassen sich für den Thumb-Zug einschalten");
    term.setMouseMotion(false);
    check(written.join("").includes("\x1b[?1002l"), "Motion-Meldungen werden danach wieder abgeschaltet");
    const mouseOnCount = (): number => written.join("").split("\x1b[?1000h\x1b[?1006h").length - 1;
    const beforeEnsure = mouseOnCount();
    term.ensureMouseTracking();
    check(mouseOnCount() === beforeEnsure + 1, "ensureMouseTracking aktiviert das Maus-Tracking erneut");
    const altOne = await feed("\x1b1");
    check(altOne?.name === "alt" && altOne.text === "1", "Alt+1 kommt als Alt-Key an");
    const mouseKey = await feed("\x1b[<0;5;1M");
    check(
      mouseKey?.name === "mouse" && mouseKey.mouse?.x === 5 && mouseKey.mouse?.y === 1 && !mouseKey.mouse?.release,
      "SGR-Maus wird geparst",
    );
    const mouseUp = await feed("\x1b[<0;5;1m");
    check(mouseUp?.name === "mouse" && mouseUp.mouse?.release === true, "Maus-Release wird erkannt");

    const umlaut = await feed("ä");
    check(umlaut?.name === "char" && umlaut.text === "ä", "Umlaut kommt als Zeichen an");
    const emoji = await feed("👍");
    check(emoji?.name === "char" && emoji.text === "👍", "Emoji bleibt ein Graphem");

    const paste = await feed("\x1b[200~hallo\nwelt\x1b[201~");
    check(paste?.name === "paste" && paste.text === "hallo\nwelt", "Bracketed Paste wird erkannt");
    check(written.join("").includes("\x1b[?1049h"), "Alt-Screen wird betreten");
    check(
      written.join("").includes("\x1b[?1049h\x1b[?25l\x1b[2J\x1b[H"),
      "Start betritt den Alt-Screen in fester Reihenfolge (Alt-Screen, Cursor aus, leeren, Home)",
    );
    const altEntries = (): number => written.join("").split("\x1b[?1049h").length - 1;
    const mouseEntries = (): number => written.join("").split("\x1b[?1000h\x1b[?1006h").length - 1;
    const altBefore = altEntries();
    const mouseBefore = mouseEntries();
    term.ensureTerminalMode();
    check(altEntries() === altBefore + 1, "ensureTerminalMode betritt den Alt-Screen erneut");
    check(mouseEntries() === mouseBefore + 1, "ensureTerminalMode aktiviert das Maus-Tracking erneut");
    term.setMouseMotion(true);
    term.ensureTerminalMode();
    check(written.at(-1)?.includes("\x1b[?1002h") === true, "ensureTerminalMode lässt einen laufenden Thumb-Zug aktiv");
    term.setMouseMotion(false);

    term.dispose();
    const restore = written.join("");
    check(
      ["\x1b[?1003l", "\x1b[?1002l", "\x1b[?1000l", "\x1b[?1006l", "\x1b[?2004l", "\x1b[?25h", "\x1b[?1049l"].every(
        (sequence) => restore.includes(sequence),
      ),
      "Beim Beenden wird das Terminal vollständig zurückgesetzt (Maus, Paste, Cursor, Alt-Screen)",
    );
  } finally {
    term.dispose();
    process.stdin.pause();
    (process.stdout as unknown as { write: typeof originalWrite }).write = originalWrite;
  }
}

// 17) Terminal-Cleanup: ohne betretenen Alt-Screen bleibt stdout unangetastet.
{
  const written: string[] = [];
  const originalWrite = process.stdout.write.bind(process.stdout);
  (process.stdout as unknown as { write: unknown }).write = (chunk: unknown) => {
    written.push(String(chunk));
    return true;
  };
  const removeGuards = installTerminalGuards();
  try {
    restoreTerminal();
  } finally {
    removeGuards();
    (process.stdout as unknown as { write: typeof originalWrite }).write = originalWrite;
  }
  check(written.length === 0, "restoreTerminal schreibt nichts, wenn die TUI nie gestartet wurde");
}

// 18) Rückfrage-Karte (askUser): mehrstufig, Ziffern, Sonstiges, Maus.
{
  const state = createAskState([
    {
      question: "Welchen Stil soll die Seite haben?",
      options: [{ label: "Schlicht" }, { label: "Verspielt", description: "mit Farbe und Icons" }],
    },
    { question: "Welche Sprache?", options: [{ label: "Deutsch" }, { label: "Englisch" }] },
    { question: "Fertig?", options: [{ label: "Ja" }, { label: "Nein" }] },
  ]);
  const panel = renderAskPanel(state, 80);
  const text = panel.lines.map((line) => stripAnsi(line)).join("\n");
  check(text.includes("1/3"), "Karte zeigt den Fortschritt 1/3");
  check(text.includes("Welchen Stil") && text.includes("Seite haben"), "Frage wird umbrochen angezeigt");
  check(text.includes("Verspielt") && text.includes("mit Farbe und Icons"), "Option zeigt Titel und Beschreibung");
  check(text.includes("[1]") && text.includes("[2]") && text.includes("[3]"), "Optionen tragen Ziffern-Badges");
  check(text.includes("Sonstiges") && text.includes("Gib hier deine eigene Antwort ein"), "Sonstiges-Feld ist da");
  check(text.includes("[Überspringen]") && text.includes("[Weiter]"), "Fußzeile hat Überspringen und Weiter");

  // Ziffer wählt, Pfeile navigieren, Enter übernimmt und springt zur nächsten Frage.
  handleAskKey(state, { name: "char", text: "2" });
  check(state.selected === 1, "Zifferntaste wählt die Option");
  handleAskKey(state, { name: "down" });
  check(state.selected === 2, "Pfeil runter geht zu Sonstiges");
  handleAskKey(state, { name: "up" });
  const first = handleAskKey(state, { name: "enter" });
  check(first === null && state.index === 1 && state.answers[0] === "Verspielt", "Enter übernimmt und springt zu 2/3");

  // Sonstiges: Enter fokussiert, Tippen landet im Feld, Esc verlässt es, Enter sendet.
  handleAskKey(state, { name: "down" });
  handleAskKey(state, { name: "down" });
  handleAskKey(state, { name: "enter" });
  check(state.editingCustom, "Enter auf Sonstiges fokussiert das Feld");
  handleAskKey(state, { name: "char", text: "Mix" });
  check(state.custom[1] === "Mix", "Tippen landet im Sonstiges-Feld");
  handleAskKey(state, { name: "escape" });
  check(!state.editingCustom, "Esc verlässt das Feld wieder");
  handleAskKey(state, { name: "enter" });
  handleAskKey(state, { name: "enter" });
  check(state.index === 2 && state.answers[1] === "Mix", "Freie Antwort wird übernommen");

  // Überspringen der letzten Frage schließt die Karte strukturiert ab.
  const skipped = skipAsk(state);
  check(skipped?.type === "done" && skipped.answers[2] === null, "Überspringen schließt mit offener Antwort ab");
  const formatted = formatAskResult(state.questions, skipped?.type === "done" ? skipped.answers : []);
  check(formatted.includes("<antworten>") && formatted.includes("→ Verspielt"), "Ergebnis ist strukturiert fürs Modell");

  // Maus-Hit-Boxen: Option, Sonstiges und Weiter-Button.
  const mouseState = createAskState([{ question: "Weiter?", options: [{ label: "Ja" }, { label: "Nein" }] }]);
  const mouseHits = renderAskPanel(mouseState, 80).hits;
  check(mouseHits.some((hit) => hit.target === "option"), "Optionen haben Hit-Boxes");
  const customHit = mouseHits.find((hit) => hit.target === "custom");
  check(customHit !== undefined, "Sonstiges hat eine Hit-Box");
  check(mouseHits.some((hit) => hit.target === "continue"), "Weiter-Button hat eine Hit-Box");
  applyAskHit(mouseState, customHit!);
  check(mouseState.editingCustom, "Mausklick auf Sonstiges fokussiert das Feld");

  // Eingebettet in den Screen: Karte dockt über der Eingabe an, Treffer nutzen echte Zeilen.
  const fakeTerm = (columns: number, rows: number) =>
    ({ size: () => ({ columns, rows }), takeResized: () => false }) as unknown as Terminal;
  const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
  const screen = new Screen(fakeTerm(80, 30), stats, { title: "Ask" });
  screen.writeLine("Hallo");
  screen.setAskState(createAskState([{ question: "Weiter?", options: [{ label: "Ja" }, { label: "Nein" }] }]));
  const frame = screen.compose().map((line) => stripAnsi(line));
  const optionRow = frame.findIndex((row) => row.includes("Ja") && row.includes("[1]"));
  check(optionRow > 0, "Rückfrage-Karte erscheint im Layout");
  check(screen.askHitAt(3, optionRow)?.target === "option", "Maus-Treffer nutzt die echte Kartenposition");
  screen.setAskState(null);
  check(
    !screen.compose().map((line) => stripAnsi(line)).some((row) => row.includes("Sonstiges")),
    "Karte lässt sich wieder ausblenden",
  );
}

// 19) Kindprozesse: alles läuft über den zentralen Helfer (windowsHide).
{
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".ts")) files.push(full);
    }
  };
  walk(join(process.cwd(), "src"));
  const offenders = files.filter((file) => {
    if (file.endsWith(join("lib", "proc.ts")) || file.endsWith(join("lib", "procHook.ts"))) return false;
    return /from "(node:child_process|cross-spawn)"/.test(readFileSync(file, "utf8"));
  });
  check(files.length > 50, "Quellbaum wird vollständig durchsucht");
  check(
    offenders.length === 0,
    `Alle Kindprozesse laufen über src/lib/proc.ts (windowsHide) – direkt: ${offenders.join(", ")}`,
  );
}

// 20) Prozess-Policy: PATH-Lookup in Node, keine Shell-Fenster.
{
  check(resolveOnPath("node") !== null, "PATH-Lookup findet node ohne Subprozess");
  check(resolveOnPath("openkot-gibt-es-definitiv-nicht") === null, "Unbekanntes Kommando liefert null");

  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".ts")) files.push(full);
    }
  };
  walk(join(process.cwd(), "src"));
  const sources = files.map((file) => ({ file, text: readFileSync(file, "utf8") }));
  const shellTrue = sources.filter(({ text }) => /shell:\s*true/.test(text));
  check(shellTrue.length === 0, `Kein shell:true mehr: ${shellTrue.map((entry) => entry.file).join(", ")}`);
  const finders = sources.filter(({ text }) => /["'](where|which)["']/.test(text));
  check(finders.length === 0, `Kein where/which-Subprozess mehr: ${finders.map((entry) => entry.file).join(", ")}`);
  const powershell = sources.filter(({ text }) => /["'](powershell|pwsh)(\.exe)?["']/i.test(text));
  const exposed = powershell.filter(
    ({ text }) => !/-NoProfile/.test(text) || !/-NonInteractive/.test(text) || !/-WindowStyle/.test(text),
  );
  check(exposed.length === 0, `PowerShell-Aufrufe laufen versteckt: ${exposed.map((entry) => entry.file).join(", ")}`);
  const hardware = sources.find(({ file }) => file.endsWith(join("lib", "hardwareScan.ts")))?.text ?? "";
  check(!/["']powershell(\.exe)?["']/i.test(hardware), "Hardware-Scan startet kein PowerShell mehr");
}

// 23) Shell-Guard: Hintergrundarbeit startet nie powershell/cmd.
{
  check(isShellCommand("powershell.exe") && isShellCommand("cmd") && !isShellCommand("git"), "Shell-Kommandos werden erkannt");
  check(
    backgroundShellError("powershell.exe", { background: true }) !== null,
    "Hintergrund-Scan darf keine Shell starten",
  );
  check(
    backgroundShellError("powershell.exe", {}) === null,
    "Explizite User-Commands dürfen weiter PowerShell nutzen",
  );
  check(backgroundShellError("git", { background: true }) === null, "Normale Programme sind im Hintergrund erlaubt");
}

// 21) Zwischenablage-Cache: wiederholtes Paste spawnt keinen neuen Prozess.
{
  const calls: string[] = [];
  const run = (command: string, args: string[]): { status: number | null; stdout: string } => {
    calls.push(`${command} ${args.join(" ")}`);
    const isText = args.some((arg) => arg.includes("Get-Clipboard"));
    return { status: isText ? 0 : 1, stdout: isText ? "Hallo" : "" };
  };
  clearClipboardCache();
  const first = readClipboardCached("C:\\tmp", { now: () => 1000, deps: { platform: "win32", run } });
  const second = readClipboardCached("C:\\tmp", { now: () => 1100, deps: { platform: "win32", run } });
  check(first.text === "Hallo" && second.text === "Hallo", "Clipboard-Text kommt aus dem Cache");
  check(calls.length === 2, "Zweiter Paste innerhalb der TTL startet keinen PowerShell-Prozess");
  readClipboardCached("C:\\tmp", { now: () => 2000, deps: { platform: "win32", run } });
  check(calls.length === 4, "Nach Ablauf der TTL wird neu gelesen");

  // Bracketed Paste liefert den Text im Stream – kein zusätzlicher Clipboard-Aufruf.
  const chatSource = readFileSync(join(process.cwd(), "src", "tui", "chat.ts"), "utf8");
  const marker = chatSource.indexOf("Mehrzeiliges Einfügen bleibt mehrzeilig");
  const snippet = marker >= 0 ? chatSource.slice(marker, marker + 500) : "";
  check(snippet.length > 0 && !snippet.includes("pasteFromClipboard"), "Bracketed Paste liest die Zwischenablage nicht extra");
}

// 21b) Aktive Größenabfrage: getWindowSize schlägt veraltete columns/rows.
{
  const fakeStream = (windowSize: unknown, columns: number, rows: number): NodeJS.WriteStream =>
    ({
      getWindowSize: windowSize === undefined ? undefined : () => windowSize,
      columns,
      rows,
    }) as unknown as NodeJS.WriteStream;
  const fresh = readTerminalSize(fakeStream([140, 42], 80, 24));
  check(fresh.columns === 140 && fresh.rows === 42, "getWindowSize gewinnt gegen veraltete columns/rows");
  const fallback = readTerminalSize(fakeStream(undefined, 90, 25));
  check(fallback.columns === 90 && fallback.rows === 25, "Ohne getWindowSize zählen columns/rows");
  const broken = readTerminalSize({
    getWindowSize: () => {
      throw new Error("Konsole kurz nicht abfragbar");
    },
    columns: 0,
    rows: 0,
  } as unknown as NodeJS.WriteStream);
  check(broken.columns === 80 && broken.rows === 24, "Kaputte/leere Werte fallen auf 80x24 zurück");
}

// 22) Resize: voller Diff-Reset und Neuzeichnen auf der neuen Breite.
{
  let columns = 60;
  const term = {
    size: () => ({ columns, rows: 20 }),
    takeResized: () => false,
  } as unknown as Terminal;
  const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" });
  const screen = new Screen(term, stats, { title: "Resize" });
  screen.writeLine("Hallo");
  const written: string[] = [];
  const originalWrite = process.stdout.write.bind(process.stdout);
  (process.stdout as unknown as { write: unknown }).write = (chunk: unknown) => {
    written.push(String(chunk));
    return true;
  };
  try {
    screen.renderNow();
    written.length = 0;
    columns = 120;
    screen.resetView();
    const output = written.join("");
    check(output.includes("\x1b[2J\x1b[3J\x1b[H"), "Resize leert den Bildschirm inklusive Scrollback");
    check(
      screen.compose().every((line) => visibleWidth(line) === 120),
      "Layout nutzt nach dem Resize die volle neue Breite",
    );

    // Live-Poll: columns/rows werden bei JEDEM Frame frisch gelesen –
    // ohne resize-Event und ohne takeResized().
    written.length = 0;
    columns = 90;
    screen.renderNow();
    check(
      written.join("").includes("\x1b[2J\x1b[3J\x1b[H"),
      "Größenänderung ohne Event erzwingt ebenfalls einen Voll-Reset",
    );
    check(
      screen.compose().every((line) => visibleWidth(line) === 90),
      "Auch danach füllt jede Zeile exakt die neue Breite",
    );
  } finally {
    (process.stdout as unknown as { write: typeof originalWrite }).write = originalWrite;
  }
}

// 24) Globaler child_process-Hook: windowsHide + Diagnose auch für Direktaufrufe.
{
  const dir = mkdtempSync(join(tmpdir(), "ck-hook-"));
  const logPath = join(dir, "spawn.log");
  // Wie ein ESM-/CJS-Import VOR dem Patch: die Funktion wurde schon gebunden.
  const capturedSpawn = childProcess.spawn;
  const requireCjs = createRequire(import.meta.url);
  const capturedRequireSpawn = (): typeof childProcess.spawn =>
    (requireCjs("node:child_process") as typeof childProcess).spawn;
  try {
    installProcessHook({ platform: "win32", logPath, maxLines: 50 });
    const result = childProcess.spawnSync(process.execPath, ["-e", "process.exit(0)"], { stdio: "inherit" });
    check(result.status === 0, "Gepatchter Direktaufruf startet normal");
    const log = readFileSync(logPath, "utf8");
    check(log.includes("hide=an") && log.includes("shell=aus"), "Direkter spawn bekommt windowsHide und shell:false");
    check(log.includes("stdio=ignore,pipe,pipe"), "Geerbtes stdio wird für Hintergrundprozesse ersetzt");
    check(log.includes(process.execPath), "Diagnose-Log nennt das gestartete Binary");

    // Tiefster Patch: ChildProcess.prototype.spawn greift auch für bereits
    // gebundene ESM-/CJS-Importe (vor dem Hook geladen).
    const esmChild = capturedSpawn(process.execPath, ["-e", "process.exit(0)"], {});
    await new Promise<void>((resolve) => esmChild.on("exit", () => resolve()));
    check(
      readFileSync(logPath, "utf8").includes("detached=aus") && readFileSync(logPath, "utf8").includes("hide=an"),
      "Vorgebundener ESM-spawn läuft durch den Prototype-Patch",
    );
    const cjsChild = capturedRequireSpawn()(process.execPath, ["-e", "process.exit(0)"], {});
    await new Promise<void>((resolve) => cjsChild.on("exit", () => resolve()));
    check(readFileSync(logPath, "utf8").includes("hide=an"), "CJS-require-spawn läuft durch den Prototype-Patch");

    // String-stdio "inherit" kommt auf dieser Ebene roh an (getValidStdio läuft
    // erst im Original-spawn) – der Patch muss auch den ersetzen.
    const inheritChild = capturedSpawn(process.execPath, ["-e", "process.exit(0)", "proto-inherit"], {
      stdio: "inherit",
    });
    await new Promise<void>((resolve) => inheritChild.on("exit", () => resolve()));
    const inheritLine =
      readFileSync(logPath, "utf8")
        .split(/\r?\n/)
        .find((line) => line.includes("proto-inherit")) ?? "";
    check(
      inheritLine.includes("hide=an") && inheritLine.includes("stdio=ignore,pipe,pipe"),
      "Vorgebundener spawn mit stdio inherit verliert die Konsole",
    );

    // MCP-stdio braucht stdin als Pipe – explizite Pipes bleiben unangetastet.
    const mcpChild = capturedSpawn(process.execPath, ["-e", "process.exit(0)", "proto-mcp"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    mcpChild.stdin?.end();
    await new Promise<void>((resolve) => mcpChild.on("exit", () => resolve()));
    const mcpLine =
      readFileSync(logPath, "utf8")
        .split(/\r?\n/)
        .find((line) => line.includes("proto-mcp")) ?? "";
    check(mcpLine.includes("stdio=pipe,pipe,pipe"), "MCP-stdio behält stdin als Pipe (kein ignore)");

    for (let i = 0; i < 60; i++) childProcess.spawnSync(process.execPath, ["-e", "process.exit(0)"]);
    check(readFileSync(logPath, "utf8").trim().split(/\r?\n/).length === 50, "Diagnose-Log rotiert auf max. 50 Zeilen");
  } finally {
    uninstallProcessHook();
    rmSync(dir, { recursive: true, force: true });
  }
}

// 25) Erststart-Assistent: Render, Tasten und Maus-Hitboxen.
{
  const state = createOnboardingState(
    { ollamaRunning: true, ollamaModels: ["qwen2.5-coder:7b", "llama3.2"], cloudProviders: ["Groq"] },
    "pro",
  );
  const { lines, hits } = renderOnboarding(state, 100);
  const text = lines.map((line) => stripAnsi(line)).join("\n");
  check(text.includes("WILLKOMMEN"), "Willkommens-Karte hat einen Titel");
  check(text.includes("Ollama läuft") && text.includes("2 Modelle"), "Ollama-Status wird gezeigt");
  check(text.includes("Groq"), "Erkannte Cloud-Anbieter stehen drauf");
  check(
    text.includes("Lokal auf diesem PC starten") &&
      text.includes("Cloud-Anbieter verbinden") &&
      text.includes("Später entscheiden"),
    "Alle drei Startwege sind da",
  );
  check(text.includes("Sachlich & Direkt") && text.includes("Locker mit Humor"), "Schreibstil ist wählbar");

  check(handleOnboardingKey(state, { name: "down" }) === null && state.index === 1, "Pfeil runter wählt den nächsten Weg");
  check(handleOnboardingKey(state, { name: "enter" })?.type === "cloud", "Enter startet den Cloud-Weg");
  state.index = 3;
  const tone = handleOnboardingKey(state, { name: "right" });
  check(tone?.type === "tone" && selectedTone(state) === "balanced", "Schreibstil lässt sich wechseln");
  check(handleOnboardingKey(state, { name: "escape" })?.type === "later", "Esc entscheidet später");
  check(bestLocalModel(["llama3.2", "qwen2.5-coder:7b"]) === "qwen2.5-coder:7b", "Coder-Modell wird bevorzugt");

  const optionHit = hits.find((hit) => hit.target === "option" && hit.index === 0);
  check(
    optionHit !== undefined && onboardingHitAt(hits, 3, optionHit.row)?.index === 0,
    "Optionen haben Maus-Hitboxen",
  );
}

// 26) Slash-Menü: Filter, zyklische Auswahl und Rendering.
{
  const all = slashMenuItems(["plan", "build", "models", "exit"], "");
  check(all.length === 4 && all[0].command === "plan", "Leeres Präfix zeigt alle Befehle");
  check(all.every((item) => item.description.length > 0), "Befehle haben eine deutsche Erklärung");
  check(slashMenuItems(["plan", "build"], "/bu")[0]?.command === "build", "Präfix filtert Befehle");
  check(slashMenuItems(["plan", "build"], "/mo").length === 0, "Unpassendes Präfix filtert");
  check(moveSlashIndex(0, -1, 3) === 2 && moveSlashIndex(2, 1, 3) === 0, "Auswahl bewegt sich zyklisch");
  const rendered = renderSlashMenu(slashMenuItems(["plan", "build"], ""), 1).map((line) => stripAnsi(line));
  check(rendered[1].includes("▸ /build"), "Ausgewählter Befehl ist markiert");
}

console.log(`\n✓ ${checks} Checks bestanden`);
