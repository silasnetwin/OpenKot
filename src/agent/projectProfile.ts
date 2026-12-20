import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Erkennt Sprache, Framework und die wichtigsten Befehle eines Projekts und
 * schreibt daraus eine maßgeschneiderte OK.md (Projektregeln für openKot).
 */

export interface ProjectProfile {
  name: string;
  language: string;
  framework: string | null;
  build: string | null;
  test: string | null;
  dev: string | null;
  /** Erkannte Schlüsseldateien (für die OK.md). */
  markers: string[];
}

function readJson(path: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Sprache, Framework und Befehle aus den Projektdateien erkennen. */
export function detectProjectProfile(cwd: string): ProjectProfile {
  const markers: string[] = [];
  const has = (name: string): boolean => {
    const found = existsSync(join(cwd, name));
    if (found) markers.push(name);
    return found;
  };

  if (has("package.json")) {
    const pkg = readJson(join(cwd, "package.json")) ?? {};
    const scripts = (pkg.scripts ?? {}) as Record<string, string>;
    const deps = {
      ...((pkg.dependencies ?? {}) as Record<string, string>),
      ...((pkg.devDependencies ?? {}) as Record<string, string>),
    };
    const framework = deps.next
      ? "Next.js"
      : deps.react
        ? "React"
        : deps.vue
          ? "Vue"
          : deps["@angular/core"]
            ? "Angular"
            : deps.svelte
              ? "Svelte"
              : deps.express
                ? "Express"
                : null;
    const typescript = has("tsconfig.json") || Boolean(deps.typescript);
    return {
      name: typeof pkg.name === "string" ? pkg.name : "Projekt",
      language: typescript ? "TypeScript" : "JavaScript",
      framework,
      markers,
      build: scripts.build ? "npm run build" : null,
      test: scripts.test ? "npm test" : null,
      dev: scripts.dev ? "npm run dev" : null,
    };
  }
  if (has("pyproject.toml") || has("requirements.txt") || has("setup.py")) {
    return { name: "Projekt", language: "Python", framework: "Python-Projekt", build: null, test: "pytest", dev: null, markers };
  }
  if (has("Cargo.toml")) {
    return { name: "Projekt", language: "Rust", framework: "Cargo", build: "cargo build", test: "cargo test", dev: "cargo run", markers };
  }
  if (has("go.mod")) {
    return { name: "Projekt", language: "Go", framework: "Go Modules", build: "go build ./...", test: "go test ./...", dev: "go run .", markers };
  }
  let csproj: string | undefined;
  try {
    csproj = readdirSync(cwd).find((entry) => entry.endsWith(".csproj"));
  } catch {
    csproj = undefined;
  }
  if (csproj) {
    markers.push(csproj);
    return {
      name: csproj.replace(/\.csproj$/, ""),
      language: "C#",
      framework: ".NET",
      build: "dotnet build",
      test: "dotnet test",
      dev: "dotnet run",
      markers,
    };
  }
  return { name: "Projekt", language: "unbekannt", framework: null, build: null, test: null, dev: null, markers };
}

/** OK.md-Inhalt aus dem erkannten Profil rendern. */
export function renderOkFile(profile: ProjectProfile): string {
  const lines = [
    "# OK.md – Projektregeln für openKot",
    "",
    "## Projekt",
    `- Name: ${profile.name}`,
    `- Sprache: ${profile.language}`,
    ...(profile.framework ? [`- Framework: ${profile.framework}`] : []),
    ...(profile.markers.length > 0 ? [`- Schlüsseldateien: ${profile.markers.join(", ")}`] : []),
    "",
    "## Befehle",
    ...(profile.build ? [`- Build: \`${profile.build}\``] : []),
    ...(profile.test ? [`- Test: \`${profile.test}\``] : []),
    ...(profile.dev ? [`- Starten: \`${profile.dev}\``] : []),
    ...(!profile.build && !profile.test && !profile.dev
      ? ["- (noch keine Befehle erkannt – hier ergänzen)"]
      : []),
    "",
    "## Regeln",
    "- Antworte auf Deutsch, per Du.",
    "- Vor Änderungen lesen, nach Änderungen Build/Tests ausführen.",
    "- Keine destruktiven Befehle ohne ausdrückliche Bitte.",
    "",
  ];
  return lines.join("\n");
}

/** Legt OK.md an – eine bestehende Datei wird nie überschrieben. */
export function createProjectOkFile(cwd: string): { ok: boolean; created: boolean; path: string } {
  const path = join(cwd, "OK.md");
  if (existsSync(path)) return { ok: true, created: false, path };
  try {
    writeFileSync(path, renderOkFile(detectProjectProfile(cwd)), "utf8");
    return { ok: true, created: true, path };
  } catch {
    return { ok: false, created: false, path };
  }
}
