import { isCancel, log, note, select, text } from "@clack/prompts";
import {
  apiKeyFor,
  DEFAULT_MODELS,
  isFreeOpenCodeModel,
  ollamaBaseURL,
  PROVIDERS,
  type CkConfig,
  type ProviderName,
} from "../agent/config.js";
import { ensureOllamaRunning, ollamaServeIssue } from "../agent/ollama.js";
import { hasEnoughDiskSpace, runAutoSetup } from "../lib/autoSetup.js";
import { formatGB, probeOllama, recommendModel, scanHardware } from "../lib/hardwareScan.js";
import { connectProvider } from "./connect.js";
import { progressBar } from "./modelHub.js";
import { formatEta } from "./setupWizard.js";

/** Prüft bei Ollama kurz den Port und startet `ollama serve` bei Bedarf im Hintergrund. */
export async function prepareOllama(config: CkConfig, announce = true): Promise<void> {
  const status = await ensureOllamaRunning(config);
  if (!announce) return;
  if (status === "started") {
    log.info("Ollama lief nicht – `ollama serve` läuft jetzt im Hintergrund.");
  } else if (status === "unavailable") {
    log.warn("Ollama ist nicht erreichbar und konnte nicht gestartet werden.");
    log.info(
      ollamaServeIssue() ??
        "Starte es manuell mit `ollama serve` oder prüfe die URL mit `ok config`.",
    );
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

/**
 * Erster Start ohne nutzbares Modell: kein Cloud-Key gesetzt und Ollama hat
 * entweder kein Modell oder läuft gar nicht.
 */
export async function needsFirstRunSetup(config: CkConfig): Promise<boolean> {
  if (config.provider === "opencode" && isFreeOpenCodeModel(config.model)) return false;
  const cloudProviders: ProviderName[] = ["openai", "anthropic", "google", "groq", "openrouter", "opencode", "custom"];
  if (cloudProviders.some((provider) => Boolean(apiKeyFor(config, provider)))) return false;
  const probe = await probeOllama(ollamaBaseURL(config));
  return !probe.running || probe.models.length === 0;
}

function ollamaSummary(hardware: Awaited<ReturnType<typeof scanHardware>>): string {
  const ollama = hardware.ollama;
  if (!ollama.installed) return "nicht installiert";
  if (!ollama.running) return "installiert · Dienst aus";
  return `läuft · ${ollama.models.length} Modell${ollama.models.length === 1 ? "" : "e"}`;
}

/**
 * Klassischer Setup-Assistent ohne Vollbild-TUI (clack): Scan anzeigen,
 * automatisch einrichten oder Cloud-Modelle wählen.
 */
export async function runClassicSetup(config: CkConfig): Promise<CkConfig | null> {
  log.info("Scanne Hardware, Speicherplatz und Ollama …");
  const hardware = await scanHardware(ollamaBaseURL(config));
  const recommendation = recommendModel(hardware);
  const memory = hardware.gpu.vramBytes !== null ? formatGB(hardware.gpu.vramBytes) : null;

  note(
    [
      `CPU     ${hardware.cpu} · ${hardware.cores} Kerne · ${hardware.arch}`,
      `GPU     ${hardware.gpu.name}${memory ? ` · ${memory} ${hardware.appleSilicon ? "Unified Memory" : "VRAM"}` : ""}`,
      `RAM     ${formatGB(hardware.totalRam)} · frei ${formatGB(hardware.freeRam)}`,
      `Disk    ${formatGB(hardware.freeDisk)} frei`,
      `Ollama  ${ollamaSummary(hardware)}`,
    ].join("\n"),
    `Dein System · ${hardware.platformLabel}`,
  );
  log.info(`Empfehlung: ${recommendation.model} (~${recommendation.sizeGB} GB) – ${recommendation.reason}`);

  const choice = await select({
    message: "Einrichtung",
    options: [
      {
        value: "auto",
        label: `Jetzt automatisch einrichten (${recommendation.model})`,
        hint: "Ollama installieren/starten & Modell laden",
      },
      { value: "cloud", label: "Kostenlose Cloud-Modelle über OpenCode", hint: "ohne Download" },
      { value: "cancel", label: "Abbrechen" },
    ],
  });
  if (isCancel(choice) || choice === "cancel") return null;
  if (choice === "cloud") return connectProvider(config, "opencode");

  if (!hasEnoughDiskSpace(hardware.freeDisk, recommendation.sizeGB)) {
    log.error(
      `Zu wenig Speicherplatz: ${formatGB(hardware.freeDisk)} frei, ~${recommendation.sizeGB} GB werden gebraucht.`,
    );
    return null;
  }

  let lastPercent = -1;
  try {
    await runAutoSetup({
      model: recommendation.model,
      baseURL: ollamaBaseURL(config),
      onStep: (step) => log.info(step.message),
      onPull: (pull) => {
        const line = `  ${progressBar(pull.percent, 18)} ${String(Math.round(pull.percent)).padStart(3)}% · ${formatGB(
          pull.completed,
        )} / ${formatGB(pull.total)}${pull.etaSeconds !== null ? ` · noch ${formatEta(pull.etaSeconds)}` : ""}`;
        if (process.stdout.isTTY) {
          process.stdout.write(`\r\x1b[2K${line}`);
          return;
        }
        // Ohne TTY nur alle 25 % eine Zeile – kein Spam im Log.
        if (pull.percent >= lastPercent + 25) {
          lastPercent = pull.percent;
          log.info(line.trim());
        }
      },
    });
    if (process.stdout.isTTY) process.stdout.write("\n");
    log.success(`${recommendation.model} ist eingerichtet und bereit.`);
    return {
      ...config,
      provider: "ollama",
      model: recommendation.model,
      providers: {
        ...config.providers,
        ollama: { ...(config.providers.ollama ?? {}), baseURL: ollamaBaseURL(config) },
      },
    };
  } catch (error) {
    if (process.stdout.isTTY) process.stdout.write("\n");
    log.error(`Setup fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}
