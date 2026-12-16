import chalk from "chalk";

/**
 * Brand-Palette aus dem Logo: Grün → Cyan → Violett.
 * Hex-Farben funktionieren in jedem modernen Terminal (Truecolor),
 * ältere Terminals fallen automatisch auf die nächstliegende Farbe zurück.
 */
export const brand = {
  green: chalk.hex("#00e0a0"),
  cyan: chalk.hex("#00d9ff"),
  blue: chalk.hex("#4d8dff"),
  violet: chalk.hex("#a78bfa"),
};

/** Kurze, lockere Kumpel-Ansage. */
export function kumpel(text: string): string {
  return `${brand.green("🤝 ck")} ${text}`;
}

export const hint = chalk.gray;
export const warn = chalk.yellow;
export const fail = chalk.red;
export const ok = chalk.green;
export const accent = brand.cyan;
export const bold = chalk.bold;

/** Färbt Text zeilenweise entlang des Grün→Cyan→Violett-Verlaufs. */
export function gradient(lines: string[]): string[] {
  const stops = [brand.green, brand.cyan, brand.blue, brand.violet];
  return lines.map((line, index) => {
    const position = lines.length <= 1 ? 0 : (index / (lines.length - 1)) * (stops.length - 1);
    const low = Math.floor(position);
    const high = Math.min(stops.length - 1, low + 1);
    const nearest = position - low < high - position ? stops[low] : stops[high];
    return nearest(line);
  });
}

const spinnerFrames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export interface Spinner {
  stop(finalText?: string): void;
}

/** Kleiner Terminal-Spinner; ohne TTY wird einfach eine Zeile ausgegeben. */
export function startSpinner(text: string): Spinner {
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
