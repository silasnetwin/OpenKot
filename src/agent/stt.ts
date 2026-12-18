import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface RecordingHandle {
  file: string;
  stop: () => Promise<void>;
  cancel: () => Promise<void>;
}

export interface SttResult {
  text: string;
  provider: string;
}

function hasCommand(command: string): boolean {
  const cmd = process.platform === "win32" ? "where" : "which";
  const probe = spawn(cmd, [command], { stdio: "ignore" });
  // sync-ish best effort: we can't await here; use a quick heuristic
  return true;
}

async function commandExists(command: string): Promise<boolean> {
  const cmd = process.platform === "win32" ? "where" : "which";
  return await new Promise<boolean>((resolve) => {
    const child = spawn(cmd, [command], { stdio: "ignore" });
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
  });
}

function waitExit(child: ChildProcess): Promise<void> {
  return new Promise((resolveExit) => {
    if (child.exitCode !== null) return resolveExit();
    child.once("close", () => resolveExit());
    child.once("error", () => resolveExit());
  });
}

async function startFfmpegRecording(file: string): Promise<RecordingHandle | null> {
  if (!(await commandExists("ffmpeg"))) return null;

  const args: string[] = ["-y", "-hide_banner", "-loglevel", "error"];
  if (process.platform === "win32") {
    // WASAPI default device ist am robustesten ohne Geräte-Namen.
    args.push("-f", "wasapi", "-i", "default");
  } else if (process.platform === "darwin") {
    args.push("-f", "avfoundation", "-i", ":default");
  } else {
    // Linux: pulse bevorzugen, alsa als Fallback versucht der Caller ggf. nicht extra.
    args.push("-f", "pulse", "-i", "default");
  }
  args.push("-ar", "16000", "-ac", "1", file);

  const child = spawn("ffmpeg", args, { stdio: ["pipe", "ignore", "pipe"] });
  let err = "";
  child.stderr?.on("data", (chunk) => { err += String(chunk); });
  let started = false;
  await new Promise((r) => setTimeout(r, 350));
  if (child.exitCode !== null && child.exitCode !== 0) return null;
  started = true;

  const stop = async () => {
    if (child.exitCode === null) {
      try { child.stdin?.write("q"); } catch { /* ignore */ }
      try { child.stdin?.end(); } catch { /* ignore */ }
      await Promise.race([waitExit(child), new Promise((r) => setTimeout(r, 2000))]);
      if (child.exitCode === null) {
        try { child.kill("SIGTERM"); } catch { /* ignore */ }
        await Promise.race([waitExit(child), new Promise((r) => setTimeout(r, 1000))]);
      }
    }
    if (!started && err) throw new Error(err.trim());
  };

  const cancel = async () => {
    try { child.kill("SIGKILL"); } catch { /* ignore */ }
    await waitExit(child);
  };

  return { file, stop, cancel };
}

