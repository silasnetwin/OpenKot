import { execFile, execFileSync } from "./proc.js";
import { existsSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fail } from "./ui.js";

const MAX_BUFFER = 64 * 1024 * 1024;
const MAX_DIFF_FILE_BYTES = 200_000;

/** Kurzlebiger Cache für teure Git-Abfragen – kein Subprozess pro Turn. */
const GIT_CACHE_TTL_MS = 10_000;
const gitCache = new Map<string, { at: number; value: unknown }>();
const gitAsyncCache = new Map<string, { at: number; value: Promise<unknown> }>();

function cachedGit<T>(key: string, compute: () => T): T {
  const hit = gitCache.get(key);
  const now = Date.now();
  if (hit && now - hit.at < GIT_CACHE_TTL_MS) return hit.value as T;
  const value = compute();
  gitCache.set(key, { at: now, value });
  return value;
}

/** Wie cachedGit, aber für nicht-blockierende Abfragen (Sidebar). */
function cachedGitAsync<T>(key: string, compute: () => Promise<T>): Promise<T> {
  const hit = gitAsyncCache.get(key);
  const now = Date.now();
  if (hit && now - hit.at < GIT_CACHE_TTL_MS) return hit.value as Promise<T>;
  const value = compute();
  gitAsyncCache.set(key, { at: now, value });
  return value;
}

/** Nach Datei-Änderungen oder schreibenden Git-Aktionen den Cache verwerfen. */
export function invalidateGitCache(): void {
  gitCache.clear();
  gitAsyncCache.clear();
}

function git(args: string[], cwd = process.cwd()): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  }) as string;
}

/**
 * Non-blockender git-Aufruf für die TUI: Der Event-Loop und damit die Eingabe
 * bleiben frei, während status/diff im Hintergrund laufen.
 */
async function gitAsync(args: string[], cwd = process.cwd()): Promise<string> {
  const { stdout } = await execFile("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
  });
  return stdout;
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

// ── Spawn-freie Repo-Erkennung für Render-Pfade ───────────────────────
// Sidebar/Modals rendern mit 30–60 FPS; ein git-Prozess pro Frame würde die
// Eingabe ausbremsen. .git im Verzeichnisbaum zu suchen ist reines FS-Lesen
// und wird pro cwd gecacht.

const repoRootCache = new Map<string, string | null>();

