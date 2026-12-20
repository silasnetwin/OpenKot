import chalk from "chalk";
import { structuredPatch } from "diff";
import { brand } from "../lib/ui.js";

/**
 * Kompakter Unified-Diff fürs Chat-Log unter Tool-Karten: entfernte Zeilen
 * gedimmt rot, hinzugefügte klar grün, Zeilennummern am Rand. Große Änderungen
 * werden nach maxLines gekürzt – vollständig einsehbar über /diff.
 */
export function renderCompactDiff(
  path: string,
  before: string | null,
  after: string,
  options: { maxLines?: number; context?: number } = {},
): string[] {
  const maxLines = Math.max(4, options.maxLines ?? 25);
  const patch = structuredPatch(`a/${path}`, `b/${path}`, before ?? "", after, "", "", {
    context: options.context ?? 1,
  });
  if (patch.hunks.length === 0) return [chalk.gray(`  keine inhaltliche Änderung: ${path}`)];

  const out: string[] = [`${brand.amber("▸")} ${chalk.gray(path)}`];
  let omitted = 0;
  let firstHunk = true;
  for (const hunk of patch.hunks) {
    let oldNo = hunk.oldStart;
    let newNo = hunk.newStart;
    if (!firstHunk && out.length < maxLines) out.push(chalk.gray("  …"));
    firstHunk = false;
    for (const line of hunk.lines) {
      const kind = line[0];
      if (kind === "\\") continue; // "\ No newline at end of file"
      if (kind === " ") {
        oldNo++;
        newNo++;
        continue; // Kontext weglassen – die Änderung zählt
      }
      if (out.length >= maxLines) {
        omitted++;
        if (kind === "-") oldNo++;
        else newNo++;
        continue;
      }
      if (kind === "+") {
        out.push(`${chalk.gray(String(newNo++).padStart(4))} ${chalk.green(`+ ${line.slice(1).trimEnd()}`)}`);
      } else if (kind === "-") {
        out.push(`${chalk.gray(String(oldNo++).padStart(4))} ${chalk.red.dim(`- ${line.slice(1).trimEnd()}`)}`);
      }
    }
  }
  if (omitted > 0) out.push(chalk.gray(`  + ${omitted} weitere Zeilen – /diff zeigt alles`));
  return out;
}
