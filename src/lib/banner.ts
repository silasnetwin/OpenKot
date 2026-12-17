import figlet from "figlet";
import gradient from "gradient-string";

/** openKot-Brand: sattes Braun → Amber → Gold. */
export const BRAND_COLORS = ["#A47148", "#F4A261", "#FFD166"] as const;
export const BRAND_BG = "#0D0D0D";

/** Reine ASCII-Art (FIGlet "Standard") – ohne Farben, z. B. für die README. */
export function openKotAscii(): string {
  return figlet.textSync("openKot", { font: "Standard" });
}

/** ASCII-Art mit horizontalem Braun-zu-Amber-Verlauf fürs Terminal. */
export function openKotBanner(): string {
  return gradient([...BRAND_COLORS])(openKotAscii());
}