function repoCacheKey(cwd: string): string {
  const resolved = resolve(cwd);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** Repo-Root ohne git-Spawn (Arbeitsbaum mit .git-Datei/-Ordner) – gecacht. */
export function repoRootFast(cwd = process.cwd()): string | null {
  const key = repoCacheKey(cwd);
  const cached = repoRootCache.get(key);
  if (cached !== undefined) return cached;
  let dir = resolve(cwd);
  let root: string | null = null;
  for (;;) {
    try {
      if (existsSync(join(dir, ".git"))) {
        root = dir;
        break;
      }
    } catch {
      // Unlesbares Verzeichnis – weiter nach oben.
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  repoRootCache.set(key, root);
  return root;
}

/** True, wenn cwd in einem Git-Arbeitsbaum liegt – ohne Prozess-Start. */
export function isInsideGitRepoFast(cwd = process.cwd()): boolean {
  return repoRootFast(cwd) !== null;
}

/** Nur für Tests: die gecachte Repo-Erkennung zurücksetzen. */
export function clearRepoRootCache(): void {
  repoRootCache.clear();
}

/**
 * Git-Sicht eines Tab-Ordners: Repo-Wurzel und Unterpfad. Ist der Tab-Ordner
 * nur ein Unterordner eines Eltern-Repos, ist prefix z. B. "optimized" – alle
 * Abfragen werden dann strikt darauf begrenzt.
 */
export function gitScope(cwd = process.cwd()): { topLevel: string | null; prefix: string } {
  const topLevel = repoRootFast(cwd);
  if (!topLevel) return { topLevel: null, prefix: "" };
  const prefix = relative(resolve(topLevel), resolve(cwd)).replace(/\\/g, "/").replace(/\/+$/, "");
  return { topLevel, prefix };
}

/**
 * Repo-relativen Git-Pfad auf den Tab-Ordner beziehen: null = liegt außerhalb
 * und wird komplett ausgeblendet, sonst der Pfad relativ zum Tab-Ordner.
 */
export function toTabPath(path: string, prefix: string): string | null {
  const normalized = path.replace(/\\/g, "/");
  if (!prefix) return normalized;
  const dir = `${prefix}/`;
  if (!normalized.startsWith(dir)) return null;
  return normalized.slice(dir.length);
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
  return cachedGit(`branch:${cwd}`, () => {
    try {
      const branch = git(["rev-parse", "--abbrev-ref", "HEAD"], cwd).trim();
      return branch && branch !== "HEAD" ? branch : null;
    } catch {
      return null;
    }
  });
}

export function gitStatusShort(): string {
  return cachedGit("status", () => {
    try {
      return git(["status", "--short"]).trim();
    } catch {
      return "";
    }
  });
}

/** Alle Dateien im Repo (getrackt + untracked, ohne ignorierte) - die automatische Dateifindung. */
export function listRepoFiles(cwd = process.cwd()): string[] {
  try {
    return git(["ls-files", "--cached", "--others", "--exclude-standard"], cwd)
      .split(/\r?\n/)
      .filter((line) => line.length > 0);
  } catch {
    return [];
  }
}

/** Wie listRepoFiles, aber non-blockend für die TUI (async Index-Refresh). */
export async function listRepoFilesAsync(cwd = process.cwd()): Promise<string[]> {
  try {
    const out = await gitAsync(["ls-files", "--cached", "--others", "--exclude-standard"], cwd);
    return out.split(/\r?\n/).filter((line) => line.length > 0);
  } catch {
    return [];
  }
}

export function commitWithMessage(message: string): void {
  execFileSync("git", ["commit", "-m", message], { stdio: "inherit", interactive: true });
  invalidateGitCache();
}

// ── Änderungen, Branches & Ship ───────────────────────────────────────

/** Eine Datei mit offenen Änderungen im Arbeitsbaum. */
export interface FileChange {
  path: string;
  /** Kurzer Status wie M, A, D, R oder "neu" für untracked. */
  status: string;
  added: number;
  removed: number;
}

function parseNumstat(output: string, prefix = ""): Map<string, { added: number; removed: number }> {
  const map = new Map<string, { added: number; removed: number }>();
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [addedRaw, removedRaw, ...pathParts] = line.split("\t");
    const path = pathParts.join("\t").trim();
    if (!path) continue;
    // Diff-Pfade sind repo-relativ – fremde Eltern-Dateien fallen hier raus.
    const tabPath = toTabPath(path, prefix);
    if (tabPath === null) continue;
    map.set(tabPath, {
      added: addedRaw === "-" ? 0 : Number(addedRaw) || 0,
      removed: removedRaw === "-" ? 0 : Number(removedRaw) || 0,
    });
  }
  return map;
}

/** Alle geänderten Dateien samt ±Zeilenzahl – Basis für Sidebar und /diff. */
export function changedFiles(cwd = process.cwd()): FileChange[] {
  const scope = gitScope(cwd);
  if (!scope.topLevel) return [];
  const limit = scope.prefix ? ["--", "."] : [];
  let statusOut: string;
  try {
    statusOut = git(["-c", "core.quotepath=false", "status", "--porcelain", ...limit], cwd);
  } catch {
    return [];
  }

  let unstaged = "";
  let staged = "";
  try {
    unstaged = git(["-c", "core.quotepath=false", "diff", "--numstat", ...limit], cwd);
  } catch {
    // Kein Diff – weiter ohne Zahlen.
  }
  try {
    staged = git(["-c", "core.quotepath=false", "diff", "--staged", "--numstat", ...limit], cwd);
  } catch {
    // Kein staged Diff – weiter ohne Zahlen.
  }
  return assembleChanges(statusOut, unstaged, staged, cwd);
}

/** Wie changedFiles, aber ohne den Event-Loop zu blockieren (TUI-Sidebar). */
export async function changedFilesAsync(cwd = process.cwd()): Promise<FileChange[]> {
  // Außerhalb eines Repos gibt es nichts abzufragen – kein git-Subprozess.
  const scope = gitScope(cwd);
  if (!scope.topLevel) return [];
  const limit = scope.prefix ? ["--", "."] : [];
  // 10 s gecacht: die Sidebar pollt, aber git läuft nicht im Dauerfeuer.
  return cachedGitAsync(`changes:${cwd}`, async () => {
    let statusOut: string;
    try {
      statusOut = await gitAsync(["-c", "core.quotepath=false", "status", "--porcelain", ...limit], cwd);
    } catch {
      return [];
    }
    const [unstaged, staged] = await Promise.all([
      gitAsync(["-c", "core.quotepath=false", "diff", "--numstat", ...limit], cwd).catch(() => ""),
      gitAsync(["-c", "core.quotepath=false", "diff", "--staged", "--numstat", ...limit], cwd).catch(() => ""),
    ]);
    return assembleChanges(statusOut, unstaged, staged, cwd);
  });
}

function assembleChanges(statusOut: string, unstagedOut: string, stagedOut: string, cwd: string): FileChange[] {
  const { prefix } = gitScope(cwd);
  const entries = new Map<string, { path: string; status: string; untracked: boolean }>();
  for (const raw of statusOut.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const code = raw.slice(0, 2);
    let path = raw.slice(3).trim();
    if (path.includes(" -> ")) path = path.split(" -> ").pop()!.trim();
    if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1);
    // Nur Dateien dieses Tab-Ordners – nie die des Eltern-Repos.
    const tabPath = toTabPath(path, prefix);
    if (tabPath === null) continue;
    entries.set(tabPath, {
      path: tabPath,
      status: code === "??" ? "neu" : code.trim() || "M",
      untracked: code === "??",
    });
  }

  const unstaged = parseNumstat(unstagedOut, prefix);
  const staged = parseNumstat(stagedOut, prefix);

  const changes: FileChange[] = [];
  for (const entry of entries.values()) {
    const counts = unstaged.get(entry.path) ?? staged.get(entry.path);
    if (counts) {
      changes.push({ path: entry.path, status: entry.status, ...counts });
      continue;
    }
    if (entry.untracked) {
      let added = 0;
      try {
        const abs = resolve(cwd, entry.path);
        if (statSync(abs).isFile() && statSync(abs).size <= MAX_DIFF_FILE_BYTES) {
          const content = readFileSync(abs, "utf8");
          added = content ? content.replace(/\r?\n$/, "").split(/\r?\n/).length : 0;
        }
      } catch {
        // Nicht lesbar – 0 Zeilen anzeigen.
      }
      changes.push({ path: entry.path, status: entry.status, added, removed: 0 });
      continue;
    }
    changes.push({ path: entry.path, status: entry.status, added: 0, removed: 0 });
  }
  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

/** Untracked Dateien als echten Unified-Diff – für /diff und @diff. */
function untrackedDiff(cwd: string): string {
  let files: string[] = [];
  try {
    files = git(["ls-files", "--others", "--exclude-standard"], cwd)
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(0, 24);
  } catch {
    return "";
  }
  const blocks: string[] = [];
  for (const file of files) {
    try {
      const abs = resolve(cwd, file);
      const stat = statSync(abs);
      if (!stat.isFile() || stat.size > MAX_DIFF_FILE_BYTES) continue;
      const content = readFileSync(abs, "utf8");
      if (content.slice(0, 4096).includes("\0")) continue;
      const lines = content.split(/\r?\n/);
      if (lines.at(-1) === "") lines.pop();
      blocks.push(
        `diff --git a/${file} b/${file}\nnew file mode 100644\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n${lines
          .map((line) => `+${line}`)
          .join("\n")}`,
      );
    } catch {
      // Datei zwischen Scan und Lesen verschwunden – überspringen.
    }
  }
  return blocks.join("\n");
}

/** Kompletter Arbeitsstand-Diff (unstaged + staged + untracked), gekappt. */
export function workingDiff(cwd = process.cwd(), maxChars = 120_000): string {
  return cachedGit(`diff:${cwd}:${maxChars}`, () => {
    // Im Unterordner strikt auf den Tab-Ordner begrenzen – kein Eltern-Repo.
    const limit = gitScope(cwd).prefix ? ["--", "."] : [];
    const parts: string[] = [];
    try {
      parts.push(git(["-c", "core.quotepath=false", "diff", ...limit], cwd));
    } catch {
      // Kein Diff – weiter.
    }
    try {
      parts.push(git(["-c", "core.quotepath=false", "diff", "--staged", ...limit], cwd));
    } catch {
      // Kein staged Diff – weiter.
    }
    parts.push(untrackedDiff(cwd));
    const joined = parts.filter((part) => part.trim()).join("\n");
    return joined.length > maxChars ? `${joined.slice(0, maxChars)}\n… (Diff gekürzt)` : joined;
  });
}

/** Die letzten Commits kompakt: Hash, Datum, Betreff. */
export function recentCommits(cwd = process.cwd(), count = 10): string {
  try {
    return git(["log", `-n`, String(count), "--pretty=format:%h %ad %s", "--date=short"], cwd).trim();
  } catch {
    return "";
  }
}

/** Projektstruktur als Baum aus den Repo-Dateien (gekappt). */
export function projectTree(cwd = process.cwd(), maxEntries = 250): string {
  const files = listRepoFiles(cwd);
  if (files.length === 0) return "";
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const file of [...files].sort()) {
    const parts = file.replace(/\\/g, "/").split("/");
    for (let depth = 0; depth < parts.length; depth++) {
      const key = parts.slice(0, depth + 1).join("/");
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(`${"  ".repeat(depth)}${parts[depth]}${depth < parts.length - 1 ? "/" : ""}`);
      if (lines.length >= maxEntries) return `${lines.join("\n")}\n… (gekürzt)`;
    }
  }
  return lines.join("\n");
}

/** Der Standard-Branch des Repos (origin/HEAD, sonst main/master). */
export function defaultBranch(cwd = process.cwd()): string | null {
  try {
    const ref = git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], cwd).trim();
    const name = ref.split("/").pop();
    if (name) return name;
  } catch {
    // Kein origin/HEAD – lokal weiterschauen.
  }
  for (const candidate of ["main", "master"]) {
    try {
      git(["rev-parse", "--verify", "--quiet", candidate], cwd);
      return candidate;
    } catch {
      // Branch existiert nicht – nächster Kandidat.
    }
  }
  return null;
}

