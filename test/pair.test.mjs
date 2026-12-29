import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const SOCK = `pairtest${process.pid}`;
const here = new URL(".", import.meta.url).pathname;
const tm = (...a) => execFileSync("tmux", ["-u", "-L", SOCK, ...a], { encoding: "utf8" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const client = new Client({ name: "test", version: "0" });
const call = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); return { err: !!r.isError, text: r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n"), images: r.content.filter((c) => c.type === "image") }; };
const ok = async (n, a) => { const r = await call(n, a); assert.ok(!r.err, r.text); return r; };
const leaseOf = (t) => t.match(/lease (L\w+)/)?.[1];
const open = async (command, extra = {}) => (await ok("open", { command, cols: 60, rows: 14, ...extra })).text.match(/%\d+/)[0];
const lock = async (pane) => leaseOf((await ok("capture_lock", { pane })).text);
const human = async (c = 60, r = 15) => { const p = spawn("python3", [here + "human.py", SOCK, c, r], { stdio: ["pipe", "pipe", "inherit"] }); await new Promise((r) => p.stdout.once("data", r)); await sleep(500); return { do: async (s) => { p.stdin.write(s + "\n"); await sleep(400); }, quit: async () => { p.kill(); await sleep(300); } }; };
const focus = (pane) => tm("select-window", "-t", pane);

before(async () => { process.env.LANG = "C.UTF-8"; await client.connect(new StdioClientTransport({ command: "node", args: [here + "../dist/cli.js", "--socket", SOCK, ...(process.env.TP_HOST ? ["--host", process.env.TP_HOST, "--ssh-config", process.env.TP_SSH_CONFIG] : [])], env: process.env })); });
after(async () => { await client.close(); try { tm("kill-server"); } catch {} });

test("sees colour and selection, and clicks by text", async () => {
  const p = await open(`python3 ${here}menu.py`); await sleep(400);
  const l = await ok("capture_lock", { pane: p });
  assert.match(l.text, /r3 c7-9 reverse: "api"/); assert.equal(l.images.length, 1); assert.match(l.text, /accepts mouse/);
  assert.match((await ok("read", { pane: p, colors: true })).text, /r4 c5-6 fg=red: "●"/);
  const a = await ok("act", { lease: leaseOf(l.text), actions: [{ type: "click", text: "worker" }] });
  assert.match(a.text, /Newly highlighted:\nr4 c7-12 reverse: "worker"/);
  const b = await ok("act", { lease: leaseOf(a.text), actions: [{ type: "click", text: "cache" }] });
  assert.match(b.text, /reverse: "⚠️ cache"/);
  await ok("close", { pane: p });
});

test("old mouse protocol reaches beyond column 94, and swatches show their colour", async () => {
  const p = await open(`TERM=screen python3 -c "
import curses
def m(s):
    curses.start_color();curses.init_pair(1,0,2);curses.mousemask(-1);curses.mouseinterval(0);s.addstr(0,150,'[Go]');s.addstr(2,3,'  ',curses.color_pair(1));s.addstr(2,6,'ready');s.refresh()
    while True:
        if s.getch()==curses.KEY_MOUSE: s.addstr(1,0,'at %d %d'%curses.getmouse()[1:3]);s.refresh()
curses.wrapper(m)"`, { cols: 170 }); await sleep(500);
  assert.match((await ok("read", { pane: p, colors: true })).text, /r3 c4-5 bg=green[^:]*: \(blank\)/);
  assert.doesNotMatch((await ok("read", { pane: p, colors: true, from_col: 10 })).text, /bg=green/);
  const r = await ok("act", { lease: await lock(p), actions: [{ type: "click", text: "[Go]" }] }); assert.match(r.text, /at 151 0/);
  await ok("close", { pane: p });
});

test("columns after wide and odd characters match tmux", async () => {
  for (const s of ["終端", "○→", "🚀", "⚠️", "👨‍👩‍👧", "🇹🇼", "👍🏽", "e\u0301", "로그", "▶️x⚠️"]) {
    const p = await open(`printf '\\033[7m${s}\\033[0m|'; sleep 60`); await sleep(250);
    const want = +tm("display", "-p", "-t", p, "#{cursor_x}");
    const t = (await ok("read", { pane: p, colors: true })).text;
    assert.match(t, new RegExp(`c1-${want - 1} reverse`), `${s}: tmux says ${want - 1}\n${t}`);
    await ok("close", { pane: p });
  }
});

test("text after a warning sign lands in the right column however it was drawn", async () => {
  const w = "⚠️";
  for (const [name, seq, col] of [["in sequence", `${w}ab%`, 5], ["after a cursor jump", `${w}\\033[1;10H%`, 10], ["after real spaces", `${w}       %`, 10], ["over its second cell", `${w}\\033[1;2H        %`, 10], ["two signs", `${w} ${w} %`, 7], ["wide text after", `${w}\\033[1;10H中${w}\\033[1;20H%`, 20]]) {
    const p = await open(`printf '${seq.replaceAll("%", "%%")}'; sleep 60`); await sleep(250);
    assert.equal(+tm("display", "-p", "-t", p, "#{cursor_x}"), col, `${name}: test setup`);
    const { Pair } = await import("../dist/pair.js"); const { LocalChannel } = await import("../dist/channel.js"); const { findText } = await import("../dist/screen.js");
    const pair = new Pair(new LocalChannel(), SOCK); const { screen } = await pair.look(p); await pair.stop();
    assert.equal(findText(screen, "%")[0].col + 1, col, name);
    await ok("close", { pane: p });
  }
});

test("a person typing makes the lease invalid and nothing is sent", async () => {
  const p = await open("cat"); focus(p); const before = await lock(p); const h = await human();
  assert.match((await call("act", { lease: before, actions: [{ type: "text", text: "AGENT" }] })).text, /a person joined/);
  const id = await lock(p); await sleep(1100); await h.do("type hum");
  const r = await call("act", { lease: id, actions: [{ type: "text", text: "AGENT" }] });
  assert.ok(r.err); assert.match(r.text, /Nothing was sent: a person typed/);
  assert.doesNotMatch(tm("capture-pane", "-p", "-t", p), /AGENT/);
  await h.quit(); await ok("close", { pane: p });
});

test("size follows the person, and a resize invalidates the lease", async () => {
  const p = await open("cat"); focus(p); const h = await human(70, 20);
  assert.match((await ok("list")).text, new RegExp(`${p} cat 70x19`));
  const id = await lock(p); await h.do("size 50 12");
  const r = await call("act", { lease: id, actions: [{ type: "text", text: "x" }] });
  assert.ok(r.err); assert.match(r.text, /resized from 70x19 to 50x11/);
  await h.quit(); assert.match((await ok("capture_lock", { pane: p })).text, / 60x14,/); await ok("close", { pane: p });
});

test("scroll-back mode blocks instead of hanging", async () => {
  const p = await open("cat"); const id = await lock(p); tm("copy-mode", "-t", p);
  const r = await call("act", { lease: id, actions: [{ type: "text", text: "echo LOST" }] });
  assert.ok(r.err); assert.match(r.text, /scrolling back/);
  assert.match((await call("capture_lock", { pane: p })).text, /scrolling back/);
  await ok("capture", { pane: p }); await ok("close", { pane: p });
});

test("password prompts are refused, Ctrl+C still works", async () => {
  const p = await open(`python3 -c "import getpass;getpass.getpass('Password: ')"`); await sleep(500);
  const id = await lock(p);
  const r = await call("act", { lease: id, actions: [{ type: "text", text: "hunter2" }] });
  assert.ok(r.err); assert.match(r.text, /password/);
  const c = await ok("act", { lease: leaseOf(r.text), actions: [{ type: "key", key: "Ctrl+C" }] }); assert.match(c.text, /program has ended/);
  await ok("close", { pane: p });
});

test("password prompts are recognised by their text too, as behind ssh", async () => {
  const p = await open("printf 'user@host password: '; cat");
  const r = await call("act", { lease: await lock(p), actions: [{ type: "text", text: "x" }] });
  assert.ok(r.err); assert.match(r.text, /password/); await ok("close", { pane: p });
});

test("click by position refuses when the target moved, and expect guards keys", async () => {
  const p = await open(`python3 ${here}menu.py`); await sleep(400);
  const id = await lock(p); tm("send-keys", "-t", p, "m"); await sleep(400);
  const r = await call("act", { lease: id, actions: [{ type: "click", row: 3, col: 7 }] });
  assert.ok(r.err); assert.match(r.text, /screen changed at r3 c7/); assert.match(r.text, /Since your last look: Changed rows/);
  const id2 = leaseOf(r.text);
  const sel = await call("act", { lease: id2, actions: [{ type: "key", key: "d" }], expect_selected: "worker" }); assert.ok(sel.err); assert.match(sel.text, /"worker" is not highlighted/);
  const id3 = await lock(p);
  const e = await call("act", { lease: id3, actions: [{ type: "key", key: "d" }], expect: "no such row" });
  assert.ok(e.err); assert.match(e.text, /no longer shows/); assert.doesNotMatch(tm("capture-pane", "-p", "-t", p), /deleted/);
  await ok("close", { pane: p });
});

test("typing details: semicolon, dashes, paste, unknown keys, mouse-less programs, wait_for", async () => {
  const p = await open("cat"); let id = await lock(p);
  let r = await ok("act", { lease: id, actions: [{ type: "text", text: "a b;" }, { type: "key", key: "Enter" }, { type: "text", text: "-l; 'x' $HOME 中文🚀 #{pane_id} \\\\ \"q\" ~" }, { type: "key", key: "return" }, { type: "key", key: ";" }] });
  assert.match(r.text, /a b;/); assert.match(r.text, /-l; 'x' \$HOME 中文🚀 #\{pane_id\} \\\\ "q" ~/); id = leaseOf(r.text);
  const k = await call("act", { lease: id, actions: [{ type: "key", key: "Foo" }] }); assert.ok(k.err); assert.match(k.text, /Unknown key/);
  const m = await call("act", { lease: id, actions: [{ type: "click", row: 1, col: 1 }] }); assert.ok(m.err); assert.match(m.text, /does not accept the mouse/); id = leaseOf(m.text);
  r = await ok("act", { lease: id, actions: [{ type: "text", text: "\nline1\nline2;\n" }] }); assert.match(r.text, /line2;/);
  await ok("close", { pane: p });
  const s = await open("sh"); r = await ok("act", { lease: await lock(s), actions: [{ type: "text", text: "sleep 1.5; echo DO''NE" }, { type: "key", key: "Enter" }], wait_for: "^DONE" });
  assert.match(r.text, /DONE/); assert.doesNotMatch(r.text, /did not happen/); await ok("close", { pane: s });
});

test("reports a colour change even when no text changed, and waits for text to go", async () => {
  const p = await open(`printf '\\033[31m●\\033[0m svc'; read x; printf '\\033[1;1H\\033[32m●\\033[0m svc\\033[3;1Hbusy'; sleep 1; printf '\\r\\033[K'; sleep 60`);
  const r = await ok("act", { lease: await lock(p), actions: [{ type: "key", key: "Enter" }], wait_gone: "busy" });
  const c = r.text; assert.match(c, /r1 c1-1 "●" red -> green/); await ok("close", { pane: p });
});

test("old leases stop working and a refreshing program still returns", async () => {
  const p = await open(`python3 ${here}menu.py --tick`); await sleep(400);
  const id = await lock(p); const r = await ok("act", { lease: id, actions: [{ type: "key", key: "Down" }], timeout_ms: 900 });
  assert.match(r.text, /reverse: "worker"/); assert.ok((await call("act", { lease: id, actions: [{ type: "key", key: "Down" }] })).err);
  await ok("close", { pane: p }); assert.ok((await call("capture", { pane: p })).err);
});

test("a new window has its size before the program starts", async () => {
  await ok("open", { command: "sleep 30", cols: 60, rows: 14 });
  for (const [cols, rows] of [[150, 40], [44, 9]]) {
    const p = await open(`python3 -c "import os;print(*os.get_terminal_size(),sep=chr(10))"; sleep 30`, { cols, rows }); const t = (await ok("read", { pane: p })).text;
    assert.match(t, new RegExp(`1 ${cols}\\n +2 ${rows}`)); await ok("close", { pane: p });
  }
});

test("works where sleep takes whole seconds only and stty is missing, as on OpenWrt", async () => {
  const fs = await import("node:fs"), os = await import("node:os"); const { Pair } = await import("../dist/pair.js"); const { LocalChannel } = await import("../dist/channel.js");
  const bin = fs.mkdtempSync(os.tmpdir() + "/tp-bin-"), old = process.env.PATH; const real = execFileSync("sh", ["-c", "command -v sleep"], { encoding: "utf8" }).trim();
  fs.writeFileSync(bin + "/sleep", `#!/bin/sh\ncase "$1" in *.*) echo "sleep: invalid number '$1'" >&2; exit 1;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(bin + "/stty", "#!/bin/sh\nexit 127\n", { mode: 0o755 });
  process.env.PATH = bin + ":" + old; const pair = new Pair(new LocalChannel(), SOCK + "min");
  try {
    const { pane, lease } = await pair.open({ command: "while read x; do /bin/sleep 0.12; echo \"got $x ⚠️終\"; done", cols: 60, rows: 10 });
    const r = await pair.act(lease.id, [{ type: "text", text: "hi" }, { type: "key", key: "Enter" }], { timeoutMs: 2000 });
    assert.ok(r.settled); assert.match(r.screen.rows.map((c) => c.map((x) => x.char).join("")).join("\n"), /got hi ⚠️終/); await pair.close(pane);
  } finally { process.env.PATH = old; await pair.stop(); fs.rmSync(bin, { recursive: true }); try { execFileSync("tmux", ["-L", SOCK + "min", "kill-server"], { stdio: "ignore" }); } catch {} }
});

// ---- found in review ----
const direct = async () => { const { Pair, keyName } = await import("../dist/pair.js"); const ch = await import("../dist/channel.js"); const channel = new ch.LocalChannel(); return { pair: new Pair(channel, SOCK), channel, keyName, ...ch }; };
const fails = async (p) => { try { await p; } catch (e) { return e.message; } assert.fail("should have failed"); };
const T = { timeoutMs: 800 };

test("one lease can't type twice, even in parallel", async () => {
  const p = await open("cat"); const lease = await lock(p);
  const r = await Promise.all(["AA", "BB"].map((text) => call("act", { lease, actions: [{ type: "text", text }] })));
  assert.equal(r.filter((x) => x.err).length, 1); assert.match(r.find((x) => x.err).text, /not valid any more/);
  assert.match(tm("capture-pane", "-p", "-t", p).trim(), /^(AA|BB)$/); await ok("close", { pane: p });
});

test("long text arrives whole, on one line or many", async () => {
  const fs = await import("node:fs"), f = `/tmp/pairlong${process.pid}`; const { pair } = await direct();
  for (const text of ["x".repeat(20000), "中".repeat(60000), "line\n".repeat(9000)]) {
    const { pane, lease } = await pair.open({ command: `stty raw -echo; echo ready; exec cat > ${f}`, cols: 60, rows: 8 });
    await pair.act(lease.id, [{ type: "text", text }], T); await sleep(300);
    assert.equal(fs.readFileSync(f, "utf8").replace(/\r/g, "\n"), text); await pair.close(pane);
  }
  fs.rmSync(f); await pair.stop();
});

test("refused input is never reported as sent", async () => {
  const { pair, channel } = await direct(); const { pane, lease } = await pair.open({ command: "cat", cols: 60, rows: 8 });
  const run = channel.run.bind(channel); channel.run = (s, ...a) => run(s.replace('"send-keys"', '"send-keyz"'), ...a);
  assert.match(await fails(pair.act(lease.id, [{ type: "text", text: "hi" }], T)), /tmux refused the input, so nothing was sent/);
  channel.run = run; await pair.close(pane); await pair.stop();
});

test("if looking fails after sending, it says that the input was sent", async () => {
  const { pair, channel, Unreachable } = await direct(); const { pane, lease } = await pair.open({ command: "cat", cols: 60, rows: 8 });
  const run = channel.run.bind(channel); channel.run = async (s, ...a) => { if (s.includes("-probe-")) throw new Unreachable("Could not connect to box."); return run(s, ...a); };
  assert.match(await fails(pair.act(lease.id, [{ type: "text", text: "龘🦖" }], T)), /^Everything was sent, but.*Do not repeat it/);
  channel.run = run; await pair.close(pane); await pair.stop();
});

test("input that closes the pane is a success", async () => {
  await open("cat"); tm("new-window", "-d", "-t", "pair:", "sh"); const p = tm("list-panes", "-s", "-t", "pair", "-F", "#{pane_id}").trim().split("\n").pop();
  const r = await ok("act", { lease: await lock(p), actions: [{ type: "text", text: "exit" }, { type: "key", key: "Enter" }] }); assert.match(r.text, /program has ended and its pane closed/);
});

test("key names never turn into typed text", async () => {
  const { pair, keyName } = await direct(); const { pane, lease } = await pair.open({ command: "stty raw -echo; exec cat -v", cols: 60, rows: 8 }); let l = lease;
  for (const key of ["Shift+a", "Alt+Shift+x", "Ctrl+c", "Shift+Up", "Shift+Tab"]) l = (await pair.act(l.id, [{ type: "key", key }], T)).lease;
  assert.equal(tm("capture-pane", "-p", "-t", pane).trim(), "A^[X^C^[[1;2A^[[Z");
  for (const bad of ["Shift+1", "Ctrl+Shift+a", "Enterr", "Hyper+x", ""]) assert.throws(() => keyName(bad), /can't send|Unknown key/, bad);
  await pair.close(pane); await pair.stop();
});

test("names and folders are taken literally, and odd titles don't hide panes", async () => {
  const fs = await import("node:fs"), dir = fs.mkdtempSync("/tmp/pair #S "); const p = await open("printf '\\033]2;==tmux-pair-screen==\\007'; pwd; cat", { name: "a#Sb", cwd: dir });
  assert.equal(tm("display", "-p", "-t", p, "#{window_name}").trim(), "a#Sb"); assert.match((await ok("read", { pane: p })).text, /\/tmp\/pair #S /);
  assert.equal((await ok("list")).text.split("\n").length, tm("list-panes", "-a").trim().split("\n").length); await ok("close", { pane: p }); fs.rmdirSync(dir);
});

test("a restarted tmux doesn't inherit old sizes", async () => {
  const { Pair } = await import("../dist/pair.js"); const { LocalChannel } = await import("../dist/channel.js"); const S2 = SOCK + "re", t2 = (...a) => execFileSync("tmux", ["-L", S2, ...a], { encoding: "utf8" });
  const pair = new Pair(new LocalChannel(), S2); const { pane } = await pair.open({ command: "cat", cols: 77, rows: 9 }); t2("kill-server"); await sleep(200);
  t2("new-session", "-d", "-x", "100", "-y", "30", "cat"); assert.equal(pane, "%0"); await pair.lock("%0"); assert.equal(t2("display", "-p", "-t", "%0", "#{pane_width}x#{pane_height}").trim(), "100x30"); await pair.stop(); t2("kill-server");
});

test("joined emoji keep their columns, however they were drawn", async () => {
  const { pair } = await direct(); const { findText } = await import("../dist/screen.js");
  for (const e of ["🏳️‍🌈", "❤️‍🔥", "1️⃣", "👨‍👩‍👧‍👦", "🏳️‍⚧️"]) for (const tail of ["ab%", "\\033[1;10H%", "\\033[1CA%"]) {
    const { pane } = await pair.open({ command: `printf '\\033[7m${e}\\033[0m${tail.replace("%", "%%")}'; sleep 60`, cols: 60, rows: 5 });
    const { screen } = await pair.look(pane); assert.equal(findText(screen, "%")[0].col + 1, +tm("display", "-p", "-t", pane, "#{cursor_x}"), e + JSON.stringify(tail));
    if (/🌈|🔥|1/.test(e)) assert.equal(screen.rows[0][0].char, e); await pair.close(pane);
  }
  await pair.stop();
});

test("joined emoji are drawn as one, and Han glyphs follow the region", async (t) => {
  const { createCanvas, GlobalFonts } = await import("@napi-rs/canvas"); const { drawEmoji } = await import("../dist/render.js"); const has = (f) => GlobalFonts.families.some((x) => x.family === f);
  if (!has("Noto Color Emoji")) return t.skip("needs Noto Color Emoji");
  const g = createCanvas(100, 40).getContext("2d"); g.font = '16px "Noto Color Emoji"';
  for (const e of ["🏳️‍🌈", "❤️‍🔥", "❤️‍🩹", "⛓️‍💥", "👩‍💻", "⚠️", "1️⃣"]) assert.ok(Math.abs(drawEmoji(g, e, 0, 0, 20, 20) - 1) < 0.1, e);
  if (!GlobalFonts.families.some((x) => /^Noto Sans CJK/.test(x.family))) return;
  const draw = (region) => execFileSync("node", ["--input-type=module", "-e", `import{render}from"${here}../dist/render.js";const style={fg:null,bg:null};process.stdout.write(render({cols:4,rows:[[..."骨直"].map((char,i)=>({col:i*2,width:2,char,style}))]},{ruler:false}).toString("base64"))`], { env: { ...process.env, TMUX_PAIR_CJK: region }, encoding: "utf8" });
  assert.equal(new Set(["tc", "sc", "jp"].map(draw)).size, 3);
});
