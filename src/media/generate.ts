import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { experimental_generateVideo, generateImage, generateSpeech } from "ai";
import { spawnSync } from "../lib/proc.js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { apiKeyFor, type CkConfig, type ProviderName } from "../agent/config.js";
import { resolveMediaPath } from "./detect.js";
import type { MediaKind } from "./types.js";

/**
 * Media-Generierung mit automatischer Backend-Wahl:
 * OpenAI/Google über das AI SDK, lokale A1111/System-TTS als Fallback.
 */

export interface GeneratedMedia {
  kind: MediaKind;
  path: string;
  mimeType: string;
  backend: string;
  note?: string;
}

export interface GenerateOptions {
  config: CkConfig;
  cwd: string;
  prompt: string;
  /** Optionales Referenz-/Startbild. */
  inputImagePath?: string;
  voice?: string;
  onStatus?: (message: string) => void;
  signal?: AbortSignal;
}

export const LOCAL_IMAGE_ENDPOINTS = {
  automatic1111: "http://127.0.0.1:7860",
  comfyui: "http://127.0.0.1:8188",
} as const;

/** Zielordner für generierte Medien (Config > ./generated > ~/.config/openkot/media). */
export function mediaOutputDir(config: CkConfig, cwd = process.cwd(), home = homedir()): string {
  if (config.media?.outputDir) return resolveMediaPath(config.media.outputDir, cwd);
  if (cwd.toLowerCase() === home.toLowerCase()) return join(home, ".config", "openkot", "media");
  return join(cwd, "generated");
}

const EXTENSION_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/aiff": "aiff",
  "audio/mp4": "m4a",
  "video/mp4": "mp4",
  "video/webm": "webm",
};

export function extensionForMime(mimeType: string): string {
  return EXTENSION_BY_MIME[mimeType.toLowerCase()] ?? "bin";
}

/** Schreibt Bytes als eindeutig benannte Datei und gibt den Pfad zurück. */
export function saveGeneratedMedia(
  dir: string,
  data: Uint8Array,
  extension: string,
  prefix = "media",
): string {
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const path = join(dir, `${prefix}-${stamp}.${extension}`);
  writeFileSync(path, data);
  return path;
}

function requireKey(config: CkConfig, provider: ProviderName): string {
  const key = apiKeyFor(config, provider);
  if (!key) throw new Error(`Kein API-Key für ${provider} – /connect oder /media einrichten.`);
  return key;
}

export function hasProvider(config: CkConfig, provider: ProviderName): boolean {
  return Boolean(apiKeyFor(config, provider));
}

/** Reine Backend-Wahl für Bilder: Config-Wunsch, sonst Google, sonst OpenAI. */
export function pickImageProvider(config: CkConfig): ProviderName | null {
  const preferred = config.media?.imageProvider;
  if (preferred && hasProvider(config, preferred)) return preferred;
  if (hasProvider(config, "google")) return "google";
  if (hasProvider(config, "openai")) return "openai";
  return null;
}

export function pickTtsProvider(config: CkConfig): ProviderName | null {
  const preferred = config.media?.ttsProvider;
  if (preferred && hasProvider(config, preferred)) return preferred;
  if (hasProvider(config, "openai")) return "openai";
  if (hasProvider(config, "google")) return "google";
  return null;
}

export function pickVideoProvider(config: CkConfig): ProviderName | null {
  const preferred = config.media?.videoProvider;
  if (preferred && hasProvider(config, preferred)) return preferred;
  if (hasProvider(config, "google")) return "google";
  return null;
}

async function probe(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(700) });
    return response.ok;
  } catch {
    return false;
  }
}

/** Welche lokalen Bild-Backends antworten gerade? */
export async function probeLocalImageBackends(): Promise<{ automatic1111: boolean; comfyui: boolean }> {
  const [automatic1111, comfyui] = await Promise.all([
    probe(`${LOCAL_IMAGE_ENDPOINTS.automatic1111}/sdapi/v1/options`),
    probe(`${LOCAL_IMAGE_ENDPOINTS.comfyui}/system_stats`),
  ]);
  return { automatic1111, comfyui };
}

