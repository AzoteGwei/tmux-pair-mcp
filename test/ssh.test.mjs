import { test, before, after } from "node:test"; import assert from "node:assert/strict"; import { execFileSync } from "node:child_process";
import { Pair } from "../dist/pair.js"; import { SshChannel } from "../dist/channel.js"; import { available, start } from "./sshd.mjs";
const SOCK = `pairssh${process.pid}`, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), skip = available ? false : "needs ssh and sshd";
const tm = (...a) => execFileSync("tmux", ["-u", "-L", SOCK, ...a], { encoding: "utf8" });
const failing = async (p) => { const t = Date.now(); try { await p; } catch (e) { return { message: e.message, ms: Date.now() - t }; } assert.fail("should have failed"); };
let net, pair, pane;
const typed = () => tm("capture-pane", "-p", "-J", "-t", pane).trimEnd();
const text = (t) => [{ type: "text", text: t }];
before(async () => { if (skip) return; net = await start(20); pair = new Pair(new SshChannel("slow", net.config), SOCK); ({ pane } = await pair.open({ command: "cat", cols: 60, rows: 10 })); });
after(async () => { if (skip) return; await pair.stop(); net.stop(); try { tm("kill-server"); } catch {} });

test("works over ssh, several panes at once", { skip }, async () => {
  const l = await pair.lock(pane); const r = await pair.act(l.id, text("one; '$HOME' 中⚠️"), { timeoutMs: 1000 }); assert.ok(r.lease); assert.match(typed(), /^one; '\$HOME' 中⚠️/);
  assert.equal((await Promise.all(Array.from({ length: 8 }, () => pair.look(pane)))).length, 8);
});
test("reads recover by themselves after the connection is cut", { skip }, async () => {
  net.cut(); await sleep(100); const { screen } = await pair.look(pane); assert.ok(screen.rows.length); net.cut(); assert.ok((await pair.lock(pane)).id);
});
const when = async (word, then) => { for (let i = 0; i < 600; i++) { if (typed().includes(word)) { then(); return true; } await sleep(4); } return false; };
test("frozen before sending: says that nothing was sent", { skip }, async () => {
  const l = await pair.lock(pane); net.freeze(); const e = await failing(pair.act(l.id, text("EARLY"), { timeoutMs: 500 }));
  net.thaw(); assert.match(e.message, /^Nothing was sent: /); assert.ok(e.ms < 15000, `${e.ms} ms`); await sleep(400); assert.doesNotMatch(typed(), /EARLY/);
});
test("frozen after sending: says that nobody knows, and never sends twice", { skip }, async () => {
  const l = await pair.lock(pane); const w = when("FROZEN", net.freeze); const e = await failing(pair.act(l.id, text("FROZEN"), { timeoutMs: 1000 }));
  assert.ok(await w); assert.match(e.message, /did not answer.*may or may not have arrived/); assert.ok(e.ms < 12000, `${e.ms} ms`);
  net.thaw(); await sleep(400); await pair.lock(pane); assert.equal(typed().match(/FROZEN/g).length, 1);
});
test("a cut right after sending is reported as unknown", { skip }, async () => {
  const l = await pair.lock(pane); const w = when("CUTME", net.cut);
  const e = await failing(pair.act(l.id, text("CUTME"), { timeoutMs: 1000 })); assert.ok(await w); assert.match(e.message, /was lost.*may or may not have arrived.*capture_lock/); assert.equal(typed().match(/CUTME/g).length, 1);
  assert.ok((await pair.lock(pane)).id);
});
test("login problems are explained", { skip }, async () => {
  for (const [host, re] of [["denied", /Could not connect to denied: .*ssh denied true/s], ["unknown", /Could not connect to unknown: .*ssh unknown true/s]]) {
    const p = new Pair(new SshChannel(host, net.config), SOCK); assert.match((await failing(p.look(pane))).message, re); await p.stop();
  }
});
test("when the machine can't be reached, nothing is sent", { skip }, async () => {
  const l = await pair.lock(pane); net.down(); await sleep(200);
  const e = await failing(pair.act(l.id, text("OFFLINE"), { timeoutMs: 500 })); assert.match(e.message, /^Nothing was sent: Could not connect/); assert.doesNotMatch(typed(), /OFFLINE/);
});
