import { generateText, type LanguageModel } from "ai";
import { parseLooseJson } from "../agent/toolRepair.js";
import { copyToClipboard } from "../lib/clipboard.js";
import {
  changedFiles,
  currentBranch,
  ghAvailable,
  runGh,
  runGit,
  workingDiff,
  type CommandOutcome,
} from "../lib/git.js";

/**
 * 1-Klick Commit, Push & GitHub-PR: das Modell analysiert Thread-Verlauf und
 * Git-Diff, erzeugt Commit-Message, PR-Titel und strukturierte Beschreibung.
 * Nach Bestätigung laufen git add/commit/push und gh pr create – ohne gh wird
 * der fertige PR-Text in die Zwischenablage gelegt.
 */

export interface ShipPlan {
  commit: string;
  title: string;
  body: string;
}

export interface ShipStep {
  label: string;
  ok: boolean;
  output: string;
}

export interface ShipResult {
  steps: ShipStep[];
  prText: string;
  prUrl?: string;
  copied: boolean;
  branch: string | null;
}

const MAX_DIFF_CHARS = 24_000;
const MAX_THREAD_CHARS = 8_000;

/** Liest den Plan aus Modell-Antworten: striktes JSON, sonst grob repariert. */
export function parseShipPlan(raw: string): ShipPlan | null {
  const cleaned = raw
    .replace(/\r/g, "")
    .replace(/```[a-z]*\n?/gi, "")
    .trim();
  const parsed = parseLooseJson(cleaned) as Partial<ShipPlan> | null;
  if (!parsed || typeof parsed !== "object") return null;
  const commit = typeof parsed.commit === "string" ? parsed.commit.trim() : "";
  const title = typeof parsed.title === "string" ? parsed.title.trim() : "";
  if (!commit || !title) return null;
  const body = typeof parsed.body === "string" ? parsed.body.trim() : "";
  return { commit, title, body };
}

/** Der Prompt für die Plan-Erzeugung – Diff, Statistik, Branch und Thread. */
export function buildShipPrompt(options: {
  diff: string;
  stat: string;
  thread: string;
  branch: string | null;
}): string {
  return `Erzeuge aus Thread-Verlauf und Git-Diff einen sauberen Release-Plan.

Branch: ${options.branch ?? "(unbekannt)"}

Geänderte Dateien (+/− Zeilen):
${options.stat || "(keine Statistik)"}

Diff (gekürzt):
${options.diff || "(kein Diff)"}

Thread-Verlauf (letzte Nachrichten):
${options.thread || "(kein Verlauf)"}

Antworte AUSSCHLIESSLICH mit JSON in genau diesem Format:
{"commit": "feat: kurze imperative Commit-Message", "title": "PR-Titel", "body": "## Was\\n...\\n\\n## Changelog\\n- ...\\n\\n## Tests\\n- ..."}

Regeln:
- commit: Conventional Commits (feat:, fix:, refactor:, docs:, chore:, test: …), eine Zeile, kein Punkt am Ende, keine Backticks.
- title: prägnant, auf Deutsch, ohne Emoji.
- body: strukturierte Markdown-Beschreibung mit Changelog (aus dem Thread: was wurde gebaut/gefixt) und Test-Hinweisen. Keine erfundenen Tests.`;
}

/** Fragt das Modell nach dem Ship-Plan. null = unbrauchbare Antwort. */
export async function generateShipPlan(options: {
  model: LanguageModel;
  cwd?: string;
  thread: string;
  signal?: AbortSignal;
}): Promise<ShipPlan | null> {
  const cwd = options.cwd ?? process.cwd();
  const diff = workingDiff(cwd, MAX_DIFF_CHARS);
  const stat = changedFiles(cwd)
    .map((change) => `${change.status} ${change.path} +${change.added} −${change.removed}`)
    .join("\n");
  const thread = options.thread.slice(0, MAX_THREAD_CHARS);
  const { text } = await generateText({
    model: options.model,
    system:
      "Du bist ein präziser Release-Bot für ein Git-Repository. Du antwortest ausschließlich mit gültigem JSON – ohne Erklärung, ohne Codefence.",
    prompt: buildShipPrompt({ diff, stat, thread, branch: currentBranch(cwd) }),
    maxOutputTokens: 1400,
    abortSignal: options.signal,
  });
  return parseShipPlan(text);
}

export interface ExecuteShipOptions {
  cwd?: string;
  push?: boolean;
  /** gh-Erkennung überschreiben (Tests). */
  gh?: boolean;
  /** Zwischenablage überschreiben (Tests). */
  copy?: (text: string) => boolean;
}

function step(label: string, outcome: CommandOutcome): ShipStep {
  return { label, ok: outcome.ok, output: outcome.output };
}

/** Führt den bestätigten Plan aus: add → commit → push → gh pr create / Clipboard. */
export function executeShip(plan: ShipPlan, options: ExecuteShipOptions = {}): ShipResult {
  const cwd = options.cwd ?? process.cwd();
  const push = options.push ?? true;
  const hasGh = options.gh ?? ghAvailable();
  const copy = options.copy ?? copyToClipboard;
  const prText = `# ${plan.title}\n\n${plan.body}`;
  const steps: ShipStep[] = [];

  const add = runGit(["add", "-A"], cwd);
  steps.push(step("git add -A", add));
  if (!add.ok) return { steps, prText, copied: false, branch: currentBranch(cwd) };

  const commit = runGit(["commit", "-m", plan.commit], cwd);
  steps.push(step(`git commit – ${plan.commit}`, commit));

  const branch = currentBranch(cwd);
  let pushed = false;
  if (commit.ok && push) {
    const remotes = runGit(["remote"], cwd);
    if (remotes.ok && remotes.output.trim()) {
      const pushResult = runGit(["push", "-u", "origin", branch ?? "HEAD"], cwd);
      steps.push(step("git push", pushResult));
      pushed = pushResult.ok;
    } else {
      steps.push({ label: "git push", ok: false, output: "kein Remote konfiguriert" });
    }
  }

  let prUrl: string | undefined;
  let copied = false;
  if (hasGh && pushed) {
    const pr = runGh(["pr", "create", "--title", plan.title, "--body", plan.body], cwd);
    steps.push(step("gh pr create", pr));
    prUrl = /https:\/\/\S+/.exec(pr.output)?.[0];
  } else if (!hasGh) {
    copied = copy(prText);
    steps.push({
      label: "PR-Text kopieren",
      ok: copied,
      output: copied
        ? "gh ist nicht installiert – Titel und Beschreibung liegen in der Zwischenablage."
        : "gh ist nicht installiert und die Zwischenablage ist nicht erreichbar.",
    });
  }

  return { steps, prText, prUrl, copied, branch };
}
