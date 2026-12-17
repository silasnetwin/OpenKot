import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, resolve } from "node:path";
import type { MediaKind } from "./types.js";

/** Erkannte Medienformate (alles, was an die User-Nachricht angehängt werden kann). */
export const MEDIA_EXTENSIONS: Record<MediaKind, readonly string[]> = {
  image: ["png", "jpg", "jpeg", "webp", "gif"],
  audio: ["mp3", "wav", "m4a", "ogg", "flac", "webm"],
  video: ["mp4", "mov", "webm", "mkv", "avi"],
};

const MIME_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  flac: "audio/flac",
  webm: "video/webm",
  mp4: "video/mp4",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
};

/** Alle unterstützten Endungen als Regex-Alternative (lang → kurz sortiert). */
const ALL_EXTENSIONS = [...new Set(Object.values(MEDIA_EXTENSIONS).flat())].sort((a, b) => b.length - a.length);

export function extensionOf(path: string): string {
  return extname(path).replace(/^\./, "").toLowerCase();
}

/** Bild, Audio oder Video – null bei allem anderen. */
export function mediaKindForPath(path: string): MediaKind | null {
  const ext = extensionOf(path);
  if (!ext) return null;
  if (MEDIA_EXTENSIONS.image.includes(ext)) return "image";
  if (MEDIA_EXTENSIONS.audio.includes(ext)) return "audio";
  if (MEDIA_EXTENSIONS.video.includes(ext)) return "video";
  return null;
}

export function mimeTypeForPath(path: string): string {
  return MIME_TYPES[extensionOf(path)] ?? "application/octet-stream";
}

export function isMediaPath(path: string): boolean {
  return mediaKindForPath(path) !== null;
}

/** ~/… und relative Pfade auflösen. */
export function resolveMediaPath(path: string, cwd = process.cwd()): string {
  const raw = path.trim().replace(/^["']|["']$/g, "");
  if (raw === "~") return homedir();
  if (raw.startsWith("~/") || raw.startsWith("~\\")) return resolve(homedir(), raw.slice(2));
  return isAbsolute(raw) ? raw : resolve(cwd, raw);
}

export interface ExtractedMediaPaths {
  /** Existierende Medien-Dateien, absolut aufgelöst. */
  paths: string[];
  /** Der Text ohne die erkannten Pfade. */
  remaining: string;
}

/**
 * Findet Medien-Pfade in eingefügtem Text (Drag & Drop, Clipboard, getippt):
 * quoted zuerst, dann unquoted. Nur existierende Dateien zählen – so wird aus
 * „siehe screenshot.png“ kein falscher Anhang.
 */
export function extractMediaPaths(
  text: string,
  options: { cwd?: string; exists?: (path: string) => boolean } = {},
): ExtractedMediaPaths {
  const cwd = options.cwd ?? process.cwd();
  const exists = options.exists ?? existsSync;
  const found: string[] = [];
  const spans: Array<{ start: number; end: number }> = [];
  const extPattern = ALL_EXTENSIONS.join("|");

  const accept = (raw: string, start: number, end: number): void => {
    const kind = mediaKindForPath(raw);
    if (!kind) return;
    const absolute = resolveMediaPath(raw, cwd);
    if (!exists(absolute)) return;
    if (found.some((path) => path.toLowerCase() === absolute.toLowerCase())) return;
    found.push(absolute);
    spans.push({ start, end });
  };

  // Quoted Pfade (Drag & Drop liefert meist "C:\...\datei.png").
  const quoted = /"([^"\r\n]+)"|'([^'\r\n]+)'/g;
  for (const match of text.matchAll(quoted)) {
    const value = match[1] ?? match[2] ?? "";
    const index = match.index ?? 0;
    // Anführungszeichen mit entfernen – sonst bleiben sie im Resttext stehen.
    accept(value, index, index + match[0].length);
  }

  // Unquoted Pfade – quoted Bereiche überspringen.
  const unquoted = new RegExp(`[^\\s"']+\\.(?:${extPattern})(?![A-Za-z0-9])`, "gi");
  for (const match of text.matchAll(unquoted)) {
    const value = match[0];
    const index = match.index ?? 0;
    if (spans.some((span) => index < span.end && index + value.length > span.start)) continue;
    // Satzzeichen am Ende abstreifen ("…/a.png," oder "(…/a.png)").
    const cleaned = value.replace(/[),.;:!?]+$/, "");
    accept(cleaned, index, index + value.length);
  }

  if (found.length === 0) return { paths: [], remaining: text };
  let remaining = text;
  for (const span of [...spans].sort((a, b) => b.start - a.start)) {
    remaining = `${remaining.slice(0, span.start)}${remaining.slice(span.end)}`;
  }
  return { paths: found, remaining: remaining.replace(/[ \t]{2,}/g, " ").trim() };
}

/** Dateigröße defensiv – 0 wenn nicht lesbar. */
export function mediaSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}
