export type AgentEvent =
  | { type: "text"; text: string }
  | { type: "step-start"; step: number }
  | { type: "tool-start"; name: string; input: unknown }
  | { type: "tool-end"; name: string; ok: boolean }
  | { type: "usage"; inputTokens?: number; outputTokens?: number; totalTokens?: number; cachedInputTokens?: number }
  | { type: "error"; message: string };
