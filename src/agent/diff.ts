import chalk from "chalk";
import { structuredPatch } from "diff";

const MAX_RENDERED_LINES = 240;

/** Farbiger Unified-Diff zwischen zwei Dateiständen (before = null: neue Datei). */
export function renderDiff(path: string, before: string | null, after: string): string {
  const isNew = before === null;
  const header = isNew
    ? `${chalk.green("neu")} ${chalk.bold(path)}`
    : `${chalk.cyan("ändern")} ${chalk.bold(path)}`;

  const patch = structuredPatch(isNew ? "/dev/null" : `a/${path}`, `b/${path}`, before ?? "", after, "", "", {
    context: 3,
  });

  if (patch.hunks.length === 0) return `${header} ${chalk.gray("(keine Unterschiede)")}`;

  const lines: string[] = [
    header,
    chalk.gray(`--- ${isNew ? "/dev/null" : `a/${path}`}`),
    chalk.gray(`+++ b/${path}`),
  ];

  let rendered = 0;
  for (const hunk of patch.hunks) {
    lines.push(chalk.magenta(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`));
    let oldNo = hunk.oldStart;
    let newNo = hunk.newStart;
    for (const line of hunk.lines) {
      if (rendered++ >= MAX_RENDERED_LINES) {
        lines.push(chalk.gray("… (Diff gekürzt)"));
        return lines.join("\n");
      }
      if (line.startsWith("+")) {
        lines.push(`${chalk.gray(String(newNo++).padStart(4))} ${chalk.green(line)}`);
      } else if (line.startsWith("-")) {
        lines.push(`${chalk.gray(String(oldNo++).padStart(4))} ${chalk.red(line)}`);
      } else if (line.startsWith("\\")) {
        lines.push(chalk.gray(`     ${line}`));
      } else {
        lines.push(`${chalk.gray(String(oldNo++).padStart(4))} ${chalk.gray(line)}`);
        newNo++;
      }
    }
  }
  return lines.join("\n");
}
