import { resolveOnPath, spawnSync } from "./proc.js";
import type { StatsFs } from "node:fs";
import os from "node:os";
import { homedir } from "node:os";
import { DEFAULT_OLLAMA_URL } from "../agent/config.js";
import { resolveWorkingOllamaUrl } from "../agent/ollamaEndpoint.js";
import { safeStatfs } from "./safeFs.js";

/**
 * Hardware-Scan fürs Onboarding: CPU, RAM, GPU/VRAM, Festplatte und Ollama –
 * alles best-effort, damit ein fehlendes Tool den Start nie blockiert.
 */

export type GpuSource = "nvidia-smi" | "wmi" | "system_profiler" | "apple-silicon" | "lspci" | "unknown";

export interface GpuInfo {
  name: string;
  /** VRAM in Bytes – null, wenn die Quelle ihn nicht verrät. */
  vramBytes: number | null;
  source: GpuSource;
}

export interface OllamaInfo {
  installed: boolean;
  running: boolean;
  models: string[];
  baseURL: string;
}

export interface HardwareInfo {
  cpu: string;
  cores: number;
  arch: string;
  platform: NodeJS.Platform;
  platformLabel: string;
  totalRam: number;
  freeRam: number;
  gpu: GpuInfo;
  /** Freier Speicher auf dem Home-Laufwerk (dort landen Modelle & Config). */
  freeDisk: number;
  ollama: OllamaInfo;
  /** Apple Silicon: GPU und CPU teilen sich den Unified Memory. */
  appleSilicon: boolean;
}

export type ModelTier = "light" | "balanced" | "coder" | "workstation";

export interface ModelRecommendation {
  model: string;
  /** Ungefähre Downloadgröße in GB (dezimal, wie Ollama sie angibt). */
  sizeGB: number;
  tier: ModelTier;
  tierLabel: string;
  reason: string;
}

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

/** Bytes kompakt und lesbar: "12 GB", "3.3 GB", "512 MB". */
export function formatGB(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return "unbekannt";
  const gib = bytes / GIB;
  if (gib >= 10) return `${Math.round(gib)} GB`;
  if (gib >= 1) return `${gib.toFixed(1)} GB`;
  return `${Math.max(0, Math.round(bytes / MIB))} MB`;
}

export function platformLabel(platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return "Windows";
  if (platform === "darwin") return "macOS";
  if (platform === "linux") return "Linux";
  return platform;
}

/** Erste nvidia-smi-Zeile: "NVIDIA GeForce RTX 4070, 12282" (MiB). */
export function parseNvidiaSmi(output: string): GpuInfo | null {
  for (const line of output.split(/\r?\n/)) {
    const match = /^(.+?),\s*(\d+)/.exec(line.trim());
    if (!match) continue;
    const name = match[1].trim();
    const mib = Number(match[2]);
    if (!name || !Number.isFinite(mib)) continue;
    return { name, vramBytes: mib * MIB, source: "nvidia-smi" };
  }
  return null;
}

/** PowerShell-JSON aus Win32_VideoController (AdapterRAM ist bei >4 GB gedeckelt). */
export function parseWmiGpus(output: string): GpuInfo[] {
  try {
    const parsed = JSON.parse(output.trim()) as unknown;
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const gpus: GpuInfo[] = [];
    for (const entry of list) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as { Name?: unknown; AdapterRAM?: unknown };
      const name = typeof record.Name === "string" ? record.Name.trim() : "";
      if (!name || /microsoft basic/i.test(name)) continue;
      const raw = typeof record.AdapterRAM === "number" ? record.AdapterRAM : Number.NaN;
      const vram = Number.isFinite(raw) && raw > 0 ? raw >>> 0 : null;
      gpus.push({ name, vramBytes: vram, source: "wmi" });
    }
    return gpus;
  } catch {
    return [];
  }
}

/** system_profiler SPDisplaysDataType: Chipset Model + VRAM (bei Intel-Macs). */
export function parseSystemProfiler(output: string): { chipset: string | null; vramBytes: number | null } {
  const chipsetMatch = /Chipset Model:\s*(.+)/i.exec(output);
  const chipset = chipsetMatch ? chipsetMatch[1].trim() : null;
  const vramMatch = /VRAM[^:]*:\s*([\d.,]+)\s*(MB|GB)/i.exec(output);
  let vramBytes: number | null = null;
  if (vramMatch) {
    const value = Number(vramMatch[1].replace(",", "."));
    const unit = vramMatch[2].toUpperCase();
    if (Number.isFinite(value)) vramBytes = Math.round(value * (unit === "GB" ? GIB : MIB));
  }
  return { chipset, vramBytes };
}

/** lspci-Zeilen mit VGA/3D/Display – nur der Name, ohne VRAM. */
export function parseLspciGpus(output: string): GpuInfo[] {
  const gpus: GpuInfo[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (!/(VGA compatible controller|3D controller|Display controller)/i.test(line)) continue;
    const name = line.replace(/^[^\s]+\s+[^:]+:\s*/, "").trim();
    if (name) gpus.push({ name, vramBytes: null, source: "lspci" });
  }
  return gpus;
}