/** Wie defaultBranch, aber non-blockend für die TUI. */
export async function defaultBranchAsync(cwd = process.cwd()): Promise<string | null> {
  try {
    const ref = (await gitAsync(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], cwd)).trim();
    const name = ref.split("/").pop();
    if (name) return name;
  } catch {
    // Kein origin/HEAD – lokal weiterschauen.
  }
  for (const candidate of ["main", "master"]) {
    try {
      await gitAsync(["rev-parse", "--verify", "--quiet", candidate], cwd);
      return candidate;
    } catch {
      // Branch existiert nicht – nächster Kandidat.
    }
  }
  return null;
}

/** Legt einen Branch an oder wechselt auf ihn (Thread-Branches pro Tab). */
export function createOrSwitchBranch(name: string, cwd = process.cwd()): { ok: boolean; message: string } {
  const clean = name.trim().replace(/^refs\/heads\//, "");
  if (!clean) return { ok: false, message: "Branch-Name fehlt." };
  if (!isInsideGitRepo(cwd)) return { ok: false, message: "Kein Git-Repo in diesem Ordner." };
  try {
    const exists = git(["branch", "--list", clean], cwd).trim().length > 0;
    if (exists) {
      git(["checkout", clean], cwd);
      invalidateGitCache();
      return { ok: true, message: `Gewechselt zu ${clean}.` };
    }
    git(["checkout", "-b", clean], cwd);
    invalidateGitCache();
    return { ok: true, message: `Branch ${clean} angelegt & ausgecheckt.` };
  } catch (error) {
    const text = error instanceof Error ? error.message.split("\n")[0] : String(error);
    return { ok: false, message: `Branch-Wechsel fehlgeschlagen: ${text}` };
  }
}

/** Ergebnis eines externen Kommandos – Fehlertexte inklusive stderr. */
export interface CommandOutcome {
  ok: boolean;
  output: string;
}

function outcomeFromError(error: unknown): CommandOutcome {
  if (error && typeof error === "object") {
    const withStreams = error as { stderr?: Buffer | string; stdout?: Buffer | string; message?: string };
    const stderr = withStreams.stderr ? String(withStreams.stderr).trim() : "";
    const stdout = withStreams.stdout ? String(withStreams.stdout).trim() : "";
    return { ok: false, output: stderr || stdout || withStreams.message || "Kommando fehlgeschlagen" };
  }
  return { ok: false, output: String(error) };
}

/** Führt ein schreibendes Git-Kommando aus und fängt Fehler ein. */
export function runGit(args: string[], cwd = process.cwd()): CommandOutcome {
  try {
    const output = git(args, cwd).trim();
    // Nach jedem Git-Kommando kann sich Status/Branch geändert haben.
    invalidateGitCache();
    return { ok: true, output: output || args.join(" ") };
  } catch (error) {
    return outcomeFromError(error);
  }
}

/** Ist die GitHub-CLI installiert? */
export function ghAvailable(): boolean {
  try {
    execFileSync("gh", ["--version"], { stdio: "ignore", windowsHide: true, timeout: 4000 });
    return true;
  } catch {
    return false;
  }
}

/** Führt ein gh-Kommando aus (z. B. gh pr create) und fängt Fehler ein. */
export function runGh(args: string[], cwd = process.cwd()): CommandOutcome {
  try {
    const output = (execFileSync("gh", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 16 * 1024 * 1024,
    }) as string).trim();
    return { ok: true, output: output || args.join(" ") };
  } catch (error) {
    return outcomeFromError(error);
  }
}


