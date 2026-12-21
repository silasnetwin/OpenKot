/**
 * Winziger MCP-Server über stdio (JSON-RPC) für Tests: antwortet auf
 * initialize, tools/list und tools/call. Läuft nur, solange stdin eine echte
 * Pipe ist – perfekt, um Transporte und Reconnects ohne Netzzugriff zu prüfen.
 */
export const MINI_MCP_SERVER_SCRIPT = `import { createInterface } from "node:readline";
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (!message || typeof message !== "object") return;
  const { id, method, params } = message;
  if (id === undefined || id === null) return;
  if (method === "initialize") {
    send({ jsonrpc: "2.0", id, result: {
      protocolVersion: (params && params.protocolVersion) || "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "mini-mcp", version: "1.0.0" },
    } });
    return;
  }
  if (method === "tools/list") {
    send({ jsonrpc: "2.0", id, result: { tools: [{ name: "ping", description: "Antwortet pong", inputSchema: { type: "object", properties: {} } }] } });
    return;
  }
  if (method === "tools/call") {
    send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "pong" }] } });
    return;
  }
  if (method === "ping") { send({ jsonrpc: "2.0", id, result: {} }); return; }
  send({ jsonrpc: "2.0", id, error: { code: -32601, message: "Unbekannt: " + method } });
});
`;