/** Nimmt die stärkste Karte: erst VRAM, dann diskret vor integriert. */
export function pickPrimaryGpu(gpus: readonly GpuInfo[]): GpuInfo {
  const usable = gpus.filter((gpu) => gpu.name.length > 0);
  if (usable.length === 0) return { name: "nicht erkannt", vramBytes: null, source: "unknown" };
  const score = (gpu: GpuInfo): number => {
    const vram = gpu.vramBytes ?? 0;
    const discrete = /nvidia|geforce|radeon|amd|arc|apple/i.test(gpu.name) ? GIB : 0;
    const intel = /intel/i.test(gpu.name) ? -GIB : 0;
    return vram + discrete + intel;
  };
  return [...usable].sort((a, b) => score(b) - score(a))[0];
}

function run(command: string, args: string[], timeout = 2500): string {
  try {
    const result = spawnSync(command, args, {
      encoding: "utf8",
      timeout,
      // Hintergrund-Scan: nie eine Shell, nie ein Konsolenfenster.
      background: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return result.status === 0 && typeof result.stdout === "string" ? result.stdout : "";
  } catch {
    return "";
  }
}

function nvidiaSmi(): GpuInfo | null {
  const candidates =
    process.platform === "win32"
      ? [
          "nvidia-smi",
          "C:\\Windows\\System32\\nvidia-smi.exe",
          "C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe",
        ]
      : ["nvidia-smi"];
  for (const command of candidates) {
    const output = run(command, ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]);
    const gpu = parseNvidiaSmi(output);
    if (gpu) return gpu;
  }
  return null;
}

function windowsGpu(): GpuInfo | null {
  // Nie PowerShell: nvidia-smi direkt abfragen, falls es im PATH liegt.
  const smi = resolveOnPath("nvidia-smi");
  if (!smi) return null;
  const output = run(smi, ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]);
  return parseNvidiaSmi(output);
}

function macGpu(totalRam: number, appleSilicon: boolean): GpuInfo {
  const output = run("system_profiler", ["SPDisplaysDataType"], 4000);
  const parsed = parseSystemProfiler(output);
  const name = parsed.chipset ?? (appleSilicon ? "Apple Silicon" : "nicht erkannt");
  if (appleSilicon) {
    // Unified Memory: der Modell-Download teilt sich RAM mit der GPU.
    return { name, vramBytes: totalRam, source: "apple-silicon" };
  }
  return { name, vramBytes: parsed.vramBytes, source: output ? "system_profiler" : "unknown" };
}

function linuxGpu(): GpuInfo | null {
  const fromNvidia = nvidiaSmi();
  if (fromNvidia) return fromNvidia;
  const output = run("lspci", [], 1500);
  const gpus = parseLspciGpus(output);
  return gpus.length > 0 ? pickPrimaryGpu(gpus) : null;
}

/** Kurzer Ollama-Probe: läuft der Dienst (auf irgendeinem lokalen Host) und welche Modelle liegen bereit? */
export async function probeOllama(
  baseURL = DEFAULT_OLLAMA_URL,
  timeoutMs = 2500,
): Promise<{ running: boolean; models: string[]; baseURL: string }> {
  const configured = baseURL.replace(/\/+$/, "");
  // IPv4, IPv6 und OLLAMA_HOST abklopfen – Windows bindet je nach Setup anders.
  const working = await resolveWorkingOllamaUrl(configured, { timeoutMs });
  if (!working) return { running: false, models: [], baseURL: configured };
  try {
    const response = await fetch(`${working}/api/tags`, {
      signal: AbortSignal.timeout(Math.max(timeoutMs, 1000)),
    });
    if (!response.ok) return { running: true, models: [], baseURL: working };
    const json = (await response.json()) as { models?: Array<{ name?: unknown; model?: unknown }> };
    const models = (json.models ?? [])
      .map((entry) => (typeof entry.name === "string" ? entry.name : typeof entry.model === "string" ? entry.model : ""))
      .filter((name) => name.length > 0);
    return { running: true, models, baseURL: working };
  } catch {
    // Der Endpunkt hat gerade noch geantwortet – Dienst läuft, Liste bleibt leer.
    return { running: true, models: [], baseURL: working };
  }
}

/** Freier Speicher in Bytes – 0, wenn der Pfad gesperrt ist oder nicht existiert. */
export function freeDiskBytes(
  path: string = homedir(),
  statfs: (path: string) => StatsFs | null = safeStatfs,
): number {
  try {
    const stats = statfs(path);
    if (!stats) return 0;
    return Number(stats.bfree) * Number(stats.bsize);
  } catch {
    // EACCES/EPERM (geschützte Ordner) darf den Scan nie crashen.
    return 0;
  }
}