/** Staged/Unstaged-Flags pro Datei (für den Diff-Viewer). */

/** Staged/Unstaged-Flags pro Datei (für den Diff-Viewer). */
export interface FileStageStatus {
  path: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  status: string;
}

export function fileStageStatuses(cwd = process.cwd()): FileStageStatus[] {
  const { prefix } = gitScope(cwd);
  const limit = prefix ? ["--", "."] : [];
  let out = "";
  try {
    out = git(["-c", "core.quotepath=false", "status", "--porcelain", ...limit], cwd);
  } catch {
    return [];
  }
  const entries: FileStageStatus[] = [];
  for (const raw of out.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const x = raw[0] ?? " ";
    const y = raw[1] ?? " ";
    let path = raw.slice(3).trim();
    if (path.includes(" -> ")) path = path.split(" -> ").pop()!.trim();
    if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1);
    // Fremde Dateien aus dem Eltern-Repo komplett ausblenden.
    const tabPath = toTabPath(path, prefix);
    if (tabPath === null) continue;
    const untracked = x === "?" && y === "?";
    entries.push({
      path: tabPath,
      staged: !untracked && x !== " ",
      unstaged: y !== " " || untracked,
      untracked,
      status: untracked ? "?" : (x !== " " ? x : y).trim() || "M",
    });
  }
  return entries.sort((a, b) => a.path.localeCompare(b.path));
}

