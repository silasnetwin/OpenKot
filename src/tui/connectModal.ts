import chalk from "chalk";
import {
  DEFAULT_MODELS,
  DEFAULT_OLLAMA_URL,
  OPENCODE_BASE_URL,
  OPENROUTER_BASE_URL,
  PROVIDERS,
  type CkConfig,
  type ProviderName,
} from "../agent/config.js";
import { providerPreset } from "../agent/providerPresets.js";
import { bold, brand } from "../lib/ui.js";
import { padAnsi, truncateAnsi, visibleWidth } from "./ansi.js";
import { renderBox } from "./box.js";
import type { Key } from "./term.js";

/**
 * In-App-Modal für /connect: Provider wählen, Key/Endpoint/Modell direkt in
 * der TUI eintippen – kein @clack/prompts, kein Screen-Clear, alles als
 * schwebendes Kästchen über dem bestehenden Layout.
 */

export const PROVIDER_LABELS: Record<ProviderName, string> = {
  ollama: "Ollama (lokal, kostenlos)",
  opencode: "OpenCode Free / Zen",
  openai: "OpenAI",
  anthropic: "Anthropic (Claude)",
  google: "Google AI Studio (Gemini Free)",
  groq: "Groq (Free Tier)",
  openrouter: "OpenRouter",
  custom: "Custom OpenAI-Endpoint",
};

export const PROVIDER_HINTS: Record<ProviderName, string> = {
  ollama: "läuft daheim",
  opencode: "Free-Modelle & Zen",
  openai: "GPT-Modelle",
  anthropic: "Claude",
  google: "AIza…-Key · Vision/Audio/Video",
  groq: "gsk_…-Key · sehr schnell",
  openrouter: "sk-or-…-Key · viele Modelle",
  custom: "eigene Base-URL",
};

export type ConnectFieldId = "apiKey" | "baseURL" | "model";

export interface ConnectField {
  id: ConnectFieldId;
  label: string;
  placeholder: string;
  value: string;
  /** Eingabe maskiert anzeigen (Keys). */
  secret?: boolean;
  /** Darf leer bleiben. */
  optional?: boolean;
}

export interface ConnectState {
  step: "provider" | "form";
  providerIndex: number;
  provider: ProviderName;
  fields: ConnectField[];
  fieldIndex: number;
  /** Status-/Fehlerzeile im Modal. */
  status: string | null;
  /** Während eines laufenden Verbindungstests ist die Eingabe gesperrt. */
  testing: boolean;
}

/** Felder je Provider – nur was wirklich gebraucht wird. */
export function connectFields(provider: ProviderName, config: CkConfig): ConnectField[] {
  const settings = config.providers[provider] ?? {};
  const preset = providerPreset(provider);
  const model = config.provider === provider && config.model ? config.model : DEFAULT_MODELS[provider];
  const key: ConnectField = {
    id: "apiKey",
    label: "API-Key ",
    placeholder:
      provider === "opencode"
        ? "leer = Free-Modelle ohne Key"
        : (preset?.keyPlaceholder ?? "sk-…"),
    value: settings.apiKey ?? "",
    secret: true,
    optional: provider === "opencode",
  };
  const base: ConnectField = {
    id: "baseURL",
    label: "Base-URL",
    placeholder:
      provider === "ollama"
        ? DEFAULT_OLLAMA_URL
        : provider === "openrouter"
          ? OPENROUTER_BASE_URL
          : provider === "opencode"
            ? OPENCODE_BASE_URL
            : "https://api.example.com/v1",
    value: settings.baseURL ?? "",
  };
  const modelField: ConnectField = {
    id: "model",
    label: "Modell  ",
    placeholder: preset?.freeModels[0] ?? DEFAULT_MODELS[provider],
    value: model,
  };

  switch (provider) {
    case "ollama":
      return [base, modelField];
    case "opencode":
      return [key, base, modelField];
    case "custom":
      return [key, base, modelField];
    default:
      // Presets (Groq, OpenRouter, Google AI Studio) brauchen nur den Key –
      // Base-URL und Modelle kommen automatisch aus dem Katalog.
      return [key, modelField];
  }
}

export function createConnectState(config: CkConfig, provider?: ProviderName): ConnectState {
  if (provider) {
    return {
      step: "form",
      providerIndex: Math.max(0, PROVIDERS.indexOf(provider)),
      provider,
      fields: connectFields(provider, config),
      fieldIndex: 0,
      status: null,
      testing: false,
    };
  }
  return {
    step: "provider",
    providerIndex: Math.max(0, PROVIDERS.indexOf(config.provider)),
    provider: config.provider,
    fields: [],
    fieldIndex: 0,
    status: null,
    testing: false,
  };
}

export function connectFieldValue(state: ConnectState, id: ConnectFieldId): string {
  return state.fields.find((field) => field.id === id)?.value.trim() ?? "";
}

/** Wechselt vom Provider-Listing in das Formular des gewählten Providers. */
export function selectConnectProvider(state: ConnectState, config: CkConfig): void {
  state.provider = PROVIDERS[state.providerIndex] ?? PROVIDERS[0];
  state.step = "form";
  state.fields = connectFields(state.provider, config);
  state.fieldIndex = 0;
  state.status = null;
}

