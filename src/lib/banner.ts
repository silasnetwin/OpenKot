import figlet from "figlet";
import gradient from "gradient-string";
import { createRequire } from "node:module";
import { activeTheme } from "../ui/themes.js";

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

// FIGlet + Gradient sind teuer: einmal pro Theme berechnen, dann aus dem
// Speicher bedienen. Der Startscreen rendert damit in Mikrosekunden.
let asciiCache: string | null = null;
let bannerCache: { theme: string; text: string } | null = null;

/** Reine ASCII-Art (FIGlet "Standard") – ohne Farben, z. B. für die README. */
export function openKotAscii(): string {
  return (asciiCache ??= figlet.textSync("openKot", { font: "Standard" }));
}

/** ASCII-Art im Verlauf des aktiven Themes (wechselt live mit). */
export function openKotBanner(): string {
  const theme = activeTheme();
  if (bannerCache?.theme === theme.name) return bannerCache.text;
  const text = gradient([...theme.colors.gradient])(openKotAscii());
  bannerCache = { theme: theme.name, text };
  return text;
}