export function diffForFile(path: string, cwd = process.cwd(), staged = false): string {
  const args = ["-c", "core.quotepath=false", "diff", ...(staged ? ["--staged"] : []), "--", path];
  try {
    const diff = git(args, cwd);
    if (diff.trim()) return diff;
  } catch {
    // unten Fallback
  }
  // Untracked Datei als New-File-Diff anzeigen.
  try {
    const abs = resolve(cwd, path);
    const st = statSync(abs);
    if (!st.isFile() || st.size > MAX_DIFF_FILE_BYTES) return "";
    const content = readFileSync(abs, "utf8");
    if (content.slice(0, 4096).includes("\0")) return "(Binärdatei)";
    const lines = content.split(/\r?\n/);
    if (lines.at(-1) === "") lines.pop();
    const header = "diff --git a/" + path + " b/" + path + "\nnew file mode 100644\n--- /dev/null\n+++ b/" + path + "\n@@ -0,0 +1," + lines.length + " @@";
    return header + "\n" + lines.map((line) => "+" + line).join("\n");
  } catch {
    return "";
  }
}

export function stageFile(path: string, cwd = process.cwd()): CommandOutcome {
  return runGit(["add", "--", path], cwd);
}

export function unstageFile(path: string, cwd = process.cwd()): CommandOutcome {
  // Bei frischen Dateien ohne HEAD funktioniert reset nicht; dann aus dem Index entfernen.
  const res = runGit(["restore", "--staged", "--", path], cwd);
  if (res.ok) return res;
  return runGit(["reset", "-q", "--", path], cwd);
}

export function discardFile(path: string, cwd = process.cwd(), untracked = false): CommandOutcome {
  if (untracked) {
    try {
      unlinkSync(resolve(cwd, path));
      return { ok: true, output: "Gelöscht: " + path };
    } catch (error) {
      return outcomeFromError(error);
    }
  }
  return runGit(["restore", "--worktree", "--", path], cwd);
}

export function pushCurrentBranch(cwd = process.cwd()): CommandOutcome {
  const branch = currentBranch(cwd);
  if (!branch) return { ok: false, output: "Kein Branch aktiv (detached HEAD)." };
  const up = runGit(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], cwd);
  if (up.ok) return runGit(["push"], cwd);
  return runGit(["push", "-u", "origin", branch], cwd);
}