export type ConnectKeyResult = "continue" | "cancel" | "submit";

/**
 * Verarbeitet eine Taste im Modal. Reine Zustandsänderung – das Testen der
 * Verbindung macht der Aufrufer, wenn "submit" zurückkommt.
 */
export function handleConnectKey(state: ConnectState, key: Key, config: CkConfig): ConnectKeyResult {
  if (state.testing) return "continue";

  if (state.step === "provider") {
    switch (key.name) {
      case "escape":
      case "ctrl-c":
        return "cancel";
      case "up":
        state.providerIndex = (state.providerIndex - 1 + PROVIDERS.length) % PROVIDERS.length;
        return "continue";
      case "down":
        state.providerIndex = (state.providerIndex + 1) % PROVIDERS.length;
        return "continue";
      case "enter":
        selectConnectProvider(state, config);
        return "continue";
      default:
        return "continue";
    }
  }

  const field = state.fields[state.fieldIndex];
  switch (key.name) {
    case "escape":
      // Zurück zur Provider-Auswahl statt das Modal zu schließen.
      state.step = "provider";
      state.status = null;
      return "continue";
    case "ctrl-c":
      return "cancel";
    case "up":
      state.fieldIndex = (state.fieldIndex - 1 + state.fields.length) % state.fields.length;
      return "continue";
    case "down":
    case "tab":
      state.fieldIndex = (state.fieldIndex + 1) % state.fields.length;
      return "continue";
    case "enter":
      if (state.fieldIndex < state.fields.length - 1) {
        state.fieldIndex++;
        return "continue";
      }
      return "submit";
    case "char":
      field.value += key.text ?? "";
      return "continue";
    case "paste":
      field.value += (key.text ?? "").replace(/\r\n|\r|\n/g, "");
      return "continue";
    case "backspace":
      field.value = field.value.slice(0, -1);
      return "continue";
    case "ctrl-u":
      field.value = "";
      return "continue";
    default:
      return "continue";
  }
}

const hairline = (text: string): string => brand.hairline(text);
const selectionBg = (text: string): string => brand.selection(text);

function statusStyle(status: string): string {
  if (/fehl|401|403|abgelehnt|ungültig/i.test(status)) return chalk.red(status);
  if (/aktiv|verbunden|bereit/i.test(status)) return chalk.green(status);
  return brand.sand(status);
}

function headerLine(left: string, right: string, inner: number): string {
  const rightText = chalk.gray(right);
  const gap = Math.max(1, inner - visibleWidth(left) - visibleWidth(rightText) - 2);
  return padAnsi(` ${left}${" ".repeat(gap)}${rightText} `, inner);
}

/** Rendert das Verbinden-Modal als schwebendes Kästchen. */
export function renderConnectModal(state: ConnectState, width: number): string[] {
  const boxWidth = Math.min(76, Math.max(52, width - 8));
  const inner = boxWidth - 2;
  const rows: string[] = [];

  if (state.step === "provider") {
    rows.push(headerLine(bold(brand.white("Provider")), "↑↓ wählen · Enter · Esc", inner));
    PROVIDERS.forEach((provider, index) => {
      const selected = index === state.providerIndex;
      const marker = selected ? brand.amber("▸") : " ";
      const label = selected ? bold(brand.white(PROVIDER_LABELS[provider])) : brand.white(PROVIDER_LABELS[provider]);
      const hint = chalk.gray(PROVIDER_HINTS[provider]);
      const line = ` ${marker} ${label}  ${hint}`;
      rows.push(selected ? selectionBg(padAnsi(line, inner)) : padAnsi(line, inner));
    });
  } else {
    rows.push(headerLine(bold(brand.white(PROVIDER_LABELS[state.provider])), "Esc zurück", inner));
    rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
    for (const [index, field] of state.fields.entries()) {
      const active = index === state.fieldIndex;
      const label = active ? brand.amber(field.label) : chalk.gray(field.label);
      const shown = field.secret ? "•".repeat(field.value.length) : field.value;
      const placeholder = field.value ? "" : chalk.gray(field.placeholder);
      const emptyHint = field.optional && !field.value ? chalk.gray(" (optional)") : "";
      const cursor = active && !state.testing ? brand.amber("▏") : "";
      const line = ` ${label}  ${brand.white(shown)}${placeholder}${emptyHint}${cursor}`;
      rows.push(padAnsi(truncateAnsi(line, inner), inner));
    }
    if (state.status) {
      rows.push(hairline(` ${"─".repeat(Math.max(0, inner - 2))}`));
      rows.push(padAnsi(` ${statusStyle(state.status)}`, inner));
    }
    rows.push(
      padAnsi(
        chalk.gray(
          state.testing
            ? " Teste Verbindung …"
            : " Enter weiter/verbindet · ↑↓ Feld · Tab · Esc zurück · Ctrl+C schließt · Media: /media",
        ),
        inner,
      ),
    );
  }

  return renderBox(" VERBINDEN ", rows, boxWidth);
}
