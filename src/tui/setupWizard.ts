import chalk from "chalk";
import { bold, brand } from "../lib/ui.js";
import {
  formatGB,
  type HardwareInfo,
  type ModelRecommendation,
} from "../lib/hardwareScan.js";
import { padAnsi, truncateAnsi, visibleWidth } from "./ansi.js";
import { renderBox } from "./box.js";
import { progressBar } from "./modelHub.js";
import type { Key } from "./term.js";

/**
 * Setup-Assistent als schwebendes In-App-Modal: Hardware-Karte, Modell-
 * Empfehlung und der 1-Klick-Auto-Installer mit Live-Fortschritt.
 */

export type SetupPhase =
  | "scanning"
  | "choose"
  | "installing"
  | "starting"
  | "pulling"
  | "saving"
  | "done";

export interface SetupProgress {
  status: string;
  percent: number;
  completed?: number;
  total?: number;
  speed?: number;
  etaSeconds?: number | null;
}

export interface SetupWizardState {
  phase: SetupPhase;
  hardware: HardwareInfo | null;
  recommendation: ModelRecommendation | null;
  /** Status- oder Fehlerzeile (Fehler erkennt die Darstellung am Präfix). */
  status: string | null;
  error: string | null;
  progress: SetupProgress | null;
  step: number;
  steps: number;
}

export function createSetupWizardState(): SetupWizardState {
  return {
    phase: "scanning",
    hardware: null,
    recommendation: null,
    status: null,
    error: null,
    progress: null,
    step: 0,
    steps: 0,
  };
}

/** Übernimmt einen fertigen Scan in den Assistenten. */
export function applyHardwareScan(
  state: SetupWizardState,
  hardware: HardwareInfo,
  recommendation: ModelRecommendation,
): void {
  state.hardware = hardware;
  state.recommendation = recommendation;
  state.phase = "choose";
  state.status = null;
}

export type SetupKeyAction = "continue" | "close" | "start" | "cloud" | "abort";

/** Reine Tasten-Zustandslogik – die Aktionen führt der Aufrufer aus. */
export function setupWizardKey(state: SetupWizardState, key: Key): SetupKeyAction {
  switch (state.phase) {
    case "scanning":
      return key.name === "escape" || key.name === "ctrl-c" ? "close" : "continue";
    case "choose":
      if (key.name === "enter") return "start";
      if (key.name === "escape" || key.name === "ctrl-c") return "close";
      if (key.name === "char" && /^[cC]$/.test(key.text ?? "")) return "cloud";
      return "continue";
    case "done":
      return key.name === "enter" || key.name === "escape" ? "close" : "continue";
    default:
      // Läuft gerade etwas: Esc/Ctrl+C bricht ab.
      return key.name === "escape" || key.name === "ctrl-c" ? "abort" : "continue";
  }
}

export function formatEta(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return "…";
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} Sek`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} Min`;
  const hours = Math.floor(minutes / 60);
  return `${hours} Std ${minutes % 60} Min`;
}

export function formatSpeed(bytesPerSecond: number | undefined): string {
  if (!bytesPerSecond || bytesPerSecond <= 0) return "";
  return `${formatGB(bytesPerSecond)}/s`;
}

const hairline = (text: string): string => brand.hairline(text);

function headerLine(left: string, right: string, inner: number): string {
  const rightText = chalk.gray(right);
  const gap = Math.max(1, inner - visibleWidth(left) - visibleWidth(rightText) - 2);
  return padAnsi(` ${left}${" ".repeat(gap)}${rightText} `, inner);
}

function specRow(label: string, value: string, inner: number): string {
  const labelText = brand.label(label.padEnd(6));
  const room = Math.max(8, inner - 10);
  return padAnsi(` ${labelText} ${truncateAnsi(value, room)}`, inner);
}

function gpuLine(hardware: HardwareInfo): string {
  const gpu = hardware.gpu;
  if (gpu.vramBytes === null) return `${gpu.name} · VRAM unbekannt`;
  const memory = hardware.appleSilicon ? "Unified Memory" : "VRAM";
  return `${gpu.name} · ${formatGB(gpu.vramBytes)} ${memory}`;
}

function ollamaLine(hardware: HardwareInfo): string {
  const ollama = hardware.ollama;
  if (!ollama.installed) return "nicht installiert · wird automatisch eingerichtet";
  if (!ollama.running) return "installiert · Dienst aus · wird gestartet";
  if (ollama.models.length === 0) return "läuft · noch keine Modelle";
  const preview = ollama.models.slice(0, 2).join(", ");
  const more = ollama.models.length > 2 ? ` +${ollama.models.length - 2}` : "";
  return `läuft · ${ollama.models.length} Modell${ollama.models.length === 1 ? "" : "e"} · ${preview}${more}`;
}

function phaseLabel(phase: SetupPhase): string {
  switch (phase) {
    case "installing":
      return "Ollama installieren";
    case "starting":
      return "Dienst starten";
    case "pulling":
      return "Modell laden";
    case "saving":
      return "Konfiguration speichern";
    case "done":
      return "Fertig";
    default:
      return "System vorbereiten";
  }
}

