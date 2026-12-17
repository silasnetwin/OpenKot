import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isInsideGitRepo, repoRoot } from "../lib/git.js";

const RULE_FILES = ["AGENTS.md", ".kotrules", ".kumpelrules"];
const MAX_RULES_CHARS = 20_000;

export interface ProjectRules {
  source: string;
  content: string;
}

/**
 * Sucht AGENTS.md / .kotrules (inkl. Legacy .kumpelrules) im Arbeitsverzeichnis
 * und (falls verschieden) im Repo-Root. Mehrere gefundene Dateien werden kombiniert.
 */
export function loadProjectRules(cwd = process.cwd()): ProjectRules[] {
  const dirs = [resolve(cwd)];
  if (isInsideGitRepo(cwd)) {
    const root = repoRoot(cwd);
    if (root && !dirs.includes(root)) dirs.push(root);
  }

  const found: ProjectRules[] = [];
  for (const dir of dirs) {
    for (const name of RULE_FILES) {
      const file = join(dir, name);
      if (!existsSync(file)) continue;
      try {
        let content = readFileSync(file, "utf8");
        if (content.length > MAX_RULES_CHARS) content = `${content.slice(0, MAX_RULES_CHARS)}\n… (gekürzt)`;
        found.push({ source: file, content: content.trim() });
      } catch {
        // Unlesbar – einfach überspringen.
      }
    }
  }
  return found;
}
