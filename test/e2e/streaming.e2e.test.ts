import assert from "node:assert/strict";
import chalk from "chalk";
import { visibleWidth } from "../../src/tui/ansi.js";
import { Screen } from "../../src/tui/screen.js";
import { SessionStats } from "../../src/tui/stats.js";
import type { Terminal } from "../../src/tui/term.js";
import { SIDEBAR_MIN_COLUMNS, SIDEBAR_WIDTH } from "../../src/tui/sidebar.js";
import { applyTheme } from "../../src/ui/themes.js";
import { VirtualScreen } from "./virtualScreen.js";

/**
 * E2E des TUI-Renderers unter Streaming-Last: Ein laufender Stream mit
 * Spinner-Ticks, Live-Metriken (Zeit, tok/s, ETA) und gleichzeitigem
 * Terminal-Resize darf den Bildschirm nie nach oben schieben. Geprüft wird der
 * echte Screen (compose + flush) über den scrollenden ANSI-Screenbuffer:
 *
 *  a) Die TopBar (Tab-Leiste) bleibt durchgehend in Zeile 1–3 erhalten.
 *  b) "openKot arbeitet…" steht exakt 1x in der reservierten Fußzeilen-Zeile.
 *  c) Die rechte Sidebar mischt keine Stream-Metriken zwischen die Dienste.
 *
 * Jeder Frame muss außerdem ein einzelner synchronisierter Write sein, der den
 * kompletten Viewport absolut adressiert – ohne Zeilenumbruch am Ende.
 */

let checks = 0;
function check(condition: boolean, label: string): void {
  assert.ok(condition, label);
  checks++;
}

applyTheme("amber");
const savedChalkLevel = chalk.level;
chalk.level = 3;

// Fake-Terminal mit umschaltbarer Größe (Resize kommt nur über size()).
let columns = 120;
let rows = 40;
const term = {
  size: () => ({ columns, rows }),
  takeResized: () => false,
} as unknown as Terminal;

// Gefälschte Uhr: Zeit/Speed/ETA ändern sich deterministisch pro Tick.
let now = 0;
const stats = new SessionStats({ provider: "ollama", model: "qwen3:8b" }, () => now);

// Ausgabe des Screen abfangen und in den scrollenden Screenbuffer füttern.
const writes: string[] = [];
const originalWrite = process.stdout.write.bind(process.stdout);
(process.stdout as unknown as { write: (chunk: string) => boolean }).write = (chunk: unknown) => {
  writes.push(String(chunk));
  return true;
};
const virtual = new VirtualScreen(columns, rows, { emulateScroll: true });
const drain = (): string[] => {
  const drained = writes.splice(0);
  for (const chunk of drained) virtual.feed(chunk);
  return drained;
};

/** Eine Zeile der Sidebar-Spalte (rechts des Trennstrichs). */
const sidebarText = (line: string, leftWidth: number): string => line.slice(leftWidth + 1);
/** Zählt Zeilen, die einen Text enthalten. */
const countRows = (text: string): number => virtual.lines.filter((line) => line.includes(text)).length;