async function startPowerShellRecording(file: string): Promise<RecordingHandle | null> {
  if (process.platform !== "win32") return null;
  const scriptPath = file.replace(/\.wav$/i, ".ps1");
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class WinMMRec {
  [DllImport("winmm.dll", CharSet = CharSet.Auto)]
  public static extern int mciSendString(string command, StringBuilder buffer, int bufferSize, IntPtr hwndCallback);
}
"@
function Mci([string]$cmd) {
  $sb = New-Object System.Text.StringBuilder 512
  $r = [WinMMRec]::mciSendString($cmd, $sb, $sb.Capacity, [IntPtr]::Zero)
  if ($r -ne 0) { throw "MCI error $r for: $cmd" }
}
$path = '${file.replace(/'/g, "''")}'
Mci 'open new type waveaudio alias okrec'
Mci 'set okrec bitspersample 16'
Mci 'set okrec samplespersec 16000'
Mci 'set okrec channels 1'
Mci 'record okrec'
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq 'STOP') { break }
  if ($line -eq 'CANCEL') {
    try { Mci 'stop okrec' } catch {}
    try { Mci 'close okrec' } catch {}
    exit 0
  }
  Start-Sleep -Milliseconds 100
}
Mci 'stop okrec'
Mci "save okrec $path"
Mci 'close okrec'
`;
  writeFileSync(scriptPath, script, "utf8");
  const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath], {
    stdio: ["pipe", "ignore", "pipe"],
  });
  // wait a bit to let recording start
  await new Promise((r) => setTimeout(r, 500));
  if (child.exitCode !== null && child.exitCode !== 0) return null;
  const stop = async () => {
    try { child.stdin?.write("STOP\n"); } catch { /* ignore */ }
    await Promise.race([waitExit(child), new Promise((r) => setTimeout(r, 4000))]);
    if (child.exitCode === null) try { child.kill(); } catch { /* ignore */ }
    try { rmSync(scriptPath, { force: true }); } catch { /* ignore */ }
  };
  const cancel = async () => {
    try { child.stdin?.write("CANCEL\n"); } catch { /* ignore */ }
    await Promise.race([waitExit(child), new Promise((r) => setTimeout(r, 1500))]);
    if (child.exitCode === null) try { child.kill(); } catch { /* ignore */ }
    try { rmSync(scriptPath, { force: true }); } catch { /* ignore */ }
    try { rmSync(file, { force: true }); } catch { /* ignore */ }
  };
  return { file, stop, cancel };
}

export async function startRecording(): Promise<RecordingHandle> {
  const dir = mkdtempSync(join(tmpdir(), "openkot-mic-"));
  const file = join(dir, "recording.wav");
  const ffmpeg = await startFfmpegRecording(file);
  if (ffmpeg) return ffmpeg;
  const ps = await startPowerShellRecording(file);
  if (ps) return ps;
  throw new Error("Keine Aufnahme möglich: ffmpeg nicht gefunden und PowerShell-Recorder nicht verfügbar.");
}

export async function transcribeAudio(
  file: string,
  keys: { groq?: string; openai?: string; gemini?: string },
): Promise<SttResult> {
  const bytes = readFileSync(file);
  const mime = file.toLowerCase().endsWith(".mp3") ? "audio/mpeg" : "audio/wav";
  const name = file.toLowerCase().endsWith(".mp3") ? "audio.mp3" : "audio.wav";

  if (keys.groq) {
    const text = await transcribeOpenAiCompatible({
      url: "https://api.groq.com/openai/v1/audio/transcriptions",
      key: keys.groq,
      model: "whisper-large-v3-turbo",
      bytes,
      mime,
      name,
    });
    return { text, provider: "Groq Whisper" };
  }

  if (keys.openai) {
    const text = await transcribeOpenAiCompatible({
      url: "https://api.openai.com/v1/audio/transcriptions",
      key: keys.openai,
      model: "whisper-1",
      bytes,
      mime,
      name,
    });
    return { text, provider: "OpenAI Whisper" };
  }

  if (keys.gemini) {
    const text = await transcribeGemini({ key: keys.gemini, bytes, mime });
    return { text, provider: "Gemini" };
  }

  // Lokales whisper / faster-whisper CLI
  const local = await transcribeLocal(file);
  if (local) return { text: local, provider: "lokales Whisper" };

  throw new Error("Kein STT verfügbar: GROQ_API_KEY/OPENAI_API_KEY/GEMINI_API_KEY setzen oder whisper CLI installieren.");
}

async function transcribeOpenAiCompatible(opts: {
  url: string;
  key: string;
  model: string;
  bytes: Buffer;
  mime: string;
  name: string;
}): Promise<string> {
  const form = new FormData();
  form.append("model", opts.model);
  form.append("file", new Blob([new Uint8Array(opts.bytes)], { type: opts.mime }), opts.name);
  form.append("response_format", "json");
  const res = await fetch(opts.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${opts.key}` },
    body: form,
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`STT ${res.status}: ${raw.slice(0, 300)}`);
  const data = JSON.parse(raw) as { text?: string };
  return (data.text ?? "").trim();
}

async function transcribeGemini(opts: { key: string; bytes: Buffer; mime: string }): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(opts.key)}`;
  const body = {
    contents: [
      {
        role: "user",
        parts: [
          { text: "Transkribiere diese Audioaufnahme wortgetreu. Gib nur den transkribierten Text zurück, ohne Erklärungen." },
          { inlineData: { mimeType: opts.mime, data: opts.bytes.toString("base64") } },
        ],
      },
    ],
  };
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`Gemini STT ${res.status}: ${raw.slice(0, 300)}`);
  const data = JSON.parse(raw) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("").trim() ?? "";
  return text;
}

async function transcribeLocal(file: string): Promise<string | null> {
  // faster-whisper (Python) oder whisper CLI
  for (const cmd of ["faster-whisper", "whisper"]) {
    if (!(await commandExists(cmd))) continue;
    const outDir = mkdtempSync(join(tmpdir(), "openkot-whisper-"));
    return await new Promise<string | null>((resolve) => {
      const args = cmd === "whisper"
        ? [file, "--model", "base", "--output_format", "txt", "--output_dir", outDir]
        : [file, "--model", "base", "--output_format", "txt", "--output_dir", outDir];
      const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "ignore"] });
      child.on("error", () => resolve(null));
      child.on("close", (code) => {
        try {
          if (code !== 0) { rmSync(outDir, { recursive: true, force: true }); resolve(null); return; }
          const base = file.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") ?? "recording";
          const txt = readFileSync(join(outDir, base + ".txt"), "utf8").trim();
          rmSync(outDir, { recursive: true, force: true });
          resolve(txt || null);
        } catch {
          try { rmSync(outDir, { recursive: true, force: true }); } catch { /* ignore */ }
          resolve(null);
        }
      });
    });
  }
  return null;
}

export function pickSttKeys(): { groq?: string; openai?: string; gemini?: string } {
  return {
    groq: process.env.GROQ_API_KEY || undefined,
    openai: process.env.OPENAI_API_KEY || undefined,
    gemini: process.env.GOOGLE_GENERATIVE_AI_API_KEY || process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY || undefined,
  };
}
