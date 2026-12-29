// Dev helper: keeps one MCP client connected over stdio and lets shell commands call its tools.
import net from "node:net"; import fs from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const [sock, name = "pair"] = process.argv.slice(2);
const c = new Client({ name: "bridge", version: "0" });
await c.connect(new StdioClientTransport({ command: "node", args: [new URL("../dist/cli.js", import.meta.url).pathname, "--socket", name], env: process.env, stderr: "inherit" }));
fs.rmSync(sock, { force: true });
net.createServer({ allowHalfOpen: true }, (s) => { let b = ""; s.on("data", (d) => (b += d)); s.on("end", async () => {
  try { const q = JSON.parse(b); const r = q.tool === "--tools" ? { instructions: c.getInstructions(), ...(await c.listTools()) } : await c.callTool({ name: q.tool, arguments: q.args }, undefined, { timeout: 130000 }); s.end(JSON.stringify(r)); }
  catch (e) { s.end(JSON.stringify({ isError: true, content: [{ type: "text", text: String(e.message) }] })); } }); }).listen(sock);
console.log("ready");
