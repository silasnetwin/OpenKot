import type { ProviderName } from "../agent/config.js";

export interface ModelInfo {
  provider: ProviderName;
  model: string;
}

export interface StepUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export type AgentStatus =
  | "Bereit"
  | "Denkt nach…"
  | "Streamt…"
  | "Bricht ab…"
  | "Abgebrochen"
  | `Tool: ${string}`;

/** Gängige Kontextfenster – nur eine Schätzung, wenn der Provider nichts meldet. */
export function contextLimit(provider: ProviderName, model: string): number {
  const id = model.toLowerCase();
  const explicit = id.match(/(\d+)\s*k/);
  if (/\b1m\b|1000k|1048576/.test(id)) return 1_000_000;
  if (explicit) {
    const value = Number(explicit[1]) * 1024;
    if (value >= 2048) return value;
  }
  if (provider === "ollama") return 32_768;
  if (provider === "anthropic") return 200_000;
  if (provider === "google") return 1_048_576;
  if (/gpt-4\.1|gpt-5/.test(id)) return 400_000;
  return 128_000;
}

interface Price {
  input: number;
  output: number;
}

const FREE: Price = { input: 0, output: 0 };

/** Preise pro 1M Tokens (USD) – bewusst grob, nur für die Kosten-Schätzung. */
export function modelPrice(provider: ProviderName, model: string): Price {
  if (provider === "ollama") return FREE;
  const id = model.toLowerCase();
  if (provider === "anthropic") {
    if (id.includes("opus")) return { input: 15, output: 75 };
    if (id.includes("haiku")) return { input: 0.8, output: 4 };
    return { input: 3, output: 15 };
  }
  if (provider === "google") {
    if (id.includes("flash")) return { input: 0.3, output: 2.5 };
    return { input: 1.25, output: 10 };
  }
  // openai, openrouter und custom Endpoints: am Modellnamen raten.
  if (id.includes("claude")) return { input: 3, output: 15 };
  if (id.includes("gemini")) return { input: 1.25, output: 10 };
  if (id.includes("mini")) return { input: 0.15, output: 0.6 };
  if (id.includes("gpt-4o")) return { input: 2.5, output: 10 };
  if (id.includes("gpt-4.1")) return { input: 2, output: 8 };
  return { input: 1, output: 4 };
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "–";
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  if (minutes > 0) return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function formatClock(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "00:00";
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function formatTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(Math.round(value));
}

export function formatSpeed(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value <= 0) return "–";
  return `${value.toFixed(1)} tok/s`;
}

const PRICE_PER_TOKEN_ESTIMATE = (price: Price, input: number, output: number): number =>
  (input / 1_000_000) * price.input + (output / 1_000_000) * price.output;

/**
 * Live-Kennzahlen einer Sitzung: Zeiten, Tokens, Kontext, Tools und Kosten.
 * Schätzungen aus dem Textstrom werden durch echte Usage-Werte ersetzt, sobald
 * der Provider sie nach einem Step meldet.
 */
export class SessionStats {
  model: ModelInfo;
  contextMax: number;

  status: AgentStatus = "Bereit";

  /** Thinking-Modus der Sitzung (global aus der Config) – nur Anzeige. */
  think = false;

  /** /think: Modus umschalten (gilt für alle Tabs). */
  setThink(enabled: boolean): void {
    this.think = enabled;
  }

  /** Sitzung gesamt. */
  turns = 0;
  toolCalls = 0;
  sessionInputTokens = 0;
  sessionOutputTokens = 0;

  /** Fortschritt im laufenden Turn: aktueller Step, Budget und laufendes Tool. */
  step = 0;
  stepBudget = 0;
  currentTask: string | null = null;

  /** Letzter bzw. laufender Turn. */
  turnStartedAt: number | null = null;
  firstTokenAt: number | null = null;
  lastTurnDurationMs = 0;

