import chalk from "chalk";
import type { AgentEvent } from "../agent/events.js";
import { createEmojiStreamFilter } from "../lib/emojiFilter.js";
import { bold, brand, fail, startSpinner } from "../lib/ui.js";

export interface Renderer {
  handle(event: AgentEvent): void;
  finish(): void;
}

const FENCE = /^\s*```(\S*)\s*$/;

type MarkdownModule = typeof import("./markdown.js");

/**
 * Markdown und Syntax-Highlighting werden im Hintergrund nachgeladen: der
 * erste Frame und reine Textausgaben brauchen sie nicht, und bis zur ersten
 * Antwort ist das Modul längst da. Bis dahin bleibt die Ausgabe schlichter Text.
 */
let markdown: MarkdownModule | null = null;
let markdownLoad: Promise<void> | null = null;

export function warmRenderer(): Promise<void> {
  markdownLoad ??= import("./markdown.js")
    .then((module) => {
      markdown = module;
    })
    .catch(() => {
      // Ohne das Modul bleibt die Ausgabe einfacher Text – nie ein Absturz.
    });
  return markdownLoad;
}

function styleLine(line: string): string {
  return markdown ? markdown.renderMarkdownLine(line) : line;
}

export function highlightCode(code: string, language: string): string {
  return markdown ? markdown.highlightCodeBlock(code, language) : code;
}

// Minimale Geometrie statt Emojis: ruhig, nativ, ohne KI-Look.
const TOOL_ICONS: Record<string, string> = {
  readFile: "▸",
  writeFile: "◆",
  searchCode: "•",
  gitInfo: "│",
  runCommand: "▸",
};

/** "." & Co. lesbar machen – sonst steht in der Tool-Zeile nur ein Punkt. */
export function describeToolPath(value: string, directoryHint = false): string {
  const clean = value.trim();
  if (!clean || clean === "." || clean === "./" || clean === ".\\") {
    return directoryHint ? "Projekt-Root (verzeichnis)" : "Projekt-Root";
  }
  return clean;
}

export function summarizeToolInput(name: string, input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const args = input as Record<string, unknown>;
  switch (name) {
    case "readFile":
      // readFile auf ein Verzeichnis listet es – "." ist der Projekt-Root.
      return typeof args.path === "string" ? describeToolPath(args.path, true) : "";
    case "writeFile":
      return typeof args.path === "string" ? describeToolPath(args.path) : "";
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

export interface CodeBlock {
  language: string;
  code: string;
  /** Bereits syntaktisch gehighlightete Zeilen. */
  highlighted: string[];
}

export interface StreamRendererOptions {
  /** Senke für die Ausgabe – default: stdout. */
  sink?: (chunk: string) => void;
  /** Spinner anzeigen – default: an, außer es gibt eine eigene Senke (TUI). */
  spinner?: boolean;
  /** Einrückung für Prosa-Zeilen (TUI: 2). */
  indent?: number;
  /**
   * TUI-Hook für komplette Codeblöcke (z. B. als klickbare Box). true bedeutet
   * „übernommen“ – sonst rendert der Renderer die Zeilen wie gewohnt.
   */
  onCodeBlock?: (block: CodeBlock) => boolean;
}

interface PendingTool {
  name: string;
  input: unknown;
  startedAt: number;
}

/**
 * Streaming-Renderer: Prosa live, Codeblöcke am Blockende mit Highlighting.
 * Tool-Aufrufe werden erst beim Abschluss als kompakte Status-Pill gedruckt –
 * inklusive Laufzeit, damit die Zeile eine echte Information trägt.
 */
export function createStreamRenderer(options: StreamRendererOptions = {}): Renderer {
  // Markdown/Highlighting parallel im Hintergrund laden – bis zur ersten
  // gestylten Zeile oder zum Codeblock ist das Modul längst geladen.
  void warmRenderer();
  const sink = options.sink ?? ((chunk: string) => process.stdout.write(chunk));
  const spinner = (options.spinner ?? !options.sink) && process.stdout.isTTY ? startSpinner("openKot denkt nach…") : null;
  const indent = " ".repeat(options.indent ?? 0);
  // Emojis aus Modell-Antworten filtern – die geometrischen UI-Zeichen bleiben.
  const emoji = createEmojiStreamFilter();
  const pendingTools: PendingTool[] = [];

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
    sink(text);
    if (text) lastChar = text[text.length - 1];
  };

  const ensureNewline = () => {
    if (lastChar !== "\n") write("\n");
  };

  const flushCode = () => {
    const code = codeLines.join("\n");
    if (code.trim()) {
      const highlighted = highlightCode(code, codeLang).split("\n");
      const handled = options.onCodeBlock?.({ language: codeLang, code, highlighted }) ?? false;
      if (!handled) {
        const rendered = highlighted.map((line) => `${indent}${brand.warmGray("┃")} ${line}`).join("\n");
        write(`${rendered}\n`);
      }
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
    // Prosa filtern (Emojis raus), Codeblöcke bleiben unangetastet.
    const prose = emoji.push(line) + emoji.flush();
    write(`${indent}${styleLine(prose)}\n`);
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

  const toolPill = (name: string, input: unknown, ok: boolean, ms: number | null): string => {
    const icon = ok ? TOOL_ICONS[name] ?? "▸" : "✗";
    const summary = summarizeToolInput(name, input);
    const head = `${ok ? brand.amber(icon) : chalk.red(icon)} ${bold(name)}`;
    const parts = [head];
    if (summary) parts.push(brand.sand(summary));
    if (ms !== null) parts.push(chalk.gray(`${ms} ms`));
    return `${indent}${parts.join(chalk.gray(" · "))}`;
  };

  return {
    handle(event) {
      switch (event.type) {
        case "text":
          buffer += event.text;
          drain();
          break;
        case "tool-start": {
          // Laufenden Textblock sauber beenden: Absatz-Trennung, damit Text
          // vor und nach dem Tool nie zusammenklebt.
          const hadText = buffer.trim().length > 0 || inCode;
          endBlock();
          ensureNewline();
          if (hadText) write("\n");
          pendingTools.push({ name: event.name, input: event.input, startedAt: Date.now() });
          break;
        }
        case "tool-end": {
          const index = pendingTools.findIndex((pending) => pending.name === event.name);
          const pending = index >= 0 ? pendingTools.splice(index, 1)[0] : undefined;
          const ms = pending ? Date.now() - pending.startedAt : null;
          write(`${toolPill(event.name, pending?.input, event.ok, ms)}\n`);
          break;
        }
        case "error":
          endBlock();
          ensureNewline();
          write(`${indent}${fail(`! ${event.message}`)}\n`);
          break;
        default:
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
