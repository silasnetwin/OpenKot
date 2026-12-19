import chalk from "chalk";
import gradient from "gradient-string";

/**
 * openKot-Brand: Braun → Amber → Gold (#A47148 → #F4A261 → #FFD166).
 * Hex-Farben funktionieren in jedem modernen Terminal (Truecolor),
 * ältere Terminals fallen automatisch auf die nächstliegende Farbe zurück.
 */
export const brand = {
  bark: chalk.hex("#A47148"),
  sand: chalk.hex("#F4A261"),
  amber: chalk.hex("#FFD166"),
  dimBark: chalk.hex("#6B4620"),
  /** Gedämpftes Warmgrau für Rahmen und Linien. */
  warmGray: chalk.hex("#5C5346"),
  /** Dezente Labels in der Sidebar. */
  label: chalk.hex("#8A8071"),
  /** Strahlendes, warmes Weiß für Werte. */
  white: chalk.hex("#F2EADF"),
  /** Korallrot für Warnungen / vollen Kontext. */
  coral: chalk.hex("#E85D4A"),
  /** Feine Trennlinien in Modals und Panels. */
  hairline: chalk.hex("#5C5346"),
  /** Hintergrund der markierten Zeile in Listen. */
  selection: chalk.bgHex("#5C3D1E").hex("#FFFFFF"),
  /** Schiene der Chat-Scrollbar – sichtbar, aber dezent. */
  scrollTrack: chalk.hex("#3A3A42"),
};

/**
 * Brand-Verlauf für Überschriften und Box-Titel. Der aktive Verlauf kommt
 * aus dem Theme (src/ui/themes.ts) und wird zur Laufzeit ausgetauscht.
 */
let activeGradient = gradient(["#F4A261", "#FFD166"]);

export const goldGradient = (text: string): string => activeGradient(text);

/** Setzt den Brand-Verlauf neu (wird von applyTheme aufgerufen). */
export function setBrandGradient(stops: readonly string[]): void {
  if (stops.length >= 2) activeGradient = gradient([...stops]);
}

/** Kurze, lockere openKot-Ansage. */
export function kot(text: string): string {
  return `${brand.amber("▸ ok")} ${text}`;
}

export const hint = chalk.gray;
export const warn = chalk.yellow;
export const fail = chalk.red;
export const ok = chalk.green;
export const accent = brand.amber;
export const accentSecondary = brand.sand;
export const bold = chalk.bold;

/**
 * Optionale Ausgabe-Senke: In der Vollbild-TUI schreiben Spinner & Co.
 * in das Chat-Log statt direkt auf stdout (sonst zerschreddert es das Layout).
 */
export interface UiOutput {
  write(text: string): void;
  spinner(text: string): Spinner;
}

let customOutput: UiOutput | null = null;

export function setUiOutput(output: UiOutput | null): void {
  customOutput = output;
}

export function getUiOutput(): UiOutput | null {
  return customOutput;
}

export interface Spinner {
  stop(finalText?: string): void;
}

const spinnerFrames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** Kleiner Terminal-Spinner; ohne TTY wird einfach eine Zeile ausgegeben. */
export function startSpinner(text: string): Spinner {
  if (customOutput) return customOutput.spinner(text);

  if (!process.stdout.isTTY) {
    console.log(hint(text));
    return {
      stop(finalText?: string) {
        if (finalText) console.log(finalText);
      },
    };
  }

  let frame = 0;
  const timer = setInterval(() => {
    process.stdout.write(`\r${accent(spinnerFrames[frame++ % spinnerFrames.length])} ${text}`);
  }, 90);

  return {
    stop(finalText?: string) {
      clearInterval(timer);
      process.stdout.write("\r\x1b[2K");
      if (finalText) console.log(finalText);
    },
  };
}
