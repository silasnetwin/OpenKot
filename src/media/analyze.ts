import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { generateText, type FilePart, type ImagePart, type LanguageModel } from "ai";
import type { CkConfig, ProviderName } from "../agent/config.js";
import { pickAnalysisFallback, supportsModality } from "./capabilities.js";
import { extractAudioTrack, extractVideoFrames, probeMedia } from "./ffmpeg.js";
import type { MediaAttachment } from "./types.js";

/**
 * Routing für multimodale Eingaben: native Parts, wenn das aktive Modell das
 * Medium versteht – sonst Media-Provider-Fallback oder ffmpeg-Keyframes.
 */

/** Größere Dateien nicht inline in die Message kopieren (Session/RAM). */
export const MAX_INLINE_MEDIA_BYTES = 20 * 1024 * 1024;

export type MediaPart = ImagePart | FilePart;

/** AI-SDK-Part aus einer Datei – Bilder als image, Audio/Video als file. */
export function toModelPart(attachment: MediaAttachment): MediaPart | null {
  if (attachment.size > MAX_INLINE_MEDIA_BYTES) return null;
  try {
    const data = readFileSync(attachment.path);
    if (attachment.kind === "image") {
      return { type: "image", image: data, mediaType: attachment.mimeType };
    }
    return { type: "file", data, mediaType: attachment.mimeType, filename: attachment.name };
  } catch {
    return null;
  }
}

export function canReadNatively(provider: ProviderName, model: string, attachment: MediaAttachment): boolean {
  return supportsModality(provider, model, attachment.kind) && attachment.size <= MAX_INLINE_MEDIA_BYTES;
}

export interface AnalyzeOptions {
  attachment: MediaAttachment;
  provider: ProviderName;
  model: string;
  config: CkConfig;
  resolveModel: (config: CkConfig) => LanguageModel;
  /** Temporärer Ordner für Keyframes/Audio. */
  tmpDir: string;
}

export interface AnalyzedMedia {
  /** Nativer Part, falls das aktive Modell das Medium direkt versteht. */
  part?: MediaPart;
  /** Text-Fallback (Beschreibung/Transkript), sonst an den Prompt gehängt. */
  description?: string;
  /** Kurzer Hinweis für die Chat-Karte. */
  note: string;
}

/** Beschreibt ein Medium mit einem multimodal fähigen Modell. */
export async function describeMedia(
  attachment: MediaAttachment,
  model: LanguageModel,
  prompt?: string,
): Promise<string> {
  const part = toModelPart(attachment);
  if (!part) throw new Error(`zu groß für den direkten Anhang: ${attachment.name}`);
  const result = await generateText({
    model,
    system:
      "Beschreibe das angehängte Medium knapp und faktenreich auf Deutsch. Bei Audio transkribiere den gesprochenen Inhalt. Bei Video beschreibe Szenen und gesprochenen Text. Zero-Emoji-Policy.",
    messages: [
      {
        role: "user",
        content: [{ type: "text", text: prompt ?? `Analysiere ${attachment.name} (${attachment.mimeType}).` }, part],
      },
    ],
    maxOutputTokens: 700,
    abortSignal: AbortSignal.timeout(60_000),
  });
  return result.text.trim();
}

function frameAttachment(parent: MediaAttachment, path: string, id: number): MediaAttachment {
  let size = 0;
  try {
    size = statSync(path).size;
  } catch {
    // ignore
  }
  return {
    id,
    kind: "image",
    path,
    name: basename(path),
    mimeType: "image/png",
    size,
    source: "generated",
    createdAt: Date.now(),
    // parent bleibt implizit über den Aufrufer bekannt
  };
}

/**
 * Entscheidet und führt das beste Vorgehen aus:
 * nativ → Media-Provider-Beschreibung → ffmpeg-Keyframes + Audiospur → Hinweis.
 */
export async function analyzeMediaAttachment(options: AnalyzeOptions): Promise<AnalyzedMedia> {
  const { attachment, provider, model, config } = options;

  if (canReadNatively(provider, model, attachment)) {
    const part = toModelPart(attachment);
    if (part) return { part, note: `${attachment.name} nativ angehängt` };
  }

  const fallback = pickAnalysisFallback(config, attachment.kind);
  if (fallback) {
    try {
      const description = await describeMedia(
        attachment,
        options.resolveModel({ ...config, provider: fallback.provider, model: fallback.model }),
      );
      return {
        description: `[${attachment.name} · analysiert mit ${fallback.provider}/${fallback.model}]\n${description}`,
        note: `${attachment.name} beschrieben via ${fallback.provider}`,
      };
    } catch {
      // Weiter mit lokalen Werkzeugen.
    }
  }

  if (attachment.kind === "video") {
    const probe = probeMedia(attachment.path);
    const frames = extractVideoFrames(attachment.path, options.tmpDir, 4);
    const frameDescriptions: string[] = [];
    const imageFallback = pickAnalysisFallback(config, "image");
    if (imageFallback) {
      for (const [index, frame] of frames.slice(0, 4).entries()) {
        try {
          const description = await describeMedia(
            frameAttachment(attachment, frame, attachment.id * 100 + index),
            options.resolveModel({ ...config, provider: imageFallback.provider, model: imageFallback.model }),
            "Beschreibe diesen Video-Keyframe knapp (Szene, Objekte, Text).",
          );
          frameDescriptions.push(description);
        } catch {
          // Nächster Frame.
        }
      }
    }

    let transcript: string | null = null;
    const audioPath = probe?.hasAudio ? extractAudioTrack(attachment.path, options.tmpDir) : null;
    if (audioPath) {
      const audioFallback = pickAnalysisFallback(config, "audio");
      if (audioFallback) {
        try {
          const audioAttachment = frameAttachment(attachment, audioPath, attachment.id * 100 + 99);
          audioAttachment.kind = "audio";
          audioAttachment.mimeType = "audio/wav";
          transcript = await describeMedia(
            audioAttachment,
            options.resolveModel({ ...config, provider: audioFallback.provider, model: audioFallback.model }),
            "Transkribiere die Audiospur dieses Videos.",
          );
        } catch {
          // Ohne Transkript geht es auch.
        }
      }
    }

    const meta = [
      probe?.durationSeconds ? `${probe.durationSeconds.toFixed(1)}s` : null,
      probe?.width && probe?.height ? `${probe.width}x${probe.height}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    const description = [
      `[Video ${attachment.name}${meta ? ` · ${meta}` : ""}]`,
      frameDescriptions.length > 0
        ? `Keyframes:\n${frameDescriptions.map((text, index) => `- Frame ${index + 1}: ${text}`).join("\n")}`
        : frames.length > 0
          ? `${frames.length} Keyframes extrahiert, aber kein Vision-Modell verfügbar.`
          : null,
      transcript
        ? `Audiospur:\n${transcript}`
        : audioPath
          ? "Audiospur extrahiert, aber kein Audio-Modell verfügbar."
          : null,
    ]
      .filter(Boolean)
      .join("\n");
    return { description, note: `Video zerlegt: ${attachment.name}` };
  }

  return {
    description: `[${attachment.name}: ${attachment.kind} kann das aktive Modell nicht lesen – richtet einen Media-Provider (z. B. Google Gemini) in /media ein.]`,
    note: `kein Media-Backend für ${attachment.name}`,
  };
}
