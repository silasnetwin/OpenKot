import chalk from "chalk";

/**
 * openKumpel-Brand: Violett → Pink (#9B5DE5 → #F15BB5).
 * Hex-Farben funktionieren in jedem modernen Terminal (Truecolor),
 * ältere Terminals fallen automatisch auf die nächstliegende Farbe zurück.
 */
export const brand = {
  violet: chalk.hex("#9B5DE5"),
  magenta: chalk.hex("#C75CD0"),
  pink: chalk.hex("#F15BB5"),
  dimViolet: chalk.hex("#7C4DB8"),
};

/** Kurze, lockere Kumpel-Ansage. */
export function kumpel(text: string): string {
  return `${brand.violet("🤝 ck")} ${text}`;
}

export const hint = chalk.gray;
export const warn = chalk.yellow;
export const fail = chalk.red;
export const ok = chalk.green;
export const accent = brand.violet;
export const accentSecondary = brand.pink;
export const bold = chalk.bold;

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
