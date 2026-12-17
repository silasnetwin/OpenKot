import chalk from "chalk";
import type { ShipPlan, ShipResult } from "../commands/ship.js";
import { bold, brand } from "../lib/ui.js";
import { padAnsi, truncateAnsi, wrapAnsi, visibleWidth } from "./ansi.js";
import { renderBox } from "./box.js";

/**
 * Vorschau-Karte für /pr: Commit-Message, PR-Titel und strukturierte
 * Beschreibung, danach die ausgeführten Schritte mit Status.
 */

export interface ShipViewState {
  phase: "generating" | "preview" | "running" | "done";
  plan: ShipPlan | null;
  status: string | null;
  result: ShipResult | null;
}

export function createShipView(): ShipViewState {
  return { phase: "generating", plan: null, status: "Analysiere Thread & Diff …", result: null };
}

function section(label: string, inner: number): string {
  return padAnsi(chalk.hex("#3B342B")(` ${"─".repeat(Math.max(0, inner - 2))}`), inner) + brand.label(` ${label}`);
}

/** Mehrzeiliger Text eingerückt und farbig, auf ein Zeilenbudget gekappt. */
function block(text: string, inner: number, color: (value: string) => string, budget: number): string[] {
  const wrapped = text
    .split(/\r?\n/)
    .flatMap((line) => (line ? wrapAnsi(line, Math.max(8, inner - 4)) : [""]));
  const shown = wrapped.slice(0, budget);
  if (wrapped.length > budget) shown.push(chalk.gray("  … (gekürzt)"));
  return shown.map((line) => padAnsi(`   ${color(line)}`, inner));
}

export function renderShipBox(state: ShipViewState, width: number, height = 30): string[] {
  const boxWidth = Math.min(104, Math.max(60, width - 10));
  const inner = boxWidth - 2;
  const budget = Math.max(6, height - 16);
  const rows: string[] = [];

  if (state.phase === "generating") {
    rows.push(padAnsi(` ${brand.amber("◆")} ${brand.white("Commit, Push & PR")}`, inner));
    rows.push(padAnsi(` ${chalk.gray(state.status ?? "Analysiere …")}`, inner));
    rows.push(padAnsi(chalk.gray(" Esc bricht ab"), inner));
    return renderBox(" SHIP ", rows, boxWidth);
  }

  if (state.plan) {
    rows.push(section("COMMIT", inner));
    rows.push(...block(state.plan.commit, inner, brand.amber, 3));
    rows.push(section("PR-TITEL", inner));
    rows.push(...block(state.plan.title, inner, bold, 3));
    rows.push(section("BESCHREIBUNG", inner));
    rows.push(...block(state.plan.body || "(keine Beschreibung)", inner, (value) => value, budget));
  }

  if (state.result) {
    rows.push(section("SCHRITTE", inner));
    for (const step of state.result.steps) {
      const mark = step.ok ? chalk.green("✓") : brand.coral("✗");
      const first = step.output.split(/\r?\n/).find((line) => line.trim()) ?? "";
      rows.push(padAnsi(` ${mark} ${brand.white(step.label)}`, inner));
      if (first) rows.push(padAnsi(`   ${chalk.gray(truncateAnsi(first, Math.max(10, inner - 6)))}`, inner));
    }
    if (state.result.prUrl) rows.push(padAnsi(` ${brand.amber("▸")} ${brand.white(state.result.prUrl)}`, inner));
  }

  if (state.status) {
    rows.push(padAnsi(chalk.hex("#3B342B")(` ${"─".repeat(Math.max(0, inner - 2))}`), inner));
    rows.push(padAnsi(` ${brand.sand(state.status)}`, inner));
  }
  rows.push(padAnsi(chalk.hex("#3B342B")(` ${"─".repeat(Math.max(0, inner - 2))}`), inner));
  rows.push(
    padAnsi(
      state.phase === "preview"
        ? chalk.gray(" Enter führt aus · [c] kopiert den PR-Text · Esc bricht ab")
        : state.phase === "done"
          ? chalk.gray(" Enter oder Esc schließt")
          : chalk.gray(" läuft …"),
      inner,
    ),
  );
  return renderBox(" SHIP · COMMIT, PUSH & PR ", rows, boxWidth);
}
