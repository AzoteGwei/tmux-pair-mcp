#!/usr/bin/env node
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";
import { Pair } from "./pair.js";
import { LocalChannel, SshChannel } from "./channel.js";

const { values } = parseArgs({ options: { socket: { type: "string", short: "L", default: "pair" }, host: { type: "string", short: "H" }, "ssh-config": { type: "string", short: "F" }, help: { type: "boolean", short: "h" } } });
if (values.help) {
  console.log(`Usage: tmux-pair-mcp [--socket NAME] [--host [USER@]HOST] [--ssh-config FILE]

The agent gets full control of every pane on this tmux socket (default: pair).
Join it with: tmux -L NAME attach

--host        Use tmux on another machine, over ssh. "ssh HOST" must work without a password prompt.
--ssh-config  Use this file instead of ~/.ssh/config.`);
  process.exit(0);
}
if (!/^[\w.-]+$/.test(values.socket)) { console.error("The socket name may only hold letters, digits, dot, dash and underscore."); process.exit(1); }

if (values.host !== undefined && !/^[^\s-]\S*$/.test(values.host)) { console.error("That is not a valid host."); process.exit(1); }

const pair = new Pair(values.host ? new SshChannel(values.host, values["ssh-config"]) : new LocalChannel(), values.socket);
const server = createServer(pair);
let stopping = false;
const stop = async () => { if (stopping) return; stopping = true; await pair.stop(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
process.on("SIGHUP", stop);
process.stdin.on("end", stop);
process.stdin.on("close", stop);
await server.connect(new StdioServerTransport());