interface LocalImageResult {
  data: Uint8Array;
  mimeType: string;
}

/** Automatic1111: txt2img bzw. img2img über die einfache REST-API. */
async function generateWithAutomatic1111(prompt: string, inputImagePath?: string): Promise<LocalImageResult> {
  const endpoint = inputImagePath ? "img2img" : "txt2img";
  const body: Record<string, unknown> = { prompt, steps: 25, width: 512, height: 512 };
  if (inputImagePath) body.init_images = [readFileSync(inputImagePath).toString("base64")];
  const response = await fetch(`${LOCAL_IMAGE_ENDPOINTS.automatic1111}/sdapi/v1/${endpoint}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(300_000),
  });
  if (!response.ok) throw new Error(`A1111 antwortet mit HTTP ${response.status}`);
  const json = (await response.json()) as { images?: string[] };
  const base64 = json.images?.[0];
  if (!base64) throw new Error("A1111 hat kein Bild geliefert.");
  return { data: Buffer.from(base64, "base64"), mimeType: "image/png" };
}

/** Bild generieren – Backend nach Config/Keys/lokalen Diensten. */
export async function generateImageMedia(options: GenerateOptions): Promise<GeneratedMedia> {
  const { config, cwd, prompt, inputImagePath, onStatus } = options;
  const dir = mediaOutputDir(config, cwd);

  // 1) Explizit gewünschter Provider, sonst lokale Dienste, sonst Cloud.
  const preferred = config.media?.imageProvider;
  const provider = preferred && hasProvider(config, preferred) ? preferred : null;
  if (!provider) {
    const local = await probeLocalImageBackends();
    if (local.automatic1111) {
      onStatus?.("Generiere Bild lokal über Automatic1111 …");
      const result = await generateWithAutomatic1111(prompt, inputImagePath);
      const path = saveGeneratedMedia(dir, result.data, extensionForMime(result.mimeType), "image");
      return { kind: "image", path, mimeType: result.mimeType, backend: "Automatic1111 (lokal)" };
    }
    if (local.comfyui) {
      throw new Error(
        "ComfyUI läuft, aber ein Workflow ist nicht konfiguriert – nutze Automatic1111 (Port 7860), einen Cloud-Key oder ein MCP-Tool.",
      );
    }
  }

  const chosen = provider ?? pickImageProvider(config);
  if (!chosen) {
    throw new Error(
      "Kein Bild-Backend verfügbar: kein Google/OpenAI-Key, kein lokales Automatic1111 (127.0.0.1:7860) – /connect oder /media einrichten.",
    );
  }

  const modelId =
    config.media?.imageModel ??
    (chosen === "google" ? "imagen-3.0-generate-002" : chosen === "openai" ? "gpt-image-1" : "gpt-image-1");
  onStatus?.(`Generiere Bild über ${chosen} · ${modelId} …`);
  const model =
    chosen === "google"
      ? createGoogle({ apiKey: requireKey(config, chosen) }).image(modelId)
      : createOpenAI({ apiKey: requireKey(config, chosen) }).image(modelId);
  const imagePrompt = inputImagePath
    ? { images: [readFileSync(inputImagePath)], text: prompt }
    : prompt;
  const result = await generateImage({ model, prompt: imagePrompt, abortSignal: options.signal });
  const mimeType = result.image.mediaType || "image/png";
  const path = saveGeneratedMedia(dir, result.image.uint8Array, extensionForMime(mimeType), "image");
  return { kind: "image", path, mimeType, backend: `${chosen} · ${modelId}` };
}

function systemTts(text: string, dir: string): GeneratedMedia | null {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  if (process.platform === "win32") {
    const path = join(dir, `speech-${stamp}.wav`);
    mkdirSync(dir, { recursive: true });
    const escapedText = text.replace(/'/g, "''");
    const escapedPath = path.replace(/'/g, "''");
    const script = [
      "Add-Type -AssemblyName System.Speech",
      "$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer",
      `$synth.SetOutputToWaveFile('${escapedPath}')`,
      `$synth.Speak('${escapedText}')`,
      "$synth.Dispose()",
    ].join("; ");
    const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script], {
      timeout: 180_000,
      windowsHide: true,
      stdio: "ignore",
    });
    return result.status === 0
      ? { kind: "audio", path, mimeType: "audio/wav", backend: "Windows System-TTS" }
      : null;
  }
  if (process.platform === "darwin") {
    const path = join(dir, `speech-${stamp}.aiff`);
    mkdirSync(dir, { recursive: true });
    const result = spawnSync("say", ["-o", path, text], { timeout: 180_000, stdio: "ignore" });
    return result.status === 0 ? { kind: "audio", path, mimeType: "audio/aiff", backend: "macOS say" } : null;
  }
  const path = join(dir, `speech-${stamp}.wav`);
  mkdirSync(dir, { recursive: true });
  const result = spawnSync("espeak", ["-w", path, text], { timeout: 180_000, stdio: "ignore" });
  return result.status === 0 ? { kind: "audio", path, mimeType: "audio/wav", backend: "espeak" } : null;
}

/** Sprache/Audio erzeugen – Cloud-TTS oder lokales System-TTS. */
export async function generateAudioMedia(options: GenerateOptions): Promise<GeneratedMedia> {
  const { config, cwd, prompt, onStatus } = options;
  const dir = mediaOutputDir(config, cwd);
  const provider = pickTtsProvider(config);
  if (!provider) {
    onStatus?.("Kein Cloud-TTS konfiguriert – nutze lokales System-TTS …");
    const local = systemTts(prompt, dir);
    if (local) return local;
    throw new Error("Kein TTS-Backend verfügbar – /connect (OpenAI/Google) oder System-TTS installieren.");
  }

  const voice = options.voice ?? config.media?.ttsVoice ?? "alloy";
  onStatus?.(`Erzeuge Sprache über ${provider} (${voice}) …`);
  if (provider === "openai") {
    const modelId = config.media?.ttsModel ?? "tts-1";
    const result = await generateSpeech({
      model: createOpenAI({ apiKey: requireKey(config, provider) }).speech(modelId),
      text: prompt,
      voice,
      outputFormat: "mp3",
      abortSignal: options.signal,
    });
    const path = saveGeneratedMedia(dir, result.audio.uint8Array, result.audio.format || "mp3", "speech");
    return { kind: "audio", path, mimeType: `audio/${result.audio.format || "mp3"}`, backend: `openai · ${modelId}` };
  }

  // Google Speech
  const modelId = config.media?.ttsModel ?? "gemini-2.5-flash-preview-tts";
  const result = await generateSpeech({
    model: createGoogle({ apiKey: requireKey(config, provider) }).speech(modelId),
    text: prompt,
    voice,
    abortSignal: options.signal,
  });
  const path = saveGeneratedMedia(dir, result.audio.uint8Array, result.audio.format || "wav", "speech");
  return { kind: "audio", path, mimeType: `audio/${result.audio.format || "wav"}`, backend: `google · ${modelId}` };
}

/** Kurzes Video erzeugen (Google Veo über das AI SDK mit Polling). */
export async function generateVideoMedia(options: GenerateOptions): Promise<GeneratedMedia> {
  const { config, cwd, prompt, inputImagePath, onStatus } = options;
  const provider = pickVideoProvider(config);
  if (!provider) {
    throw new Error(
      "Kein Video-Backend verfügbar – /connect mit einem Google-Key oder ein MCP-Tool (z. B. Blender) nutzen.",
    );
  }
  const modelId = config.media?.videoModel ?? "veo-2.0-generate-001";
  onStatus?.(`Rendere Video über ${provider} · ${modelId} – das kann einige Minuten dauern …`);
  const model = createGoogle({ apiKey: requireKey(config, provider) }).video(modelId);
  const result = await experimental_generateVideo({
    model,
    prompt: inputImagePath ? { image: readFileSync(inputImagePath), text: prompt } : prompt,
    aspectRatio: "16:9",
    poll: { intervalMs: 5_000 },
    abortSignal: options.signal,
  });
  const dir = mediaOutputDir(config, cwd);
  const path = saveGeneratedMedia(dir, result.video.uint8Array, "mp4", "video");
  return { kind: "video", path, mimeType: "video/mp4", backend: `${provider} · ${modelId}` };
}
