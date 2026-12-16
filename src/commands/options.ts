import type { LanguageModel } from "ai";

export interface AgentCommandOptions {
  /** Bereits aufgelöstes Modell (z. B. aus der TUI). */
  model?: LanguageModel;
  /** Bestätigungen automatisch erlauben (für Skripte). */
  yes?: boolean;
}
