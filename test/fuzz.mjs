// Draws random rows the way real programs do and compares columns with tmux's own cursor.
import { execFileSync } from "node:child_process"; import { writeFileSync } from "node:fs";
import { Pair } from "../dist/pair.js"; import { LocalChannel } from "../dist/channel.js"; import { findText } from "../dist/screen.js";
const SOCK = `pairfuzz${process.pid}`, tm = (...a) => execFileSync("tmux", ["-u", "-L", SOCK, "-f", "/dev/null", ...a], { encoding: "utf8" });
let seed = +(process.argv[3] ?? 1); const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
const N = +(process.argv[2] ?? 200), parts = ["⚠️", "⚠️", "中文", "🚀", "ab", " ", "   ", "●", "👨‍👩‍👧", "✔️", "é", ...(process.argv.includes("--joined") ? ["🏳️‍🌈", "1️⃣", "🏳️‍⚧️", "👨‍👩‍👧‍👦", "👩‍💻", "❤️‍🔥", "🏴󠁧󠁢󠁥󠁮󠁧󠁿"] : [])];
const pair = new Pair(new LocalChannel(), SOCK), stat = {}; const bad = [];
for (const cols of [60, 97]) {
  tm("new-session", "-d", "-s", `f${cols}`, "-x", String(cols), "-y", "5", "stty raw -echo; exec sleep 999");
  const pane = tm("display", "-p", "-t", `f${cols}`, "#{pane_id}").trim(), tty = tm("display", "-p", "-t", pane, "#{pane_tty}").trim();
  await new Promise((r) => setTimeout(r, 200));
  for (let i = 0; i < N; i++) {
    let s = rnd(2) ? "\x1b[2J\x1b[1;1H" : "\x1b[1;1H\x1b[K", col = 0, signs = 0;
    for (let k = 0, n = 1 + rnd(6); k < n; k++) {
      const p = parts[rnd(parts.length)]; if (p.includes("\ufe0f")) signs++;
      s += rnd(4) ? p : `\x1b[7m${p}\x1b[0m`; if (!rnd(3)) s += `\x1b[${1 + rnd(8)}C`;
    }
    const tag = String.fromCharCode(65 + (i % 26)); writeFileSync(tty, s + tag + "%");
    let x = 0; for (let t = 0; t < 50; t++) { const o = tm("capture-pane", "-p", "-t", pane); if (o.split("\n")[0].includes(tag + "%")) { x = +tm("display", "-p", "-t", pane, "#{cursor_x}"); break; } }
    const { screen } = await pair.look(pane), got = findText(screen, "%")[0]?.col, key = `signs=${signs}`;
    (stat[key] ??= [0, 0])[1]++; if (got === x - 1) stat[key][0]++; else bad.push([cols, x - 1, got, JSON.stringify(s)]);
  }
}
console.log("correct/total", stat); console.log(bad.slice(0, 4).map((b) => b.join(" ")).join("\n")); await pair.stop(); tm("kill-server");
process.exitCode = bad.length ? 1 : 0;