/** Alle Zeilen eines Frames müssen exakt `columns` sichtbare Spalten haben. */
function checkFrameGeometry(chunk: string, label: string): void {
  check(chunk.startsWith("\x1b[?2026h") && chunk.endsWith("\x1b[?2026l"), `${label}: ein synchronisierter Write`);
  check(chunk.includes("\x1b[H"), `${label}: Frame beginnt mit explizitem Cursor-Home`);
  check(!chunk.includes("\n"), `${label}: kein Zeilenumbruch im Frame`);
  const markers = [...chunk.matchAll(/\x1b\[(\d+);1H/g)];
  check(markers.length === rows, `${label}: alle ${rows} Zeilen werden absolut adressiert`);
  for (let index = 0; index < markers.length; index++) {
    const start = (markers[index].index ?? 0) + markers[index][0].length;
    const end = index + 1 < markers.length ? markers[index + 1].index : chunk.length;
    const segment = chunk.slice(start, end);
    check(visibleWidth(segment) === columns, `${label}: Zeile ${index + 1} ist exakt ${columns} breit`);
  }
}

/** Zustand der drei reservierten Bereiche prüfen. */
function checkLayout(label: string): void {
  // a) Tab-Leiste bleibt in Zeile 1–3, TopBar direkt darunter.
  check(virtual.lines[0].includes("1: Chat") || virtual.lines[1].includes("1: Chat"), `${label}: Tab-Leiste in Zeile 1–3`);
  check(virtual.lines[1].includes("2: Projekt") && virtual.lines[1].includes("3: Review"), `${label}: alle Tabs sichtbar`);
  check(virtual.lines[3].includes("Streaming-Chat"), `${label}: TopBar steht in Zeile 4`);

  // b) Busy-Hinweis und Status-Pills: exakt einmal, in der unteren Zone.
  check(countRows("openKot arbeitet") === 1, `${label}: "openKot arbeitet…" existiert exakt 1x`);
  const busyRow = virtual.lines.findIndex((line) => line.includes("openKot arbeitet"));
  check(busyRow >= rows - 6, `${label}: Busy-Hinweis sitzt in der reservierten Fußzeilen-Zone`);
  check(virtual.lines[busyRow].includes("Enter reiht ein"), `${label}: Busy-Hinweis ist vollständig`);
  check(countRows("Uneingeschränkter Zugriff") === 1, `${label}: Zugriffs-Pill existiert exakt 1x`);
  check(countRows("Build Mode") === 1, `${label}: Mode-Pill existiert exakt 1x`);
  check(virtual.lines[rows - 1].includes("[Markieren: AUS]"), `${label}: Footer ist die unterste Zeile`);

  // c) Sidebar: Dienste strikt unter allen Metriken, keine Metrik dazwischen.
  const sidebarOn = columns >= SIDEBAR_MIN_COLUMNS;
  if (!sidebarOn) return;
  const leftWidth = columns - Math.min(SIDEBAR_WIDTH, columns - 50) - 1;
  const sidebar = virtual.lines.map((line) => sidebarText(line, leftWidth));
  const speedRow = sidebar.findIndex((line) => line.includes("SPEED"));
  const serviceRow = sidebar.findIndex((line) => line.includes("DIENSTE"));
  check(speedRow >= 0 && serviceRow > speedRow, `${label}: SPEED steht über DIENSTE`);
  let lastService = serviceRow;
  for (const name of ["Git", "Ripgrep", "Soul", "Media"]) {
    const found = sidebar.findIndex((line, index) => index > serviceRow && line.includes(name));
    check(found > serviceRow, `${label}: Dienst ${name} steht unter DIENSTE`);
    lastService = Math.max(lastService, found);
  }
  const mixed = sidebar
    .slice(serviceRow + 1, lastService + 1)
    .filter((line) => /tok\/s|ETA|Speed|Zeit|TTFT|Verlauf/.test(line));
  check(mixed.length === 0, `${label}: keine Stream-Metriken zwischen den Diensten`);
}

const screen = new Screen(term, stats, {
  title: "Streaming-Chat",
  branch: "main",
  folder: "C:\\dev\\projekt",
  sidebar: true,
});
screen.setTabs(["Chat", "Projekt", "Review"], 0);
screen.setPermissionMode("full");
screen.setServices([
  { name: "Git", ok: true, detail: "main" },
  { name: "Ripgrep", ok: true },
  { name: "Soul", ok: true, detail: "SOUL.md" },
  { name: "Media", ok: false, detail: "ffmpeg" },
]);
screen.writeCard("Baue das Streaming neu");
stats.beginTurn(10);
screen.setBusy(true);

const chunks = [
  "Ich schaue mir zuerst den Renderer an. ",
  "Die Zeilen werden absolut adressiert. ",
  "Der Spinner tickt während des Streams. ",
  "Die Sidebar zeigt Zeit, Speed und ETA. ",
  "Ein Resize darf nichts nach oben schieben. ",
  "Jede Zeile bleibt exakt terminalbreit. ",
  "Am Ende steht der Footer ganz unten. ",
  "Kein Zeilenumbruch nach der letzten Zeile. ",
];

/** Ein Streaming-Tick: Text anhängen, Metriken fortziehen, Frame rendern. */
function tick(chunk: string): void {
  now += 400;
  stats.noteText(chunk);
  stats.noteUsage({ inputTokens: 2000, outputTokens: Math.round(now / 50) });
  screen.write(chunk);
  screen.setStatus("Streamt…");
  screen.renderNow();
}

try {
  screen.renderNow();
  drain();

  // ── Phase 1: ruhiges Streaming mit Spinner-Ticks und Live-Metriken.
  stats.noteStep(2);
  for (const chunk of chunks) tick(chunk);
  stats.noteToolStart("readFile");
  tick("");
  stats.noteToolEnd();
  tick("");
  const steadyWrites = drain();
  check(steadyWrites.length >= chunks.length, "Jeder Tick erzeugt einen Frame");
  steadyWrites.forEach((chunk, index) => checkFrameGeometry(chunk, `Phase 1 Frame ${index + 1}`));
  check(virtual.scrolls === 0, "Phase 1: kein Scrollen beim Streamen");
  check(virtual.overflow === 0, "Phase 1: keine Zeile läuft über die Terminalbreite");
  checkLayout("Phase 1");
  const phaseText = virtual.lines.join("\n");
  check(/Zeit\s+00:\d\d/.test(phaseText), "Sidebar zeigt die Live-Zeit");
  check(phaseText.includes("tok/s"), "Sidebar zeigt tok/s");
  check(phaseText.includes("ETA"), "Sidebar zeigt die ETA-Zeile");

  // ── Phase 2: Resize mitten im Stream, synchron zum Terminal.
  for (const [nextColumns, nextRows] of [
    [110, 30],
    [90, 28],
    [120, 40],
  ] as const) {
    columns = nextColumns;
    rows = nextRows;
    virtual.resize(columns, rows);
    screen.resetView();
    tick("Nach dem Resize weiter im Stream. ");
    tick("Noch ein Spinner-Tick. ");
    drain();
    check(virtual.scrolls === 0, `Resize ${columns}x${rows}: kein Scrollen`);
    checkLayout(`Resize ${columns}x${rows}`);
  }
  checkLayout("Nach dem Resize zurück auf 120x40");

  // ── Phase 3: Desync-Race wie beim Ziehen am Fensterrand – das Terminal ist
  //    kurz schmaler und wieder breiter, bevor die App es erfährt. Ein echter
  //    Terminal scrollt dabei; der nächste vollständige Frame muss den
  //    Bildschirm komplett heilen (kein Zeilen-Diff auf kaputtem Raster).
  const scrollsBefore = virtual.scrolls;
  virtual.resize(80, 24);
  for (let index = 0; index < 3; index++) {
    tick("Race-Frame im schmalen Terminal. ");
    drain();
  }
  check(virtual.scrolls > scrollsBefore, "Race-Simulation: das schmale Terminal scrollt tatsächlich");
  virtual.resize(120, 40);
  tick("Erster Frame nach dem Race. ");
  drain();
  checkLayout("Selbstheilung nach Desync-Race");
  tick("Zweiter Frame nach dem Race. ");
  drain();
  checkLayout("Zweiter Frame nach Desync-Race");
} finally {
  (process.stdout as unknown as { write: typeof originalWrite }).write = originalWrite;
  chalk.level = savedChalkLevel;
  screen.dispose();
}

console.log(`\n✓ ${checks} Streaming-E2E-Checks bestanden`);
