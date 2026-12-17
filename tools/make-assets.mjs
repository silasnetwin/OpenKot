// Baut alle openKot-Assets neu:
//   assets/banner.png  – breiter ASCII-Schriftzug "openKot"
//   assets/icon.png    – quadratisches "oK"-Monogramm
//   assets/icon.ico    – Windows-ICO (16, 32, 48, 256 px)
// Farbverlauf: #A47148 → #F4A261 → #FFD166 auf #0D0D0D.
// Aufruf: npm run assets
import { writeFile } from "node:fs/promises";
import figlet from "figlet";
import pngToIco from "png-to-ico";
import sharp from "sharp";

const GRADIENT = ["#A47148", "#F4A261", "#FFD166"];
const BG = "#0D0D0D";
const FONT_STACK = "Cascadia Mono, Consolas, Courier New, monospace";
// Monospace-Metrik: Zellenbreite ≈ 0.6 × Schriftgröße, Zeilenhöhe ≈ 1.02 × Schriftgröße.
const CELL_RATIO = 0.6;
const LINE_RATIO = 1.02;

function asciiLines(text) {
  return figlet
    .textSync(text, { font: "Standard" })
    .replace(/\s+$/, "")
    .split("\n");
}

function escapeXml(char) {
  return char
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Baut eine SVG mit Zeichen für Zeichen exakt auf dem Monospace-Raster –
 * so bleibt die ASCII-Art auch bei Font-Fallbacks sauber ausgerichtet.
 */
function asciiSvg(lines, { width, height }) {
  const padding = Math.round(Math.min(width, height) * 0.06);
  const columns = Math.max(...lines.map((line) => line.length));
  const rows = lines.length;
  const fontSize = Math.min(
    (width - padding * 2) / (columns * CELL_RATIO),
    (height - padding * 2) / (rows * LINE_RATIO),
  );
  const cellWidth = fontSize * CELL_RATIO;
  const lineHeight = fontSize * LINE_RATIO;
  const gridWidth = columns * cellWidth;
  const gridHeight = rows * lineHeight;
  const offsetX = (width - gridWidth) / 2;
  const offsetY = (height - gridHeight) / 2 + fontSize * 0.82;

  const glyphs = lines
    .map((line, row) =>
      [...line]
        .map((char, column) => {
          if (char === " ") return "";
          const x = offsetX + column * cellWidth;
          const y = offsetY + row * lineHeight;
          return `<text x="${x.toFixed(2)}" y="${y.toFixed(2)}">${escapeXml(char)}</text>`;
        })
        .join(""),
    )
    .join("\n    ");

  const stops = GRADIENT.map(
    (color, index) =>
      `      <stop offset="${(index / (GRADIENT.length - 1)).toFixed(3)}" stop-color="${color}"/>`,
  ).join("\n");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="brand" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${width}" y2="0">
${stops}
    </linearGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="${BG}"/>
  <g fill="url(#brand)" font-family="${FONT_STACK}" font-size="${fontSize.toFixed(2)}" font-weight="600" xml:space="preserve">
    ${glyphs}
  </g>
</svg>`;
}

function bannerSvg() {
  const lines = asciiLines("openKot");
  const width = 1600;
  const columns = Math.max(...lines.map((line) => line.length));
  const fontSize = (width - 2 * 96) / (columns * CELL_RATIO);
  const height = Math.ceil(lines.length * fontSize * LINE_RATIO + 2 * 96);
  return asciiSvg(lines, { width, height });
}

function iconSvg() {
  const lines = asciiLines("oK");
  return asciiSvg(lines, { width: 1024, height: 1024 });
}

await sharp(Buffer.from(bannerSvg())).png().toFile("assets/banner.png");
await sharp(Buffer.from(iconSvg())).png().toFile("assets/icon.png");

const sizes = [16, 32, 48, 256];
const pngs = await Promise.all(
  sizes.map((size) =>
    sharp("assets/icon.png")
      .resize(size, size, { fit: "contain", background: { r: 13, g: 13, b: 13, alpha: 1 } })
      .png()
      .toBuffer(),
  ),
);
await writeFile("assets/icon.ico", await pngToIco(pngs));

console.log(`assets/banner.png, assets/icon.png, assets/icon.ico geschrieben (ICO: ${sizes.join(", ")} px)`);
