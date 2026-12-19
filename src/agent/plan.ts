/**
 * Mehrstufige Task-Listen: entweder strukturiert über das updatePlan-Tool
 * oder automatisch aus nummerierten Schritten / Checkboxen im Stream erkannt.
 * Die Sidebar zeigt daraus den TASKS-Block mit Fortschrittsbalken.
 */

export type PlanTaskStatus = "open" | "active" | "done";

export interface PlanTask {
  title: string;
  status: PlanTaskStatus;
}

export interface PlanState {
  tasks: PlanTask[];
  source: "tool" | "stream";
  updatedAt: number;
  /** Zeitpunkt, an dem alle Tasks erledigt wurden (kurz nachleuchten, dann ausblenden). */
  finishedAt: number | null;
}

export interface PlanProgress {
  done: number;
  total: number;
  percent: number;
  activeIndex: number;
}

/** Normalisiert eine Liste von Titeln/Status zu einem Plan (erster offener Task wird aktiv). */
export function createPlan(
  tasks: Array<{ title: string; status?: PlanTaskStatus }>,
  source: PlanState["source"] = "stream",
  now = Date.now(),
): PlanState {
  const cleaned = tasks
    .map((task) => ({ title: task.title.trim(), status: task.status }))
    .filter((task) => task.title.length > 0)
    .map((task) => ({ title: task.title, status: task.status ?? "open" }) as PlanTask);
  if (!cleaned.some((task) => task.status === "active")) {
    const firstOpen = cleaned.findIndex((task) => task.status === "open");
    if (firstOpen >= 0) cleaned[firstOpen].status = "active";
  }
  const done = cleaned.length > 0 && cleaned.every((task) => task.status === "done");
  return { tasks: cleaned, source, updatedAt: now, finishedAt: done ? now : null };
}

/** Plan aus dem updatePlan-Tool (strukturiert, hat Vorrang vor Stream-Erkennung). */
export function planFromTool(
  tasks: Array<{ title: string; status?: PlanTaskStatus }>,
  now = Date.now(),
): PlanState {
  return createPlan(tasks, "tool", now);
}

export function planProgress(plan: PlanState): PlanProgress {
  const total = plan.tasks.length;
  const done = plan.tasks.filter((task) => task.status === "done").length;
  const activeIndex = plan.tasks.findIndex((task) => task.status === "active");
  return { done, total, percent: total > 0 ? Math.round((done / total) * 100) : 0, activeIndex };
}

interface DetectedTask {
  title: string;
  done: boolean;
}

/**
 * Findet den letzten zusammenhängenden Block aus nummerierten Schritten
 * (1. … 2. …) oder Checkboxen (- [ ] / - [x]) mit mindestens zwei Einträgen.
 * Rückfrage-Listen (Frage mit Bullet-Optionen) zählen nicht als Tasks.
 */
export function detectPlanInText(text: string): DetectedTask[] | null {
  const lines = text.split(/\r?\n/);
  const isBullet = (line: string): boolean => /^\s*[*\-•+]\s+\S/.test(line);
  /** Nummerierte Zeile, auf die direkt Optionen folgen, ist eine Rückfrage. */
  const looksLikeQuestion = (index: number, title: string): boolean => {
    if (/\?\s*$/.test(title)) return true;
    let cursor = index + 1;
    while (cursor < lines.length && (lines[cursor].trim() === "" || /^\s*optionen\s*:?\s*$/i.test(lines[cursor]))) {
      cursor++;
    }
    let bullets = 0;
    while (cursor < lines.length && isBullet(lines[cursor])) {
      bullets++;
      cursor++;
    }
    return bullets >= 2;
  };
  let lastBlock: DetectedTask[] | null = null;
  let block: DetectedTask[] = [];
  const flush = (): void => {
    if (block.length >= 2) lastBlock = block;
    block = [];
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const numbered = /^\s*(\d+)[.)]\s+(.+)$/.exec(line);
    const checkbox = /^\s*[-*]\s+\[( |x|X)\]\s+(.+)$/.exec(line);
    if (numbered) {
      const title = numbered[2].trim();
      if (looksLikeQuestion(index, title)) {
        flush();
        continue;
      }
      block.push({ title, done: /^(✓|\[x\]|done\b|erledigt\b)/i.test(title) });
    } else if (checkbox) {
      block.push({ title: checkbox[2].trim(), done: checkbox[1].toLowerCase() === "x" });
    } else if (line.trim() === "" || /^\s{2,}[-*]\s+/.test(line)) {
      // Leerzeile oder Unterpunkt: Block läuft weiter.
      continue;
    } else {
      flush();
    }
  }
  flush();
  return lastBlock;
}

