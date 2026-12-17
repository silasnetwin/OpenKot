// Rendert einen statischen TUI-Frame ohne echtes Terminal – zum Anschauen und für Diffs.
// Aufruf: npx tsx test/tui-preview.ts [spalten] [zeilen]
import chalk from "chalk";
import type { CkConfig } from "../src/agent/config.js";
import { openKotBanner } from "../src/lib/banner.js";
import { createStreamRenderer } from "../src/tui/render.js";
import { createHubState, renderModelHub } from "../src/tui/modelHub.js";
import { renderPaletteBox } from "../src/tui/palette.js";
import { Screen } from "../src/tui/screen.js";
import { applyHardwareScan, createSetupWizardState, renderSetupWizard } from "../src/tui/setupWizard.js";
import { recommendModel } from "../src/lib/hardwareScan.js";
import { SessionStats } from "../src/tui/stats.js";
import type { Terminal } from "../src/tui/term.js";

const columns = Number(process.argv[2] ?? 120);
const rows = Number(process.argv[3] ?? 32);

const fakeTerm = { size: () => ({ columns, rows }), takeResized: () => false } as unknown as Terminal;

let clock = 0;
const stats = new SessionStats({ provider: "ollama", model: "qwen2.5-coder" }, () => clock);
stats.beginTurn();
clock += 850; // TTFT
stats.noteText("Ich schaue mir zuerst die Engine an.");
stats.noteToolStart("readFile");
stats.noteToolEnd();
clock += 900;
stats.noteText(" Der Loop streamt Text, Tool-Calls und Usage-Werte.");
clock += 700;
stats.noteText(" Jeder Step liefert echte Token-Zahlen.");
clock += 800;
stats.noteUsage({ inputTokens: 5321, outputTokens: 412 });
stats.endTurn();

const screen = new Screen(fakeTerm, stats, {
  title: "Engine verstehen",
  branch: "main",
  folder: "C:\\Users\\silas\\Documents\\dev\\openKot",
});
// Kein echtes Terminal: Zeichnen unterdrücken, nur compose() ausgeben.
(screen as unknown as { renderNow: () => void }).renderNow = () => {};
screen.setServices([
  { name: "Ollama", ok: true, detail: "Connected" },
  { name: "Git", ok: true, detail: "main" },
  { name: "Ripgrep", ok: false, detail: "Fallback aktiv" },
  { name: "MCP filesystem", ok: true, detail: "konfiguriert" },
]);
screen.writeLine(openKotBanner());
screen.writeLine("  openKot · ok – openKot im Terminal");
screen.writeLine("");

// User-Nachricht als volle Karte mit Gold-Kante.
screen.writeCard("erkläre mir die engine.ts und @src/agent/engine.ts");

// Agent-Antwort über den echten Renderer.
const renderer = createStreamRenderer({ sink: (chunk) => screen.write(chunk), spinner: false, indent: 2 });
renderer.handle({ type: "text", text: "Ich schaue mir zuerst die Engine an.\n\n" });
renderer.handle({ type: "tool-start", name: "readFile", input: { path: "src/agent/engine.ts" } });
await new Promise((resolve) => setTimeout(resolve, 14));
renderer.handle({ type: "tool-end", name: "readFile", ok: true });
renderer.handle({
  type: "text",
  text: "Die Engine ist ein ReAct-Loop über `streamText`: das Modell denkt,\nruft Tools auf und bekommt deren Ergebnisse zurück.\n```ts\nconst result = streamText({ model, messages });\n```\n",
});
renderer.finish();
screen.writeLine(`  ${chalk.gray("▸ qwen2.5-coder · 1.2s · 45 tok/s")}`);
screen.writeLine("");

screen.setInput("und wie funktioniert die Kompression?\nzweite Zeile der Eingabe", 20);
screen.setInputHint("@ src/agent/compress.ts · ~1.4k tok   Tab vervollständigt");
screen.setTabs(["Chat", "Projekt"], 0);

// Mit --palette: das schwebende Command-Palette-Overlay über dem Layout zeigen.
if (process.argv.includes("--palette")) {
  screen.setOverlay((width) => renderPaletteBox({ query: "co", selected: 1, width }));
}

// Mit --hub / --hub-cloud: den Model-Hub als Overlay zeigen.
if (process.argv.includes("--hub") || process.argv.includes("--hub-cloud")) {
  const cloud = process.argv.includes("--hub-cloud");
  const hubConfig = {
    provider: "ollama",
    model: "qwen2.5-coder:7b",
    providers: { openai: { apiKey: "sk-preview" } },
  } as CkConfig;
  const hubState = createHubState(cloud ? "cloud" : "local", { provider: "ollama", model: "qwen2.5-coder:7b" });
  hubState.installed = [
    { name: "qwen2.5-coder:7b", size: 4.7 * 1024 ** 3 },
    { name: "llama3.2", size: 2 * 1024 ** 3 },
  ];
  hubState.installedStatus = "ready";
  hubState.index = cloud ? 0 : 2;
  if (cloud) {
    hubState.opencode = {
      status: "ready",
      models: [
        { model: "subq-savant-1.4-free", label: "SubQ Savant 1.4", free: true },
        { model: "big-pickle", label: "Big Pickle", free: true },
        { model: "deepseek-v4.1-flash-free", label: "DeepSeek V4.1 Flash", free: true },
      ],
      tokenAvailable: true,
      baseURL: "https://opencode.ai/zen/v1",
    };
  }
  if (!cloud) {
    hubState.pull = {
      model: "qwen3.5:9b",
      status: "pulling 8a2c9f1b3d",
      percent: 62,
      completed: 2.9 * 1024 ** 3,
      total: 4.7 * 1024 ** 3,
    };
    hubState.status = "Aktiv: ollama · qwen2.5-coder:7b – kein Neustart nötig.";
  }
  screen.setOverlay((width) => renderModelHub(hubState, width, hubConfig));
}

// Mit --setup: der Setup-Assistent als Overlay (Hardware-Karte + Empfehlung).
if (process.argv.includes("--setup")) {
  const hardware = {
    cpu: "AMD Ryzen 9 5900X",
    cores: 12,
    arch: "x64",
    platform: "win32" as const,
    platformLabel: "Windows",
    totalRam: 32 * 1024 ** 3,
    freeRam: 18 * 1024 ** 3,
    gpu: { name: "NVIDIA GeForce RTX 4070", vramBytes: 12 * 1024 ** 3, source: "nvidia-smi" as const },
    freeDisk: 84 * 1024 ** 3,
    ollama: { installed: false, running: false, models: [], baseURL: "http://localhost:11434" },
    appleSilicon: false,
  };
  const wizard = createSetupWizardState();
  applyHardwareScan(wizard, hardware, recommendModel(hardware));
  screen.setOverlay((width) => renderSetupWizard(wizard, width));
}

console.log(screen.compose().map((line) => line.trimEnd()).join("\n"));
