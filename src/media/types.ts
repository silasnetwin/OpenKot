/** Gemeinsame Typen für multimodale Anhänge und generierte Medien. */

export type MediaKind = "image" | "audio" | "video";

export interface MediaAttachment {
  id: number;
  kind: MediaKind;
  /** Absoluter Pfad auf der Platte – nie die Binärdaten im Zustand halten. */
  path: string;
  name: string;
  mimeType: string;
  size: number;
  source: "file" | "clipboard" | "generated";
  createdAt: number;
}

export interface MediaMetadata {
  size: number;
  width?: number;
  height?: number;
  durationSeconds?: number;
}

/** Kürzel für Pills und Karten: IMG/AUD/VID. */
export function mediaTag(kind: MediaKind): string {
  return kind === "image" ? "IMG" : kind === "audio" ? "AUD" : "VID";
}

export function mediaLabel(kind: MediaKind, name: string): string {
  return `${mediaTag(kind)}: ${name}`;
}