/**
 * Merged eine im Stream erkannte Liste in den bestehenden Plan: gleiche Titel
 * aktualisieren ihren Status, eine andere Liste ersetzt den Plan. Pläne aus
 * dem updatePlan-Tool bleiben unangetastet.
 */
export function mergeDetectedPlan(plan: PlanState | null, text: string, now = Date.now()): PlanState | null {
  if (plan?.source === "tool" && !plan.finishedAt) return plan;
  const detected = detectPlanInText(text);
  if (!detected || detected.length < 2) return plan;

  const titles = detected.map((task) => task.title);
  const samePlan =
    plan !== null &&
    plan.tasks.length === detected.length &&
    plan.tasks.every((task, index) => task.title === titles[index]);
  if (samePlan && plan) {
    // Nur Status übernehmen – Checkboxen gewinnen, sonst bleibt der aktive Task.
    const tasks = plan.tasks.map((task, index) => ({
      ...task,
      status: detected[index].done ? ("done" as const) : task.status === "done" ? ("active" as const) : task.status,
    }));
    return createPlan(tasks, "stream", now);
  }
  return createPlan(detected.map((task) => ({ title: task.title, status: task.done ? "done" : undefined })), "stream", now);
}

/** Dateiendungen, die in Task-Titeln als Zieldatei gelten. */
const FILE_PATTERN =
  /(?:[\w@~.-]+[\\/])*[\w@.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|css|scss|html|py|cs|java|go|rs|rb|php|sh|ps1|yml|yaml|toml|xml|sql|vue|svelte)\b/gi;

function normalizePath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}

/** Zieldateien aus einem Task-Titel, z. B. "Baue src/agent/plan.ts um" -> ["src/agent/plan.ts"]. */
export function taskFiles(title: string): string[] {
  const matches = title.match(FILE_PATTERN) ?? [];
  return [...new Set(matches.map(normalizePath))];
}

/** Pfade passen, wenn sie identisch sind oder einer auf den anderen endet. */
function pathMatches(changed: string, target: string): boolean {
  return changed === target || changed.endsWith(`/${target}`) || target.endsWith(`/${changed}`);
}

/**
 * Erledigt Tasks, deren genannte Zieldateien gerade erstellt oder bearbeitet
 * wurden – so verschwinden hängengebliebene offene Schritte schon während
 * des Runs, ohne auf einen finalen updatePlan-Call des Modells zu warten.
 */
export function completeTasksForFiles(plan: PlanState, files: readonly string[], now = Date.now()): PlanState {
  if (plan.tasks.length === 0 || files.length === 0) return plan;
  const changed = files.map(normalizePath);
  let matched = false;
  const tasks = plan.tasks.map((task) => {
    if (task.status === "done") return task;
    const targets = taskFiles(task.title);
    if (targets.length === 0) return task;
    if (!targets.some((target) => changed.some((file) => pathMatches(file, target)))) return task;
    matched = true;
    return { ...task, status: "done" as const };
  });
  return matched ? createPlan(tasks, plan.source, now) : plan;
}

/**
 * Abschluss eines erfolgreichen Runs (letzte Antwort ohne offene Tool-Calls):
 * alle noch offenen Tasks gelten als erledigt – 100 % statt hängender Reste.
 */
export function finishPlan(plan: PlanState, now = Date.now()): PlanState {
  if (plan.tasks.length === 0 || plan.tasks.every((task) => task.status === "done")) return plan;
  return createPlan(
    plan.tasks.map((task) => ({ ...task, status: "done" as const })),
    plan.source,
    now,
  );
}

/** Einen Schritt weiter: aktiven Task abschließen, nächsten aktivieren. */
export function advancePlan(plan: PlanState, now = Date.now()): PlanState {
  const tasks = plan.tasks.map((task) => ({ ...task }));
  const active = tasks.findIndex((task) => task.status === "active");
  const target = active >= 0 ? active : tasks.findIndex((task) => task.status === "open");
  if (target < 0) return plan;
  tasks[target].status = "done";
  const next = tasks.findIndex((task) => task.status === "open");
  if (next >= 0) tasks[next].status = "active";
  return createPlan(tasks, plan.source, now);
}
