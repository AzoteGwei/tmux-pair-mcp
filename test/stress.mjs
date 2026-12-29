// People join, leave and resize all the time while clicks are sent; the app records what each click really hit.
import { spawn, execFileSync } from "node:child_process"; import fs from "node:fs";
import { Pair } from "../dist/pair.js"; import { LocalChannel, SshChannel } from "../dist/channel.js"; import { findText } from "../dist/screen.js";
const HERE = new URL(".", import.meta.url).pathname, SOCK = "pairstress", LOG = "/tmp/stress.log", secs = +(process.argv[2] ?? 60); fs.writeFileSync(LOG, ""); try { execFileSync("tmux", ["-L", SOCK, "kill-server"], { stdio: "ignore" }); } catch {}
const pair = new Pair(process.env.TP_HOST ? new SshChannel(process.env.TP_HOST, process.env.TP_SSH_CONFIG) : new LocalChannel(), SOCK), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), rnd = (n) => Math.floor(Math.random() * n);
const { pane } = await pair.open({ command: `python3 ${HERE}reflow.py ${LOG}`, cols: 120, rows: 36 });
let stop = false, people = 0, resizes = 0; const sizes = [[80, 24], [60, 18], [132, 43], [200, 55], [100, 30], [40, 15]];
const person = async () => { while (!stop) { const [c, r] = sizes[rnd(6)]; const p = spawn("python3", [HERE + "human.py", SOCK, c, r], { stdio: ["pipe", "pipe", "ignore"] }); people++; await new Promise((r) => p.stdout.once("data", r));
  for (let i = rnd(4); i >= 0 && !stop; i--) { await sleep(100 + rnd(1200)); p.stdin.write(`size ${sizes[rnd(6)].join(" ")}\n`); resizes++; } await sleep(rnd(1500)); p.kill(); await sleep(rnd(1200)); } };
const ps = [person(), person()];
const res = { hit: 0, wrong: [], missing: 0, late: 0, refused: {}, other: {} }; const lines = () => fs.readFileSync(LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const end = Date.now() + secs * 1000; let tries = 0;
while (Date.now() < end) { try {
    const l = await pair.lock(pane); if (rnd(2)) await sleep(rnd(500));
    const vis = [...Array(40).keys()].map((i) => [i, findText(l.screen, i % 5 ? `item${String(i).padStart(2, "0")}` : `i${String(i).padStart(2, "0")}中`)[0]]).filter((x) => x[1]); if (!vis.length) continue;
    const [i, h] = vis[rnd(vis.length)], byText = rnd(2), before = lines().length; tries++;
    const text = i % 5 ? `item${String(i).padStart(2, "0")}` : `i${String(i).padStart(2, "0")}中`;
    let err = null, warned = false; try { const r = await pair.act(l.id, [byText ? { type: "click", text } : { type: "click", row: h.row + 1, col: h.col + 2 }], { timeoutMs: 600 }); warned = r.state.cols !== l.state.cols || r.state.height !== l.state.height; } catch (e) { err = e; }
    await sleep(120); const got = lines().slice(before);
    if (err) { const k = err.message.replace(/\d+x\d+|r\d+ c\d+|\(was.*?\)\.|".*?"/g, "…").slice(0, 70); res.refused[k] = (res.refused[k] ?? 0) + 1; if (got.length) res.late++; }
    else if (!got.length) res.missing++; else if (got[0][0] === i) res.hit++; else if (warned) res.warnedWrong = (res.warnedWrong ?? 0) + 1; else res.wrong.push({ want: i, got: JSON.stringify(got[0]), byText, lease: `${l.state.cols}x${l.state.height}`, at: [h.row + 1, h.col + 1] });
  } catch (e) { const k = e.message.slice(0, 70); res.other[k] = (res.other[k] ?? 0) + 1; await sleep(100); } }
stop = true; await Promise.all(ps); console.log({ tries, people, resizes, ...res, wrongCount: res.wrong.length, wrong: res.wrong.slice(0, 6) }); await pair.stop(); execFileSync("tmux", ["-L", SOCK, "kill-server"]); process.exit(0);
