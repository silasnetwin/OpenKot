import figlet from "figlet";
import gradient from "gradient-string";

/** openKumpel-Brand: Violett → Pink. */
export const BRAND_COLORS = ["#9B5DE5", "#F15BB5"] as const;
export const BRAND_BG = "#0D0D0D";

/** Reine ASCII-Art (FIGlet "Standard") – ohne Farben, z. B. für die README. */
export function openKumpelAscii(): string {
  return figlet.textSync("openKumpel", { font: "Standard" });
}

/** ASCII-Art mit horizontalem Violett-zu-Pink-Verlauf fürs Terminal. */
export function openKumpelBanner(): string {
  return gradient([...BRAND_COLORS])(openKumpelAscii());
}
