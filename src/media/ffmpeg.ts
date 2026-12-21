import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { resolveOnPath, spawnSync } from "../lib/proc.js";
import { safeExists } from "../lib/safeFs.js";

/** ffmpeg/ffprobe-Helfer: Video-Metadaten, Keyframes und Audio-Spur – alles best-effort. */

function run(command: string, args: string[], timeout = 30_000): { status: number | null; stdout: string } {
  try {
    const result = spawnSync(command, args, {
      encoding: "utf8",
      timeout,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 16 * 1024 * 1024,
    });
    return { status: result.status, stdout: typeof result.stdout === "string" ? result.stdout : "" };
  } catch {
    return { status: null, stdout: "" };
  }
}

export function hasBinary(name: string): boolean {
  // PATH-Lookup zuerst: kein Subprozess (und kein Konsolenfenster) nötig.
  if (resolveOnPath(name)) return true;
  return run(name, ["-version"], 4000).status === 0;
}

export function hasFfmpeg(): boolean {
  return hasBinary("ffmpeg");
}

export function hasFfprobe(): boolean {
  return hasBinary("ffprobe");
}

export interface ProbeResult {
  durationSeconds?: number;
  width?: number;
  height?: number;
  hasAudio: boolean;
  hasVideo: boolean;
}

/** ffprobe-JSON: Dauer, Auflösung und ob Audio/Video enthalten ist. */
export function probeMedia(path: string): ProbeResult | null {
  if (!hasFfprobe()) return null;
  const result = run(
    "ffprobe",
    ["-v", "error", "-show_format", "-show_streams", "-of", "json", path],
    15_000,
  );
  if (result.status !== 0 || !result.stdout.trim()) return null;
  try {
    const parsed = JSON.parse(result.stdout) as {
      format?: { duration?: string };
      streams?: Array<{ codec_type?: string; width?: number; height?: number }>;
    };
    const streams = parsed.streams ?? [];
    const video = streams.find((stream) => stream.codec_type === "video");
    const duration = Number(parsed.format?.duration);
    return {
      durationSeconds: Number.isFinite(duration) && duration > 0 ? duration : undefined,
      width: video?.width,
      height: video?.height,
      hasAudio: streams.some((stream) => stream.codec_type === "audio"),
      hasVideo: Boolean(video),
    };
  } catch {
    return null;
  }
}

/** N gleichmäßig verteilte Keyframes als PNGs – für Modelle ohne Video-Input. */
export function extractVideoFrames(path: string, outDir: string, count = 4): string[] {
  if (!hasFfmpeg()) return [];
  const probe = probeMedia(path);
  const duration = probe?.durationSeconds ?? 0;
  if (duration <= 0) return [];
  try {
    mkdirSync(outDir, { recursive: true });
  } catch {
    return [];
  }
  const frames: string[] = [];
  const safeCount = Math.max(1, Math.min(8, count));
  for (let index = 0; index < safeCount; index++) {
    // Mitte jedes gleich großen Abschnitts – nie exakt am Anfang/Ende.
    const seconds = ((index + 0.5) / safeCount) * duration;
    const target = join(outDir, `frame-${String(index).padStart(2, "0")}.png`);
    const result = run(
      "ffmpeg",
      ["-y", "-ss", seconds.toFixed(2), "-i", path, "-frames:v", "1", "-vf", "scale='min(768,iw)':-2", target],
      30_000,
    );
    if (result.status === 0 && safeExists(target)) frames.push(target);
  }
  return frames;
}

/** Audiospur als mono 16 kHz WAV – für Modelle ohne Video-Input. */
export function extractAudioTrack(path: string, outDir: string): string | null {
  if (!hasFfmpeg()) return null;
  try {
    mkdirSync(outDir, { recursive: true });
  } catch {
    return null;
  }
  const target = join(outDir, "audio.wav");
  const result = run("ffmpeg", ["-y", "-i", path, "-vn", "-ac", "1", "-ar", "16000", target], 60_000);
  return result.status === 0 && safeExists(target) ? target : null;
}
