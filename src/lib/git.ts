import { execFileSync } from "node:child_process";
import { fail } from "./ui.js";

const MAX_BUFFER = 64 * 1024 * 1024;

function git(args: string[], cwd = process.cwd()): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Rohe git-Ausgabe für lesende Befehle (wirft bei Fehlern). */
export function gitOutput(args: string[], cwd = process.cwd()): string {
  return git(args, cwd);
}

export function isInsideGitRepo(cwd = process.cwd()): boolean {
  try {
    git(["rev-parse", "--is-inside-work-tree"], cwd);
    return true;
  } catch {
    return false;
  }
}

export function repoRoot(cwd = process.cwd()): string | null {
  try {
    return git(["rev-parse", "--show-toplevel"], cwd).trim();
  } catch {
    return null;
  }
}

/** Bricht freundlich ab, wenn wir nicht in einem Git-Repo sind. */
export function ensureGitRepo(): void {
  if (!isInsideGitRepo()) {
    console.error(fail("Hier ist kein Git-Repo – ok braucht eins. (`git init` hilft.)"));
    process.exit(1);
  }
}

export function stagedDiff(): string {
  try {
    return git(["diff", "--staged"]).trim();
  } catch {
    return "";
  }
}

export function unstagedDiff(): string {
  try {
    return git(["diff"]).trim();
  } catch {
    return "";
  }
}

/** Staged diff, falls vorhanden – sonst der unstaged diff. */
export function currentDiff(): string {
  return stagedDiff() || unstagedDiff();
}

/** Aktueller Branch (oder null außerhalb eines Repos / im detached HEAD). */
export function currentBranch(cwd = process.cwd()): string | null {
  try {
    const branch = git(["rev-parse", "--abbrev-ref", "HEAD"], cwd).trim();
    return branch && branch !== "HEAD" ? branch : null;
  } catch {
    return null;
  }
}

export function gitStatusShort(): string {
  try {
    return git(["status", "--short"]).trim();
  } catch {
    return "";
  }
}

/** Alle Dateien im Repo (getrackt + untracked, ohne ignorierte) – die automatische Dateifindung. */
export function listRepoFiles(cwd = process.cwd()): string[] {
  try {
    return git(["ls-files", "--cached", "--others", "--exclude-standard"], cwd)
      .split(/\r?\n/)
      .filter((line) => line.length > 0);
  } catch {
    return [];
  }
}

export function commitWithMessage(message: string): void {
  execFileSync("git", ["commit", "-m", message], { stdio: "inherit" });
}
