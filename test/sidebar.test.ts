import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import chalk from "chalk";
import { DEFAULT_MODELS, PROVIDERS, type CkConfig } from "../src/agent/config.js";
import { compressMessages, estimateMessageTokens } from "../src/agent/compress.js";
import { parsePullLine } from "../src/agent/ollama.js";
import { collectAutoContext, expandMentions, matchMention } from "../src/agent/smartContext.js";
import { parseLooseJson, repairJsonToolCall } from "../src/agent/toolRepair.js";
import { createSession, deleteSession, listSessions, loadSession, saveSession, titleFromMessage } from "../src/session/store.js";
import { padAnsi, stripAnsi, truncateAnsi, visibleWidth, wrapAnsi } from "../src/tui/ansi.js";
import { renderBox } from "../src/tui/box.js";
import { mentionCompletion, slashCompletion, suggestFollowUp } from "../src/tui/completion.js";
import { lineEnd, lineStart, nextWordBoundary, previousWordBoundary, verticalTarget } from "../src/tui/editor.js";
import {
  CLOUD_OFFERS,
  createHubState,
  CURATED_OLLAMA_MODELS,
  formatBytes,
  hubEntries,
  progressBar,
  renderModelHub,
} from "../src/tui/modelHub.js";
import {
  isFreeOpenCodeModel,
  normalizeOpenCodeBaseURL,
  openCodeModelEntries,
  parseOpenCodeModelsOutput,
  parseOpenCodeSources,
  prettyModelName,
} from "../src/tui/opencodeImport.js";
import { filterPaletteActions, PALETTE_ACTIONS, renderPaletteBox } from "../src/tui/palette.js";
import { Screen } from "../src/tui/screen.js";
import {
  contextBar,
  contextLimit,
  formatClock,
  formatDuration,
  formatTokens,
  modelPrice,
  sparkline,
  SessionStats,
} from "../src/tui/stats.js";
import { renderSidebarPanel, renderStatsReport, SIDEBAR_WIDTH } from "../src/tui/sidebar.js";
import { renderTabBar, tabHitAt, TAB_BAR_HEIGHT } from "../src/tui/tabs.js";
import { Terminal } from "../src/tui/term.js";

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
  check(text.includes("SPEED"), "Panel hat eine Speed-Sektion");
  check(text.includes("DIENSTE"), "Panel hat eine Dienste-Sektion");
  check(text.includes("Mein Chat"), "Panel zeigt den Session-Titel");
  check(text.includes("Ollama"), "Panel zeigt Dienste");
  check(text.includes("● Ripgrep"), "Panel zeigt rote Punkte für Offline-Dienste");
  check(lines.every((line) => visibleWidth(line) === SIDEBAR_WIDTH), "Panel-Zeilen sind exakt 38 breit");
}

// 3) Kontext-Balken & Sparkline.
{
  check(contextBar(0, 10) === "▱▱▱▱▱▱▱▱▱▱", "Balken 0%");
  check(contextBar(50, 10) === "▰▰▰▰▰▱▱▱▱▱", "Balken 50%");
  check(contextBar(150, 10) === "▰▰▰▰▰▰▰▰▰▰", "Balken clamped bei >100%");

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
  check(stats.costLabel() === "$0.00 (lokal)", "Ollama-Kosten lokal");
  stats.reset();
  check(stats.turns === 0 && stats.contextTokens === 0, "reset nullt die Session");
}

// 6) ANSI-Helfer.
{
  const wrapped = wrapAnsi(chalk.red("abcdefghij"), 4);
  check(wrapped.length === 3, "Umbrechen ergibt drei Zeilen");
  check(wrapped.every((line) => visibleWidth(line) <= 4), "Umbrochene Zeilen passen in die Breite");
  check(truncateAnsi(chalk.green("abcdef"), 3).endsWith("\x1b[0m"), "Gekürzter Text bekommt einen Reset");
  check(visibleWidth(padAnsi("abc", 10)) === 10, "Auffüllen auf Wunschbreite");
  check(stripAnsi(chalk.red("x")).trim() === "x", "stripAnsi entfernt Codes");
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

// 7b) User-Karten: volle Panelbreite, dunkler Grund, Padding oben/unten, 2 Spalten Seitenabstand.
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
  check(rows[cardIndex].startsWith("┃  kurz"), "User-Karte hat Gold-Kante und 2 Leerzeichen Abstand");
  check(rows[cardIndex].length === 80, "User-Karte geht über die volle Panelbreite");
  check(rows[cardIndex - 1].replace(/┃/g, "").trim() === "", "Padding-Zeile über der Karte");
  check(rows[cardIndex + 1].replace(/┃/g, "").trim() === "", "Padding-Zeile unter der Karte");
  check(frame.every((line) => visibleWidth(line) === 80), "Karten halten die Terminalbreite exakt");

  const placeholderIndex = rows.findIndex((row) => row.includes("Frage, Aufgabe"));
  check(placeholderIndex > 0 && rows[placeholderIndex - 1].startsWith("┃"), "Eingabe-Card hat Padding oben");
  check(rows[placeholderIndex + 1].startsWith("┃"), "Eingabe-Card hat Padding unten");
}