  private turnChars = 0;
  private turnEstimatedOutput = 0;
  /** Über alle Steps des Turns aufsummiert (jeder Step schickt den Kontext erneut). */
  private turnServerOutput = 0;
  private turnBillableInput = 0;
  /** Prompt-Tokens des letzten Steps – Basis für den Kontext-Balken. */
  private lastStepInput: number | null = null;
  private turnToolCalls = 0;

  private contextTokensValue = 0;
  private lastTurnSpeed: number | null = null;
  private lastTtftMs: number | null = null;
  private speedSamples: number[] = [];
  private lastSampleAt = Number.NEGATIVE_INFINITY;
  private ttftTotalMs = 0;
  private ttftSamples = 0;
  private generationMsTotal = 0;
  private lastOutputTokens = 0;

  private readonly now: () => number;

  constructor(model: ModelInfo, now: () => number = () => Date.now()) {
    this.model = model;
    this.contextMax = contextLimit(model.provider, model.model);
    this.now = now;
  }

  get isTurnActive(): boolean {
    return this.turnStartedAt !== null;
  }

  /** Nach /model: neues Modell samt passendem Kontextfenster übernehmen. */
  setModel(model: ModelInfo): void {
    this.model = model;
    this.contextMax = contextLimit(model.provider, model.model);
  }

  /** Für /new: alles auf null, Modell bleibt. */
  reset(): void {
    this.status = "Bereit";
    this.turns = 0;
    this.toolCalls = 0;
    this.sessionInputTokens = 0;
    this.sessionOutputTokens = 0;
    this.turnStartedAt = null;
    this.firstTokenAt = null;
    this.lastTurnDurationMs = 0;
    this.turnChars = 0;
    this.turnEstimatedOutput = 0;
    this.turnServerOutput = 0;
    this.turnBillableInput = 0;
    this.lastStepInput = null;
    this.turnToolCalls = 0;
    this.contextTokensValue = 0;
    this.lastTurnSpeed = null;
    this.lastTtftMs = null;
    this.ttftTotalMs = 0;
    this.ttftSamples = 0;
    this.generationMsTotal = 0;
    this.lastOutputTokens = 0;
    this.speedSamples = [];
    this.lastSampleAt = Number.NEGATIVE_INFINITY;
  }

  /** Für /sessions: gespeicherte Kennzahlen einer Session übernehmen. */
  restore(summary: { turns: number; inputTokens: number; outputTokens: number; toolCalls: number; contextTokens?: number }): void {
    this.reset();
    this.turns = summary.turns;
    this.sessionInputTokens = summary.inputTokens;
    this.sessionOutputTokens = summary.outputTokens;
    this.toolCalls = summary.toolCalls;
    this.contextTokensValue = summary.contextTokens ?? summary.inputTokens + summary.outputTokens;
    this.lastOutputTokens = summary.outputTokens;
  }

  beginTurn(stepBudget = 0): void {
    this.turnStartedAt = this.now();
    this.step = 0;
    this.stepBudget = stepBudget;
    this.currentTask = null;
    this.firstTokenAt = null;
    this.turnChars = 0;
    this.turnEstimatedOutput = 0;
    this.turnServerOutput = 0;
    this.turnBillableInput = 0;
    this.turnToolCalls = 0;
    this.status = "Denkt nach…";
  }

  noteText(text: string): void {
    if (this.turnStartedAt === null) return;
    if (this.firstTokenAt === null) this.firstTokenAt = this.now();
    this.turnChars += text.length;
    this.turnEstimatedOutput = Math.ceil(this.turnChars / 4);
    if (this.status !== "Streamt…") this.status = "Streamt…";
    this.sampleSpeed();
  }

  /** Sammelt tok/s-Messwerte (max. alle 250 ms) für die Sparkline. */
  private sampleSpeed(): void {
    const now = this.now();
    if (now - this.lastSampleAt < 250) return;
    const speed = this.liveTokensPerSecond();
    if (speed === null) return;
    this.lastSampleAt = now;
    this.speedSamples.push(speed);
    if (this.speedSamples.length > 32) this.speedSamples.shift();
  }

