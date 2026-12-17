import { confirm, isCancel, log, password, select, text } from "@clack/prompts";
import { generateText } from "ai";
import {
  DEFAULT_MODELS,
  DEFAULT_OLLAMA_URL,
  OPENCODE_BASE_URL,
  OPENROUTER_BASE_URL,
  PROVIDERS,
  describeModel,
  maskKey,
  resolveModel,
  type CkConfig,
  type ProviderName,
} from "../agent/config.js";
import { describeAgentError } from "../agent/errors.js";
import { ensureOllamaRunning } from "../agent/ollama.js";
import { startSpinner } from "../lib/ui.js";

const PROVIDER_LABELS: Record<ProviderName, string> = {
  ollama: "Ollama (lokal, kostenlos)",
  opencode: "OpenCode Free / Zen",
  openai: "OpenAI",
  anthropic: "Anthropic (Claude)",
  google: "Google Gemini",
  openrouter: "OpenRouter",
  custom: "Custom OpenAI-Endpoint",
};

const PROVIDER_HINTS: Record<ProviderName, string> = {
  ollama: "läuft daheim",
  opencode: "Free-Modelle & Zen",
  openai: "GPT-Modelle",
  anthropic: "Claude",
  google: "Gemini",
  openrouter: "viele Modelle, ein Key",
  custom: "eigene Base-URL",
};

/** Ein echter Mini-Request: prüft Key, Endpoint und Modellname in einem Rutsch. */
export async function testConnection(config: CkConfig): Promise<string> {
  if (config.provider === "ollama") await ensureOllamaRunning(config);
  const result = await generateText({
    model: resolveModel(config),
    prompt: "Antworte nur mit: ok",
    maxOutputTokens: 8,
    abortSignal: AbortSignal.timeout(20_000),
  });
  return result.text.trim() || "(leere Antwort)";
}

/**
 * Interaktiver Provider-Setup: Provider wählen, Zugang eintragen, Verbindung
 * sofort testen. Gibt die neue Config zurück (oder null bei Abbruch) – gespeichert
 * wird bewusst erst vom Aufrufer. Mit initialProvider springt der Flow direkt
 * in den Zugang des gewünschten Providers (z. B. aus dem Model-Hub).
 */
export async function connectProvider(current: CkConfig, initialProvider?: ProviderName): Promise<CkConfig | null> {
  let provider = initialProvider;
  if (!provider) {
    const providerAnswer = await select({
      message: "Provider verbinden",
      options: PROVIDERS.map((name) => ({ value: name, label: PROVIDER_LABELS[name], hint: PROVIDER_HINTS[name] })),
      initialValue: current.provider,
    });
    if (isCancel(providerAnswer)) return null;
    provider = providerAnswer as ProviderName;
  }

  const settings = { ...(current.providers[provider] ?? {}) };

  if (provider === "ollama") {
    const urlAnswer = await text({
      message: "Ollama-URL",
      placeholder: DEFAULT_OLLAMA_URL,
      defaultValue: settings.baseURL ?? DEFAULT_OLLAMA_URL,
    });
    if (isCancel(urlAnswer)) return null;
    settings.baseURL = String(urlAnswer).trim() || DEFAULT_OLLAMA_URL;
  } else {
    if (provider === "openrouter" || provider === "custom" || provider === "opencode") {
      const fallback = provider === "openrouter" ? OPENROUTER_BASE_URL : provider === "opencode" ? OPENCODE_BASE_URL : "";
      const urlAnswer = await text({
        message:
          provider === "openrouter"
            ? "Base-URL (leer = OpenRouter-Default)"
            : provider === "opencode"
              ? "Base-URL (leer = OpenCode Zen-Default)"
              : "Base-URL des Endpoints",
        placeholder: fallback || "https://api.example.com/v1",
        defaultValue: settings.baseURL ?? fallback,
      });
      if (isCancel(urlAnswer)) return null;
      const url = String(urlAnswer).trim();
      if (url) settings.baseURL = url;
      else delete settings.baseURL;
    }

    const stored = settings.apiKey ? ` – gespeichert: ${maskKey(settings.apiKey)}, leer = behalten` : "";
    const keyAnswer = await password({
      message:
        provider === "opencode"
          ? `Zen-Key für opencode (optional – *-free-Modelle laufen ohne Key${stored})`
          : `API-Key für ${provider}${stored}`,
      mask: "•",
    });
    if (isCancel(keyAnswer)) return null;
    const typedKey = String(keyAnswer).trim();
    if (typedKey) settings.apiKey = typedKey;
  }

  const suggested = current.provider === provider && current.model ? current.model : DEFAULT_MODELS[provider];
  const modelAnswer = await text({
    message: "Modellname",
    placeholder: DEFAULT_MODELS[provider],
    defaultValue: suggested,
  });
  if (isCancel(modelAnswer)) return null;

  const next: CkConfig = {
    ...current,
    provider,
    model: String(modelAnswer).trim() || DEFAULT_MODELS[provider],
    providers: { ...current.providers, [provider]: settings },
  };

  const spinner = startSpinner(`Teste Verbindung zu ${provider} …`);
  try {
    const answer = await testConnection(next);
    spinner.stop();
    log.success(`Verbunden – ${next.provider} · ${next.model} antwortet: ${answer.slice(0, 40)}`);
  } catch (error) {
    spinner.stop();
    log.error(`Verbindung fehlgeschlagen: ${describeAgentError(error)}`);
    const anyway = await confirm({ message: "Trotzdem speichern?", initialValue: false });
    if (isCancel(anyway) || !anyway) return null;
  }

  log.info(`Neue Auswahl: ${describeModel(next)}`);
  return next;
}
