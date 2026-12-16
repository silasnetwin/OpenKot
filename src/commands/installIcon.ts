import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { confirm, isCancel, log, note, select } from "@clack/prompts";
import type { Command } from "commander";
import { configDir } from "../agent/config.js";
import { accent, bold, hint, kumpel } from "../lib/ui.js";

const ASSET_DIR = fileURLToPath(new URL("../../assets/", import.meta.url));

interface WtProfile {
  guid?: string;
  name?: string;
  icon?: string;
  [key: string]: unknown;
}

function findWindowsTerminalSettings(): string | null {
  const local = process.env.LOCALAPPDATA;
  if (!local) return null;
  const candidates = [
    join(local, "Packages", "Microsoft.WindowsTerminal_8wekyb3d8bbwe", "LocalState", "settings.json"),
    join(local, "Packages", "Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe", "LocalState", "settings.json"),
    join(local, "Microsoft", "Windows Terminal", "settings.json"),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

/** Windows Terminal erlaubt JSONC (Kommentare + trailing commas). */
function parseJsonc(input: string): unknown {
  let out = "";
  let inString = false;
  let inLine = false;
  let inBlock = false;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const next = input[i + 1];

    if (inLine) {
      if (ch === "\n") {
        inLine = false;
        out += ch;
      }
      continue;
    }
    if (inBlock) {
      if (ch === "*" && next === "/") {
        inBlock = false;
        i++;
      }
      continue;
    }
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      inLine = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlock = true;
      i++;
      continue;
    }
    out += ch;
  }

  // Trailing commas entfernen (nur außerhalb von Strings).
  let cleaned = "";
  inString = false;
  escaped = false;
  for (let i = 0; i < out.length; i++) {
    const ch = out[i];
    if (inString) {
      cleaned += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] === "}" || out[j] === "]") continue;
    }
    cleaned += ch;
  }

  return JSON.parse(cleaned);
}

function getProfiles(settings: Record<string, unknown>): WtProfile[] {
  const profiles = settings.profiles;
  if (Array.isArray(profiles)) return profiles as WtProfile[];
  const list = (profiles as { list?: unknown } | undefined)?.list;
  return Array.isArray(list) ? (list as WtProfile[]) : [];
}

function iconPath(icon: string): string {
  return icon.replace(/\\/g, "/");
}

async function linkWindowsTerminal(iconFile: string, yes: boolean): Promise<void> {
  const settingsPath = findWindowsTerminalSettings();
  if (!settingsPath) {
    note(
      [
        `Windows Terminal wurde nicht gefunden (oder läuft nicht auf Windows).`,
        `Du kannst das Icon manuell eintragen:`,
        ``,
        `"icon": "${iconPath(iconFile)}"`,
        ``,
        `in deinem Profil in settings.json.`,
      ].join("\n"),
      "Windows Terminal",
    );
    return;
  }

  log.info(`Windows-Terminal-Settings: ${hint(settingsPath)}`);

  if (!yes && !process.stdin.isTTY) {
    note(`Ohne TTY nur der Hinweis – manuell eintragen: "icon": "${iconPath(iconFile)}"`, "Windows Terminal");
    return;
  }

  if (!yes) {
    const wants = await confirm({
      message: "Icon direkt in dein Windows-Terminal-Profil eintragen? (Backup wird angelegt)",
      initialValue: true,
    });
    if (isCancel(wants) || !wants) {
      note(`Manuell eintragen: "icon": "${iconPath(iconFile)}"`, "Windows Terminal");
      return;
    }
  }

  let settings: Record<string, unknown>;
  try {
    settings = parseJsonc(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
  } catch (error) {
    log.error(`Konnte settings.json nicht parsen: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }

  const profiles = getProfiles(settings);
  if (profiles.length === 0) {
    log.warn("Keine Profile in settings.json gefunden – trage das Icon bitte manuell ein.");
    return;
  }

  let index = 0;
  if (!yes) {
    const picked = await select({
      message: "Welches Profil bekommt das ck-Icon?",
      options: profiles.map((profile, i) => ({
        value: String(i),
        label: profile.name ?? profile.guid ?? `Profil ${i + 1}`,
      })),
    });
    if (isCancel(picked)) return;
    index = Number(picked);
  }

  const profile = profiles[index];
  profile.icon = iconPath(iconFile);

  const backupPath = `${settingsPath}.ck-backup-${Date.now()}`;
  copyFileSync(settingsPath, backupPath);
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 4)}\n`, "utf8");

  log.success(`Icon für "${profile.name ?? profile.guid ?? index}" gesetzt.`);
  log.info(`Backup: ${hint(backupPath)}`);
  log.info(hint("Hinweis: settings.json wird neu formatiert – Kommentare stehen nur noch im Backup."));
  log.info(hint("Windows Terminal einmal neu öffnen, damit das Icon erscheint."));
}

export async function runInstallIcon(options: { yes?: boolean } = {}): Promise<number> {
  const targetDir = configDir();
  mkdirSync(targetDir, { recursive: true });

  const copied: string[] = [];
  for (const file of ["icon.png", "icon.ico"]) {
    const source = join(ASSET_DIR, file);
    if (!existsSync(source)) {
      log.warn(`Asset fehlt: ${source}`);
      continue;
    }
    copyFileSync(source, join(targetDir, file));
    copied.push(join(targetDir, file));
  }

  if (copied.length === 0) {
    log.error("Keine Icon-Dateien gefunden – ist das Paket vollständig installiert?");
    return 1;
  }

  console.log(kumpel("Icon installiert:"));
  for (const file of copied) console.log(`  ${accent("✓")} ${file}`);

  if (process.platform === "win32") {
    await linkWindowsTerminal(join(targetDir, "icon.png"), options.yes ?? false);
  } else {
    console.log(hint("Tipp: Das Icon kannst du in deinem Terminal-Emulator als Fenster-Icon hinterlegen."));
  }

  console.log(`\n${bold("Fertig.")} ${hint("Das Icon liegt dauerhaft unter")} ${hint(targetDir)}`);
  return 0;
}

export function registerInstallIconCommand(program: Command): void {
  program
    .command("install-icon")
    .description("Kopiert das ck-Icon nach ~/.config/codekumpel und verknüpft es optional mit Windows Terminal")
    .option("-y, --yes", "ohne Rückfragen ins erste Windows-Terminal-Profil eintragen", false)
    .action(async (options: { yes: boolean }) => {
      process.exitCode = await runInstallIcon({ yes: options.yes });
    });
}
