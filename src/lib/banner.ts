import figlet from "figlet";
import gradient from "gradient-string";
import { createRequire } from "node:module";

/** openKot-Brand: sattes Braun → Amber → Gold. */
export const BRAND_COLORS = ["#A47148", "#F4A261", "#FFD166"] as const;
export const BRAND_BG = "#0D0D0D";

const require = createRequire(import.meta.url);
// src/lib bzw. dist/lib → ../../package.json ist immer die Projekt-Root.
const pkg = require("../../package.json") as { version: string };

/** Aktuelle Version (z. B. "v0.2.1") – immer live aus der package.json. */
export function openKotVersion(): string {
  return `v${pkg.version}`;
}

/** Version ohne "v" – für User-Agent & Co. */
export function openKotVersionNumber(): string {
  return pkg.version;
}

// FIGlet + Gradient sind teuer und ändern sich nie: einmal berechnen, dann
// aus dem Speicher bedienen. Der Startscreen rendert damit in Mikrosekunden.
let asciiCache: string | null = null;
let bannerCache: string | null = null;

/** Reine ASCII-Art (FIGlet "Standard") – ohne Farben, z. B. für die README. */
export function openKotAscii(): string {
  return (asciiCache ??= figlet.textSync("openKot", { font: "Standard" }));
}

/** ASCII-Art mit horizontalem Braun-zu-Amber-Verlauf fürs Terminal. */
export function openKotBanner(): string {
  return (bannerCache ??= gradient([...BRAND_COLORS])(openKotAscii()));
}
