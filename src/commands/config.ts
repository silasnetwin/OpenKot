import { confirm, isCancel, log, note, password, select, text } from "@clack/prompts";
import { generateText } from "ai";
import type { Command } from "commander";
import {
  DEFAULT_MODELS,
  DEFAULT_OLLAMA_URL,
  PROVIDERS,
  configPath,
  describeModel,
  loadConfig,
  maskKey,
  resolveModel,
  saveConfig,
  type CkConfig,
  type ProviderName,
} from "../agent/config.js";
import { hint, startSpinner } from "../lib/ui.js";

const PROVIDER_HINTS: Record<ProviderName, string> = {
  ollama: "lokal & kostenlos",
  openai: "Cloud (GPT-Modelle)",
  anthropic: "Cloud (Claude)",
  google: "Cloud (Gemini)",
};

function providerLabel(provider: ProviderName): string {
  return provider === "ollama" ? "ollama (lokal)" : provider;
}

export async function runConfigWizard(): Promise<number> {
  if (!process.stdin.isTTY) {
    const config = loadConfig();
    log.info(`Config: ${configPath()}`);
    log.info(`Aktiv:  ${describeModel(config)}`);
    log.info("Ohne TTY gibt es keinen Assistenten – nutze CK_PROVIDER, CK_MODEL und die API-Key-Env-Variablen.");
    return 0;
  }

  const current = loadConfig();

  const providerAnswer = await select({
    message: "Welchen Provider willst du nutzen?",
    options: PROVIDERS.map((name) => ({ value: name, label: providerLabel(name), hint: PROVIDER_HINTS[name] })),
    initialValue: current.provider,
  });
  if (isCancel(providerAnswer)) return 0;
  const provider = providerAnswer as ProviderName;

  const suggested = provider === current.provider ? current.model : DEFAULT_MODELS[provider];
  const modelAnswer = await text({
    message: "Modellname",
    placeholder: DEFAULT_MODELS[provider],
    defaultValue: suggested,
  });
  if (isCancel(modelAnswer)) return 0;
  const model = String(modelAnswer).trim() || DEFAULT_MODELS[provider];

  const providerSettings = { ...(current.providers[provider] ?? {}) };

  if (provider === "ollama") {
    const urlAnswer = await text({
      message: "Ollama-URL",
      placeholder: DEFAULT_OLLAMA_URL,
      defaultValue: providerSettings.baseURL ?? DEFAULT_OLLAMA_URL,
    });
    if (isCancel(urlAnswer)) return 0;
    providerSettings.baseURL = String(urlAnswer).trim() || DEFAULT_OLLAMA_URL;
  } else {
    const keyAnswer = await password({
      message: `API-Key für ${provider}${providerSettings.apiKey ? " (leer = gespeicherten Key behalten)" : ""}`,
      mask: "•",
    });
    if (isCancel(keyAnswer)) return 0;
    const typedKey = String(keyAnswer).trim();
    if (typedKey) providerSettings.apiKey = typedKey;
  }

  const next: CkConfig = {
    ...current,
    provider,
    model,
    providers: { ...current.providers, [provider]: providerSettings },
  };

  note(
    [
      `Provider: ${provider}`,
      `Modell:   ${model}`,
      provider === "ollama"
        ? `Ollama:   ${providerSettings.baseURL}`
        : `API-Key:  ${maskKey(providerSettings.apiKey)}`,
      "",
      hint(`Gespeichert unter ${configPath()}`),
    ].join("\n"),
    "ck config",
  );
  saveConfig(next);
  log.success(`Config gespeichert – aktiv: ${describeModel(next)}`);

  const shouldTest = await confirm({ message: "Modell jetzt kurz testen?", initialValue: true });
  if (isCancel(shouldTest) || !shouldTest) return 0;

  const spinner = startSpinner("Teste Modell…");
  try {
    const result = await generateText({
      model: resolveModel(next),
      prompt: "Antworte nur mit: ok",
      maxOutputTokens: 8,
    });
    spinner.stop();
    log.success(`Modell antwortet: ${result.text.trim().slice(0, 80) || "(leere Antwort)"}`);
  } catch (error) {
    spinner.stop();
    log.error(`Test fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`);
  }
  return 0;
}

export function registerConfigCommand(program: Command): void {
  program
    .command("config")
    .description("Interaktiver Setup-Assistent für Provider, Modell und API-Key (~/.config/openkumpel/config.json)")
    .action(async () => {
      process.exitCode = await runConfigWizard();
    });
}