function systemRows(state: SetupWizardState, inner: number): string[] {
  if (!state.hardware) {
    return [
      padAnsi(` ${brand.amber("▏")} ${chalk.gray("Sammle CPU, GPU, RAM, Speicherplatz & Ollama …")}`, inner),
    ];
  }
  const hw = state.hardware;
  const rows = [
    headerLine(bold(brand.white("DEIN SYSTEM")), hw.platformLabel, inner),
    specRow("CPU", `${hw.cpu} · ${hw.cores} Kerne · ${hw.arch}`, inner),
    specRow("GPU", gpuLine(hw), inner),
    specRow("RAM", `${formatGB(hw.totalRam)} · frei ${formatGB(hw.freeRam)}`, inner),
    specRow("Disk", `${formatGB(hw.freeDisk)} frei`, inner),
    specRow("Ollama", ollamaLine(hw), inner),
  ];
  return rows;
}

function recommendationRows(state: SetupWizardState, inner: number): string[] {
  const rec = state.recommendation;
  if (!rec) return [];
  return [
    padAnsi(
      ` ${brand.amber("Empfehlung")}  ${bold(brand.white(rec.model))} ${chalk.gray(`· ~${rec.sizeGB} GB · ${rec.tierLabel}`)}`,
      inner,
    ),
    padAnsi(` ${chalk.gray(rec.reason)}`, inner),
    padAnsi(` ${chalk.gray("Alternativ: kostenlose Cloud-Modelle über OpenCode")} ${brand.amber("[C]")}`, inner),
  ];
}

function progressRows(state: SetupWizardState, inner: number): string[] {
  const rows: string[] = [];
  if (state.steps > 0) {
    rows.push(
      padAnsi(
        ` ${brand.amber("Schritt")} ${bold(brand.white(`${state.step}/${state.steps}`))} ${chalk.gray(`· ${phaseLabel(state.phase)}`)}`,
        inner,
      ),
    );
  }
  const progress = state.progress;
  if (state.phase === "pulling" && progress) {
    const cells = Math.max(10, Math.min(26, inner - 30));
    const bar = progressBar(progress.percent, cells);
    const percent = `${String(Math.round(progress.percent)).padStart(3)}%`;
    const size =
      progress.total !== undefined && progress.total > 0
        ? `${formatGB(progress.completed ?? 0)} / ${formatGB(progress.total)}`
        : "";
    rows.push(padAnsi(` ${brand.amber(bar)} ${bold(brand.white(percent))}${size ? chalk.gray(` · ${size}`) : ""}`, inner));
    const speed = formatSpeed(progress.speed);
    const eta = progress.etaSeconds !== null && progress.etaSeconds !== undefined
      ? `noch ${formatEta(progress.etaSeconds)}`
      : "Restzeit wird berechnet …";
    rows.push(padAnsi(chalk.gray(` ${speed ? `${speed} · ` : ""}${eta}`), inner));
    const status = progress.status ? truncateAnsi(progress.status, Math.max(8, inner - 4)) : "";
    if (status) rows.push(padAnsi(chalk.gray(` ${status}`), inner));
  } else if (state.status) {
    rows.push(padAnsi(` ${brand.sand(state.status)}`, inner));
  }
  return rows;
}

/** Das schwebende Setup-Modal fürs Overlay. */
export function renderSetupWizard(state: SetupWizardState, width: number): string[] {
  const boxWidth = Math.min(78, Math.max(54, width - 8));
  const inner = boxWidth - 2;
  const rows: string[] = [];

  if (state.phase === "scanning") {
    rows.push(...systemRows(state, inner));
  } else if (state.phase === "choose" || state.phase === "done") {
    if (state.hardware) {
      rows.push(...systemRows(state, inner));
      rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
      rows.push(...recommendationRows(state, inner));
      if (state.status) {
        rows.push(
          padAnsi(
            ` ${state.phase === "done" ? brand.amber(state.status) : chalk.gray(state.status)}`,
            inner,
          ),
        );
      }
    }
  } else {
    // Läuft: kompakte Karte + Live-Fortschritt.
    if (state.hardware) {
      rows.push(
        headerLine(
          bold(brand.white("AUTO-SETUP")),
          state.recommendation ? `~${state.recommendation.sizeGB} GB` : "",
          inner,
        ),
      );
      rows.push(specRow("Modell", state.recommendation?.model ?? "–", inner));
      rows.push(specRow("GPU", gpuLine(state.hardware), inner));
      rows.push(specRow("Disk", `${formatGB(state.hardware.freeDisk)} frei`, inner));
      rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
    }
    rows.push(...progressRows(state, inner));
  }

  if (state.error) {
    rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
    rows.push(padAnsi(` ${chalk.red(truncateAnsi(state.error, Math.max(8, inner - 4)))}`, inner));
  }

  const footer = ((): string => {
    switch (state.phase) {
      case "scanning":
        return "Esc schließt · der Scan läuft im Hintergrund";
      case "choose":
        return state.hardware
          ? "Enter richtet alles automatisch ein · C Cloud-Modelle · Esc später"
          : "Esc schließt · /setup startet einen neuen Scan";
      case "done":
        return "Enter schließt den Assistenten – der Chat ist bereit";
      default:
        return "Esc bricht ab";
    }
  })();
  rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
  rows.push(padAnsi(chalk.gray(` ${footer}`), inner));

  return renderBox("EINRICHTUNG · AUTO-SETUP", rows, boxWidth);
}