  /** Die letzten tok/s-Werte für die Live-Sparkline. */
  get recentSpeeds(): readonly number[] {
    return this.speedSamples;
  }

  /** Ein neuer ReAct-Step beginnt – Basis für den Fortschrittsbalken. */
  noteStep(step: number): void {
    if (this.turnStartedAt === null) return;
    this.step = Math.max(this.step, step);
  }

  noteToolStart(name: string): void {
    if (this.turnStartedAt === null) return;
    if (this.firstTokenAt === null) this.firstTokenAt = this.now();
    this.turnToolCalls++;
    this.toolCalls++;
    this.currentTask = name;
    this.status = `Tool: ${name}`;
  }

  noteToolEnd(): void {
    if (this.turnStartedAt !== null) {
      this.currentTask = null;
      this.status = "Denkt nach…";
    }
  }

  noteUsage(usage: StepUsage): void {
    const input = usage.inputTokens;
    const output = usage.outputTokens;
    if (typeof input === "number") {
      this.turnBillableInput += input;
      this.lastStepInput = input;
    }
    if (typeof output === "number") this.turnServerOutput += output;

    if (typeof input === "number" || typeof output === "number") {
      this.contextTokensValue = (input ?? this.lastStepInput ?? 0) + (output ?? 0);
    }
  }

  endTurn(): void {
    if (this.turnStartedAt === null) return;
    const now = this.now();
    const duration = now - this.turnStartedAt;
    const output = this.turnOutputTokens;

    this.turns++;
    this.lastTurnDurationMs = duration;
    this.lastOutputTokens = output;
    this.sessionOutputTokens += output;
    this.sessionInputTokens +=
      this.turnBillableInput > 0 ? this.turnBillableInput : Math.max(0, this.contextTokensValue - output);

    if (this.firstTokenAt !== null) {
      const ttft = this.firstTokenAt - this.turnStartedAt;
      this.lastTtftMs = ttft;
      this.ttftTotalMs += ttft;
      this.ttftSamples++;
      // Mindestens 250 ms: bei sehr kurzen Turns verzerrt die ms-Auflösung sonst den Schnitt.
      const generationMs = Math.max(250, now - this.firstTokenAt);
      this.generationMsTotal += generationMs;
      this.lastTurnSpeed = output / (generationMs / 1000);
      this.speedSamples.push(this.lastTurnSpeed);
      if (this.speedSamples.length > 32) this.speedSamples.shift();
    }

    this.turnStartedAt = null;
    this.currentTask = null;
    this.status = "Bereit";
  }

  abortTurn(): void {
    if (this.turnStartedAt === null) return;
    this.turnStartedAt = null;
    this.currentTask = null;
    this.status = "Abgebrochen";
  }

  /** Aktuelle Ausgabe-Tokens (Server-Wert, sonst Schätzung aus dem Textstrom). */
  get turnOutputTokens(): number {
    return Math.max(this.turnEstimatedOutput, this.turnServerOutput);
  }

  /** Kontext-Tokens: letzter gemeldeter Prompt + Ausgabe. */
  get contextTokens(): number {
    const liveOutput = this.turnStartedAt !== null ? this.turnOutputTokens : 0;
    return Math.max(this.contextTokensValue, (this.lastStepInput ?? 0) + liveOutput);
  }

  get contextPercent(): number {
    if (this.contextMax <= 0) return 0;
    return Math.min(100, (this.contextTokens / this.contextMax) * 100);
  }

  elapsedMs(): number {
    if (this.turnStartedAt !== null) return this.now() - this.turnStartedAt;
    return this.lastTurnDurationMs;
  }

  /** Live-Geschwindigkeit: Ausgabe-Tokens seit dem ersten Token (nach dem Turn: der letzte Wert). */
  liveTokensPerSecond(): number | null {
    if (this.turnStartedAt === null) return this.lastTurnSpeed;
    if (this.firstTokenAt === null) return null;
    const seconds = (this.now() - this.firstTokenAt) / 1000;
    if (seconds <= 0) return null;
    return this.turnOutputTokens / seconds;
  }

