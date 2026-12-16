import chalk from "chalk";
import { highlight } from "cli-highlight";
import { Marked } from "marked";
import { markedTerminal } from "marked-terminal";
import type { AgentEvent } from "../agent/events.js";
import { bold, brand, fail, hint, startSpinner } from "../lib/ui.js";

export interface Renderer {
  handle(event: AgentEvent): void;
  finish(): void;
}

const FENCE = /^\s*```(\S*)\s*$/;

// marked-terminal rendert fertige Zeilen als echten Markdown-Style
// (Überschriften, Listen, Zitate, inline-Code …).
const marked = new Marked().use(markedTerminal({ reflowText: false }));

function styleLine(line: string): string {
  if (!line.trim()) return "";
  try {
    return String(marked.parse(line)).replace(/\n+$/, "");
  } catch {
    return line;
  }
}

function highlightCode(code: string, language: string): string {
  try {
    return language ? highlight(code, { language, ignoreIllegals: true }) : highlight(code, { ignoreIllegals: true });
  } catch {
    try {
      return highlight(code, { ignoreIllegals: true });
    } catch {
      return code;
    }
  }
}

const TOOL_ICONS: Record<string, string> = {
  readFile: "📖",
  writeFile: "✏️",
  searchCode: "🔍",
  gitInfo: "🌿",
  runCommand: "⚡",
};

const TOOL_LABELS: Record<string, string> = {
  readFile: "Lese",
  writeFile: "Schreibe",
  searchCode: "Suche nach",
  gitInfo: "Git",
  runCommand: "Führe aus",
};

export function summarizeToolInput(name: string, input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const args = input as Record<string, unknown>;
  switch (name) {
    case "readFile":
    case "writeFile":
      return typeof args.path === "string" ? args.path : "";
    case "searchCode":
      return typeof args.pattern === "string" ? `„${args.pattern}“` : "";
    case "gitInfo":
      return typeof args.command === "string" ? args.command : "";
    case "runCommand":
      return typeof args.command === "string" ? `$ ${args.command}` : "";
    default:
      return "";
  }
}

/** Streaming-Renderer: Prosa live, Codeblöcke am Blockende mit Highlighting, Tools als Fortschrittszeile. */
export function createStreamRenderer(): Renderer {
  const spinner = process.stdout.isTTY ? startSpinner("Kumpel denkt nach…") : null;
  let spinnerStopped = false;
  const stopSpinner = () => {
    if (spinner && !spinnerStopped) {
      spinnerStopped = true;
      spinner.stop();
    }
  };

  let buffer = "";
  let inCode = false;
  let codeLang = "";
  let codeLines: string[] = [];
  let wrote = false;
  let lastChar = "\n";

  const write = (text: string) => {
    stopSpinner();
    wrote = true;
    process.stdout.write(text);
    if (text) lastChar = text[text.length - 1];
  };

  const ensureNewline = () => {
    if (lastChar !== "\n") write("\n");
  };

  const flushCode = () => {
    const code = codeLines.join("\n");
    if (code.trim()) {
      const rendered = highlightCode(code, codeLang)
        .split("\n")
        .map((line) => `  ${line}`)
        .join("\n");
      write(`${rendered}\n`);
    }
    inCode = false;
    codeLang = "";
    codeLines = [];
  };

  const handleLine = (line: string) => {
    if (inCode) {
      if (FENCE.test(line)) flushCode();
      else codeLines.push(line);
      return;
    }
    const fence = line.match(FENCE);
    if (fence) {
      inCode = true;
      codeLang = fence[1] ?? "";
      codeLines = [];
      return;
    }
    write(`${styleLine(line)}\n`);
  };

  const drain = () => {
    let index: number;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      handleLine(line);
    }
  };

  const endBlock = () => {
    if (inCode) flushCode();
    if (buffer) {
      const rest = buffer;
      buffer = "";
      handleLine(rest);
    }
  };

  return {
    handle(event) {
      switch (event.type) {
        case "text":
          buffer += event.text;
          drain();
          break;
        case "tool-start": {
          endBlock();
          ensureNewline();
          const icon = TOOL_ICONS[event.name] ?? "⏺";
          const label = TOOL_LABELS[event.name] ?? event.name;
          const summary = summarizeToolInput(event.name, event.input);
          write(`${brand.violet(icon)} ${bold(label)}${summary ? ` ${hint(summary)}` : ""}\n`);
          break;
        }
        case "tool-end":
          break;
        case "error":
          endBlock();
          ensureNewline();
          write(`${fail(`  ! ${event.message}`)}\n`);
          break;
      }
    },
    finish() {
      endBlock();
      stopSpinner();
      if (wrote) ensureNewline();
    },
  };
}

/** Sammelt die Antwort still ein (z. B. für Commit-Messages). */
export function createCollector(): Renderer & { text: string } {
  const collector = {
    text: "",
    handle(event: AgentEvent) {
      if (event.type === "text") collector.text += event.text;
    },
    finish() {},
  };
  return collector;
}
