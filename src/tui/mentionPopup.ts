import type { ProjectIndex } from "../context/projectIndex.js";
import { pickContextItems, type ContextItem } from "./contextPicker.js";

/**
 * @-Datei-Popup: baut die Vorschlagsliste aus dem nativen Projekt-Index
 * (Dateien + Ordner, ohne node_modules/.git/dist) und filtert live fuzzy.
 */
export function mentionPopupItems(
  index: ProjectIndex,
  input: { token: string; cwd: string; limit?: number },
): ContextItem[] {
  return pickContextItems({
    token: input.token,
    files: index.files(),
    cwd: input.cwd,
    limit: input.limit ?? 8,
  });
}