  /** Durchschnitt über die Sitzung – gewichtet nach Generierungszeit. */
  averageTokensPerSecond(): number | null {
    const liveMs = this.turnStartedAt !== null && this.firstTokenAt !== null ? this.now() - this.firstTokenAt : 0;
    const totalMs = this.generationMsTotal + liveMs;
    if (totalMs <= 0) return null;
    const totalTokens = this.sessionOutputTokens + (this.turnStartedAt !== null ? this.turnOutputTokens : 0);
    if (totalTokens <= 0) return null;
    return totalTokens / (totalMs / 1000);
  }

  ttftMs(): number | null {
    if (this.turnStartedAt !== null) {
      return this.firstTokenAt === null ? null : this.firstTokenAt - this.turnStartedAt;
    }
    return this.lastTtftMs;
  }

  averageTtftMs(): number | null {
    return this.ttftSamples > 0 ? this.ttftTotalMs / this.ttftSamples : null;
  }

  /**
   * ETA-Heuristik: erwartete Antwortlänge (Durchschnitt der letzten Turns,
   * mindestens 512 Tokens) minus bereits erzeugte Tokens, geteilt durch das
   * aktuelle Tempo. Kein Hellsehen – nur eine ehrliche Schätzung.
   */
  etaMs(): number | null {
    if (this.turnStartedAt === null) return null;
    const speed = this.liveTokensPerSecond();
    if (speed === null) return null;
    const expected = Math.max(512, this.lastOutputTokens || 0);
    const remaining = Math.max(0, expected - this.turnOutputTokens);
    return (remaining / speed) * 1000;
  }

  costUsd(): number {
    const price = modelPrice(this.model.provider, this.model.model);
    return PRICE_PER_TOKEN_ESTIMATE(price, this.sessionInputTokens, this.sessionOutputTokens);
  }

  costLabel(): string {
    if (this.model.provider === "ollama") return "$0.00 (lokal)";
    const cost = this.costUsd();
    if (cost < 0.01 && cost > 0) return "< $0.01 (geschätzt)";
    return `$${cost.toFixed(2)} (geschätzt)`;
  }

  get totalSessionTokens(): number {
    return this.sessionInputTokens + this.sessionOutputTokens;
  }
}

/** Feiner Kontext-Balken: ▪▪▪▫▫▫▫▫ */
export function contextBar(percent: number, cells = 8): string {
  const clamped = Math.max(0, Math.min(100, percent));
  const filled = Math.round((clamped / 100) * cells);
  return `${"▪".repeat(filled)}${"▫".repeat(Math.max(0, cells - filled))}`;
}

/** Step-Fortschritt eines laufenden Turns: ▰▰▰▱▱▱▱▱ */
export function progressBar(done: number, total: number, cells = 10): string {
  if (total <= 0) return "▱".repeat(cells);
  const filled = Math.max(0, Math.min(cells, Math.round((done / total) * cells)));
  return `${"▰".repeat(filled)}${"▱".repeat(cells - filled)}`;
}

/** Task-Fortschritt für die Sidebar: ████░░░░░░ */
export function taskBar(done: number, total: number, cells = 10): string {
  if (total <= 0) return "░".repeat(cells);
  const filled = Math.max(0, Math.min(cells, Math.round((done / total) * cells)));
  return `${"█".repeat(filled)}${"░".repeat(cells - filled)}`;
}

const SPARK_LEVELS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];

/** Winzige Sparkline (▁▂▃▄▅▆▇█) aus den letzten Werten – min/max skaliert. */
export function sparkline(values: readonly number[], width = 16): string {
  const recent = values.slice(-Math.max(1, width));
  if (recent.length === 0) return "";
  const min = Math.min(...recent);
  const max = Math.max(...recent);
  const span = Math.max(max - min, 0.001);
  return recent
    .map((value) => SPARK_LEVELS[Math.min(7, Math.max(0, Math.round(((value - min) / span) * 7)))])
    .join("");
}
