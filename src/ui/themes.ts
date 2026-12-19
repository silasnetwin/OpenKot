import chalk from "chalk";
import { brand, setBrandGradient } from "../lib/ui.js";

/**
 * Zentrales Theme-System: ein Farbpalette-Datensatz pro Thema. Die aktiven
 * Farben werden in das bestehende `brand`-Objekt geschrieben – dadurch folgen
 * Borders, Badges, Fortschrittsbalken, Highlights und Banner automatisch dem
 * aktiven Theme, ohne dass jeder Aufrufer umgebaut werden muss.
 */

export const THEME_NAMES = ["amber", "cobalt", "monochrome", "emerald"] as const;
export type ThemeName = (typeof THEME_NAMES)[number];

export interface ThemeColors {
  /** Terminal-Hintergrund (Doku/Hinweis – das Terminal selbst malen wir nicht um). */
  background: string;
  /** Dunkle Fläche für Tab-Leiste & Karten. */
  surface: string;
  /** Hervorgehobene Fläche (aktiver Tab). */
  surfaceActive: string;
  /** Deutlich sichtbare Textauswahl (Eingabefeld & Chat). */
  selectionBg: string;
  selectionFg: string;
  /** Dezente, aber sichtbare Schiene der Chat-Scrollbar. */
  scrollTrack: string;
  /** Blickdichter Hintergrund für schwebende Overlays/Modals. */
  modal: string;
  /** Brand-Verlauf für Banner und Titel. */
  gradient: readonly string[];
  bark: string;
  sand: string;
  amber: string;
  dimBark: string;
  warmGray: string;
  label: string;
  white: string;
  coral: string;
}

export interface ThemeDefinition {
  name: ThemeName;
  label: string;
  description: string;
  colors: ThemeColors;
}

export const THEMES: Record<ThemeName, ThemeDefinition> = {
  amber: {
    name: "amber",
    label: "Amber",
    description: "Espresso-Amber-Gold (Standard)",
    colors: {
      background: "#0D0D0D",
      surface: "#111114",
      modal: "#16161A",
      surfaceActive: "#1C1C22",
      selectionBg: "#5C3D1E",
      selectionFg: "#FFFFFF",
      scrollTrack: "#3A3A42",
      gradient: ["#A47148", "#D4A373", "#F4A261", "#FFD166"],
      bark: "#A47148",
      sand: "#F4A261",
      amber: "#FFD166",
      dimBark: "#6B4620",
      warmGray: "#5C5346",
      label: "#8A8071",
      white: "#F2EADF",
      coral: "#E85D4A",
    },
  },
  cobalt: {
    name: "cobalt",
    label: "Cobalt",
    description: "Clean Blue / Slate auf #0B0E14",
    colors: {
      background: "#0B0E14",
      surface: "#0F141D",
      modal: "#101827",
      surfaceActive: "#182234",
      selectionBg: "#274A73",
      selectionFg: "#FFFFFF",
      scrollTrack: "#2C3A52",
      gradient: ["#2B6CB0", "#4299E1", "#63B3ED", "#90CDF4"],
      bark: "#2B6CB0",
      sand: "#63B3ED",
      amber: "#90CDF4",
      dimBark: "#1A365D",
      warmGray: "#3A4A63",
      label: "#7D8FA8",
      white: "#E6EDF5",
      coral: "#F07167",
    },
  },
  monochrome: {
    name: "monochrome",
    label: "Monochrome",
    description: "Minimal Black & White",
    colors: {
      background: "#0A0A0A",
      surface: "#101010",
      modal: "#141414",
      surfaceActive: "#1E1E1E",
      selectionBg: "#454545",
      selectionFg: "#FFFFFF",
      scrollTrack: "#3A3A3A",
      gradient: ["#555555", "#999999", "#CCCCCC", "#FFFFFF"],
      bark: "#6B6B6B",
      sand: "#A3A3A3",
      amber: "#E5E5E5",
      dimBark: "#3F3F3F",
      warmGray: "#4A4A4A",
      label: "#808080",
      white: "#FFFFFF",
      coral: "#C0C0C0",
    },
  },
  emerald: {
    name: "emerald",
    label: "Emerald",
    description: "Matrix / Terminal Sage auf #0B0F0D",
    colors: {
      background: "#0B0F0D",
      surface: "#0E1511",
      modal: "#101A14",
      surfaceActive: "#16241C",
      selectionBg: "#24523A",
      selectionFg: "#F0FFF7",
      scrollTrack: "#2C4236",
      gradient: ["#2F6F4F", "#4E9F6F", "#7BC496", "#B4E4C4"],
      bark: "#2F6F4F",
      sand: "#7BC496",
      amber: "#B4E4C4",
      dimBark: "#1F4A34",
      warmGray: "#35513F",
      label: "#75937F",
      white: "#E3F2E8",
      coral: "#E07A5F",
    },
  },
};

let currentTheme: ThemeName = "amber";

export function isThemeName(value: string): value is ThemeName {
  return (THEME_NAMES as readonly string[]).includes(value);
}

/** Name des aktuell aktiven Themes. */
export function activeThemeName(): ThemeName {
  return currentTheme;
}

/** Datensatz des aktiven Themes. */
export function activeTheme(): ThemeDefinition {
  return THEMES[currentTheme];
}

/**
 * Aktiviert ein Theme: schreibt die Farben in `brand` und setzt den
 * Brand-Verlauf neu. Gibt den tatsächlich aktiven Namen zurück.
 */
export function applyTheme(name: ThemeName | string | undefined): ThemeName {
  const next: ThemeName = name && isThemeName(name) ? name : "amber";
  const { colors } = THEMES[next];
  currentTheme = next;
  brand.bark = chalk.hex(colors.bark);
  brand.sand = chalk.hex(colors.sand);
  brand.amber = chalk.hex(colors.amber);
  brand.dimBark = chalk.hex(colors.dimBark);
  brand.warmGray = chalk.hex(colors.warmGray);
  brand.label = chalk.hex(colors.label);
  brand.white = chalk.hex(colors.white);
  brand.coral = chalk.hex(colors.coral);
  brand.hairline = chalk.hex(colors.warmGray);
  brand.selection = chalk.bgHex(colors.selectionBg).hex(colors.selectionFg);
  brand.scrollTrack = chalk.hex(colors.scrollTrack);
  setBrandGradient(colors.gradient);
  return next;
}

/** Nächstes Theme in der Liste (für /theme ohne Argument). */
export function cycleTheme(current: ThemeName = currentTheme): ThemeName {
  const index = THEME_NAMES.indexOf(current);
  return THEME_NAMES[(index + 1) % THEME_NAMES.length];
}
