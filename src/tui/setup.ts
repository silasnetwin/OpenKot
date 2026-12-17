import { isCancel, log, select, text } from "@clack/prompts";
import { DEFAULT_MODELS, PROVIDERS, type CkConfig, type ProviderName } from "../agent/config.js";
import { ensureOllamaRunning } from "../agent/ollama.js";

/** Prüft bei Ollama kurz den Port und startet `ollama serve` bei Bedarf im Hintergrund. */
export async function prepareOllama(config: CkConfig, announce = true): Promise<void> {
  const status = await ensureOllamaRunning(config);
  if (!announce) return;
  if (status === "started") {
    log.info("Ollama lief nicht – `ollama serve` läuft jetzt im Hintergrund.");
  } else if (status === "unavailable") {
    log.warn("Ollama ist nicht erreichbar und konnte nicht gestartet werden.");
    log.info("Starte es manuell mit `ollama serve` oder prüfe die URL mit `ok config`.");
  }
}

/** Interaktiver Provider-/Modellwechsel (clack). Gibt die neue Config zurück oder null. */
export async function pickModel(config: CkConfig): Promise<CkConfig | null> {
  const provider = await select({
    message: "Provider",
    options: PROVIDERS.map((name) => ({
      value: name,
      label: name,
      hint: name === "ollama" ? "lokal, kostenlos" : "Cloud",
    })),
    initialValue: config.provider,
  });
  if (isCancel(provider)) return null;

  const providerName = provider as ProviderName;
  const suggested = providerName === config.provider ? config.model : DEFAULT_MODELS[providerName];
  const modelName = await text({
    message: `Modell für ${providerName}`,
    placeholder: DEFAULT_MODELS[providerName],
    defaultValue: suggested,
  });
  if (isCancel(modelName)) return null;

  return {
    ...config,
    provider: providerName,
    model: String(modelName).trim() || DEFAULT_MODELS[providerName],
  };
}
