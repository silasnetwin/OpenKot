export type AgentEvent =
  | { type: "text"; text: string }
  | { type: "tool-start"; name: string; input: unknown }
  | { type: "tool-end"; name: string; ok: boolean }
  | { type: "error"; message: string };