// 7c) Overlay: schwebt zentriert über dem Layout, ohne den Hintergrund zu löschen.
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
  check(text.includes("bleibt sichtbar"), "Overlay löscht den Hintergrund nicht");
  check(frame.every((line) => visibleWidth(line) === 100), "Overlay hält die Terminalbreite exakt");
  const overlayRow = frame.findIndex((line) => stripAnsi(line).includes("hallo"));
  check(stripAnsi(frame[overlayRow]).indexOf("hallo") > 30, "Overlay sitzt horizontal zentriert");
  screen.setOverlay(null);
  check(!screen.overlayOpen, "Overlay lässt sich schließen");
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
  check(written.length === 2, "Unveränderter Redraw schreibt gar nichts, Titelwechsel genau einen Frame");
}

// 7d) Command-Palette: Filter, Auswahl-Highlight und exakte Boxbreite.
{
  check(filterPaletteActions("").length === PALETTE_ACTIONS.length, "Leere Query zeigt alle Befehle");
  const filtered = filterPaletteActions("commit");
  check(filtered.length === 1 && filtered[0].value === "commit", "Query filtert auf Commit");
  check(filterPaletteActions("/ne").some((action) => action.value === "new"), "Filter greift auch auf den Slash-Hint");
  check(filterPaletteActions("zzz").length === 0, "Unbekannte Query bleibt leer");

  const lines = renderPaletteBox({ query: "co", selected: 1, width: 120 });
  check(lines[0].startsWith("╭─"), "Palette ist ein Kästchen");
  check(lines.at(-1)?.startsWith("╰"), "Palette hat einen Abschlussrahmen");
  check(lines.every((line) => visibleWidth(line) === 68), "Palette-Zeilen sind exakt 68 breit");
  const text = stripAnsi(lines.join("\n"));
  check(text.includes("Commit erstellen"), "Palette zeigt den gefilterten Treffer");
  check(text.includes("co▏"), "Query-Zeile zeigt Text und Cursor");
  check(!text.includes("Session laden"), "Nicht passende Befehle werden ausgeblendet");

  const empty = stripAnsi(renderPaletteBox({ query: "zzz", selected: 0, width: 120 }).join("\n"));
  check(empty.includes("keine Treffer"), "Leere Trefferliste hat einen Hinweis");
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
  check(cloudText.includes("FREE · über OpenCode"), "OpenCode-Free-Modelle tragen das FREE-Badge");
  check(cloudText.includes("regulär ~5–15 $/Mio. Tokens"), "Regulärer Preis wird transparent gezeigt");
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
  const hintRow = rows.findIndex((row) => row.includes("Ctrl+P Befehle"));
  check(hintRow > 0, "Schnellstart-Hints erscheinen unter der Eingabe");
  check(rows[hintRow].includes("/models Modelle") && rows[hintRow].includes("/connect Provider") && rows[hintRow].includes("@ Datei anhängen"), "Alle Schnellstart-Hints sind da");
  const logoRow = rows.findIndex((row) => row.trim().length > 0);
  const inputRow = rows.findIndex((row) => row.includes("Frage, Aufgabe oder /command"));
  check(logoRow > 0 && logoRow < inputRow && inputRow < hintRow, "openKot-Logo sitzt über der Eingabe, Hints darunter");
  const cardStart = rows[inputRow].indexOf("┃");
  const cardWidth = visibleWidth(rows[inputRow].slice(cardStart, cardStart + 76));
  check(cardWidth === 76 && cardStart === 22, "Eingabe-Card ist max. 76 breit und horizontal zentriert");
  check(rows.length === 32 && logoRow >= 6, "Logo-Card-Hint-Block ist vertikal zentriert");
  check(!rows.join("\n").includes("KONTEXT") && !rows.join("\n").includes("Befehle\n"), "Startscreen zeigt keine Sidebar");

  const hit = screen.emptyActionAt(rows[hintRow].indexOf("Ctrl+P Befehle") + 1, hintRow);
  check(hit === "palette", "Klick auf Ctrl+P-Hint liefert die Palette-Aktion");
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
  check(serviceOnly.token === "service-secret", "Service-Passwort dient als Token-Fallback");
  const envOnly = parseOpenCodeSources({ env: { OPENCODE_API_KEY: "env-key" } });
  check(envOnly.token === "env-key", "Env-Key wird als letzter Fallback genommen");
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

  // Kein Secret im gerenderten Hub – dort kommt nur der Boolean an.
  const secretConfig = { provider: "ollama", model: "x", providers: {} } as CkConfig;
  const secretState = createHubState("cloud", { provider: "ollama", model: "x" });
  secretState.opencode = { status: "ready", models: entries, tokenAvailable: true, baseURL: sources.baseURL };
  const rendered = stripAnsi(renderModelHub(secretState, 120, secretConfig).join("\n"));
  check(!rendered.includes("sk-live-secret") && !rendered.includes("service-secret"), "Tokens erscheinen nie im Hub");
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
  check(PROVIDERS.includes("openrouter") && PROVIDERS.includes("custom"), "OpenRouter und Custom sind Provider");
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
  } finally {
    term.dispose();
    process.stdin.pause();
    (process.stdout as unknown as { write: typeof originalWrite }).write = originalWrite;
  }
}

console.log(`\n✓ ${checks} Checks bestanden`);
