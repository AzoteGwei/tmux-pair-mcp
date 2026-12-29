// A slow network for tests: node proxy.mjs LISTEN TARGET DELAY_MS. SIGUSR2 cuts all connections; "freeze"/"thaw" on stdin holds data back.
import net from "node:net";
const [listen, target, delay] = process.argv.slice(2).map(Number); let frozen = false; const held = [], all = new Set();
const pass = (from, to) => { from.on("data", (d) => setTimeout(() => { const f = () => to.writable && to.write(d); frozen ? held.push(f) : f(); }, delay)); from.on("close", () => setTimeout(() => to.destroy(), delay)); from.on("error", () => {}); };
net.createServer((a) => { const b = net.connect(target, "127.0.0.1"); a.setNoDelay(); b.setNoDelay(); all.add(a).add(b); pass(a, b); pass(b, a); }).listen(listen, "127.0.0.1", () => console.log("ready"));
process.on("SIGUSR2", () => { for (const s of all) s.destroy(); all.clear(); });
process.stdin.on("data", (d) => { if (String(d).includes("freeze")) frozen = true; if (String(d).includes("thaw")) { frozen = false; held.splice(0).forEach((f) => f()); } });