function ollamaInstalled(): boolean {
  try {
    const result = spawnSync("ollama", ["--version"], { stdio: "ignore", windowsHide: true, timeout: 2000 });
    return result.status === 0;
  } catch {
    return false;
  }
}

/** Kompletter System-Scan – alle Proben sind best-effort und können nie werfen. */
export async function scanHardware(baseURL = DEFAULT_OLLAMA_URL): Promise<HardwareInfo> {
  const cpus = os.cpus();
  const totalRam = os.totalmem();
  const appleSilicon = process.platform === "darwin" && process.arch === "arm64";

  let gpu: GpuInfo;
  if (process.platform === "win32") gpu = nvidiaSmi() ?? windowsGpu() ?? { name: "nicht erkannt", vramBytes: null, source: "unknown" };
  else if (process.platform === "darwin") gpu = macGpu(totalRam, appleSilicon);
  else gpu = linuxGpu() ?? { name: "nicht erkannt", vramBytes: null, source: "unknown" };

  const ollamaProbe = await probeOllama(baseURL);
  const installed = ollamaInstalled() || ollamaProbe.running;

  return {
    cpu: cpus[0]?.model?.trim() || os.arch(),
    cores: cpus.length || 1,
    arch: os.arch(),
    platform: process.platform,
    platformLabel: platformLabel(),
    totalRam,
    freeRam: os.freemem(),
    gpu,
    freeDisk: freeDiskBytes(),
    ollama: {
      installed,
      running: ollamaProbe.running,
      models: ollamaProbe.models,
      baseURL: ollamaProbe.baseURL,
    },
    appleSilicon,
  };
}

export interface HardwareSpecs {
  vramBytes?: number | null;
  /** Gesamt-RAM – alternativ reicht totalRam (HardwareInfo ist direkt kompatibel). */
  ramBytes?: number;
  totalRam?: number;
  appleSilicon?: boolean;
  gpuName?: string;
  /** HardwareInfo liefert die GPU als Objekt – name und VRAM reichen. */
  gpu?: { name: string; vramBytes?: number | null };
}

interface TierSpec {
  model: string;
  sizeGB: number;
  tier: ModelTier;
  tierLabel: string;
  reason: string;
}

const TIERS: Record<ModelTier, TierSpec> = {
  light: {
    model: "qwen3.5:4b",
    sizeGB: 3.3,
    tier: "light",
    tierLabel: "Leichtgewicht",
    reason: "blitzschnell auf schwächerer Hardware – läuft auch rein auf der CPU",
  },
  balanced: {
    model: "qwen3.5:9b",
    sizeGB: 6.6,
    tier: "balanced",
    tierLabel: "Allrounder",
    reason: "idealer Allrounder für Coding & Tool-Calling",
  },
  coder: {
    model: "qwen2.5-coder:14b",
    sizeGB: 9,
    tier: "coder",
    tierLabel: "Code-Profi",
    reason: "starke Code-Qualität",
  },
  workstation: {
    model: "qwen2.5-coder:32b",
    sizeGB: 20,
    tier: "workstation",
    tierLabel: "Workstation",
    reason: "Workstation-Klasse für die schwersten Aufgaben",
  },
};

function fitNote(vramGB: number | null, ramGB: number, sizeGB: number): string {
  if (vramGB !== null && vramGB >= sizeGB) return "passt komplett in deinen VRAM";
  if (vramGB !== null && ramGB >= sizeGB + 2) return "läuft per Teil-Offload im RAM";
  if (vramGB === null && ramGB >= sizeGB + 2) return "läuft komplett im RAM (CPU)";
  return "knapp – bei Ruckeln im Model-Hub ein kleineres Modell wählen";
}

/** Wählt das größte sinnvolle Modell für die erkannte Hardware. */
export function recommendModel(specs: HardwareSpecs): ModelRecommendation {
  const vramBytes = specs.vramBytes ?? specs.gpu?.vramBytes ?? null;
  const vramGB = vramBytes !== null ? vramBytes / GIB : null;
  const ramGB = (specs.ramBytes ?? specs.totalRam ?? 0) / GIB;
  const gpuName = specs.gpuName ?? specs.gpu?.name ?? "";
  const appleProMax = Boolean(specs.appleSilicon) && /(pro|max|ultra)/i.test(gpuName) && ramGB >= 24;

  let tier: ModelTier;
  if ((vramGB !== null && vramGB >= 24) || ramGB >= 48 || appleProMax) tier = "workstation";
  else if ((vramGB !== null && vramGB >= 12) || ramGB >= 32) tier = "coder";
  else if ((vramGB !== null && vramGB >= 6) || ramGB >= 16) tier = "balanced";
  else tier = "light";

  const spec = TIERS[tier];
  return {
    model: spec.model,
    sizeGB: spec.sizeGB,
    tier: spec.tier,
    tierLabel: spec.tierLabel,
    reason: `${spec.reason} – ${fitNote(vramGB, ramGB, spec.sizeGB)}`,
  };
}
