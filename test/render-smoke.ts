import { createStreamRenderer } from "../src/tui/render.js";

const renderer = createStreamRenderer();
const events = [
  { type: "text", text: "## Kurzfassung\n\n- Punkt **eins** mit `inline code`\n- Punkt zwei\n\n" },
  { type: "text", text: "```ts\nconst x: number = 1;\nconst y = x + 1;\n```\n" },
  { type: "tool-start", name: "searchCode", input: { pattern: "AppController" } },
  { type: "tool-end", name: "searchCode", ok: true },
  { type: "text", text: "Fertig.\n" },
  { type: "error", message: "Beispiel-Fehler" },
];
for (const event of events) renderer.handle(event);
renderer.finish();
