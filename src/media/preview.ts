import type { MediaMetadata } from "./types.js";

/**
 * Optionale In-Terminal-Vorschau: TrueColor-Halfblocks (▀) aus echten Pixeln.
 * Die Pixel kommen von sharp (devDependency) – fehlt es, gibt es nur Metadaten.
 */

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

const UPPER_HALF = "▀";

/** Zwei Pixelzeilen pro Terminalzeile: Vordergrund oben, Hintergrund unten. */
export function renderHalfBlocks(pixels: readonly Rgb[], width: number, height: number): string[] {
  if (width <= 0 || height <= 0 || pixels.length < width) return [];
  const lines: string[] = [];
  const rows = Math.floor(height / 2);
  for (let row = 0; row < rows; row++) {
    let line = "";
    for (let column = 0; column < width; column++) {
      const top = pixels[row * 2 * width + column];
      const bottom = pixels[(row * 2 + 1) * width + column] ?? top;
      if (!top) continue;
      line += `\x1b[38;2;${top.r};${top.g};${top.b}m\x1b[48;2;${bottom.r};${bottom.g};${bottom.b}m${UPPER_HALF}`;
    }
    lines.push(`${line}\x1b[0m`);
  }
  return lines;
}

export interface ImagePreview {
  lines: string[];
  width: number;
  height: number;
  meta: MediaMetadata;
}

/**
 * Lädt ein Bild über sharp, skaliert es auf maxWidth und rendert Halfblocks.
 * null, wenn sharp fehlt oder das Format nicht dekodierbar ist.
 */
export async function imagePreview(path: string, maxWidth = 44, maxHeight = 20): Promise<ImagePreview | null> {
  try {
    const sharpModule = (await import("sharp")).default;
    const image = sharpModule(path);
    const metadata = await image.metadata();
    const width = Math.max(1, Math.min(maxWidth, metadata.width ?? maxWidth));
    const height = Math.max(2, Math.min(maxHeight, metadata.height ?? maxHeight));
    const { data, info } = await image
      .resize({ width, height, fit: "inside" })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const pixels: Rgb[] = [];
    for (let index = 0; index < data.length; index += 3) {
      pixels.push({ r: data[index], g: data[index + 1], b: data[index + 2] });
    }
    const evenHeight = info.height % 2 === 0 ? info.height : info.height - 1;
    return {
      lines: renderHalfBlocks(pixels, info.width, evenHeight),
      width: info.width,
      height: evenHeight,
      meta: { size: 0, width: metadata.width, height: metadata.height },
    };
  } catch {
    return null;
  }
}
