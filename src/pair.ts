import { randomBytes } from "node:crypto";
import { NoAnswer, ToolError, Unreachable, octal, q, sleep, type Channel } from "./channel.js";
import { Tmux, cmd, literal } from "./tmux.js";
import { WidthProbe, rejoin } from "./width.js";
import { findText, highlighted, parse, rowText, slice, type Hit, type Screen } from "./screen.js";

export interface PaneState {
  pane: string; server: string; pid: string; cols: number; height: number; command: string; dead: boolean;
  mode: string; cursor: { row: number; col: number } | null; tty: string; title: string;
  mouse: boolean; sgrMouse: boolean; humans: number; humanActivity: number;
  /** The people looking at this pane, as tmux lists them. */
  clients: string;
}
export interface Lease { id: string; state: PaneState; screen: Screen }

export type Action =
  | { type: "text"; text: string }
  | { type: "key"; key: string; times?: number }
  | { type: "click"; text?: string; row?: number; col?: number; button?: "left" | "middle" | "right"; double?: boolean }
  | { type: "scroll"; direction: "up" | "down"; row: number; col: number; amount?: number }
  | { type: "drag"; from: { row: number; col: number }; to: { row: number; col: number } };

class NoPane extends ToolError {}
/** The pane changed between the last check and the send. Nothing was sent. */
class Stale extends ToolError {}

/** An action was not possible, but the lease was fine. Carries a fresh look at the pane. */
export class Refused extends ToolError {
  constructor(message: string, readonly before: Screen, readonly lease: Lease) { super(message); }
}

const SESSION = "pair";
// Separates state from screen text. tmux escapes control characters here, so it must be printable.
const SPLIT = "==tmux-pair-screen==";
const LEASE_MS = 5 * 60_000;
const FIELDS = ["pane_id", "pid", "pane_width", "pane_height", "pane_current_command", "pane_dead", "pane_mode", "cursor_x", "cursor_y",
  "cursor_flag", "pane_tty", "mouse_any_flag", "mouse_sgr_flag", "pane_pid", "pane_title"];
const META = FIELDS.map((f) => `#{${f}}`).join("\t");
const CLIENTS = "#{pane_id}\t#{client_activity}\t#{client_readonly}\t#{client_name}";

/** g: state and screen of a pane in one tmux call, so they describe the same moment.
 *  w: waits until that stops changing. $1 equal looks in a row, $2 looks at least, $3 at most.
 *  Prints 1 or 0 for settled or not, then the last look. */
const LOOK = (pane: string) => `g() { ${cmd(["display", "-p", "-t", pane, META, ";", "list-clients", "-F", CLIENTS, ";", "display", "-p", SPLIT, ";", "capture-pane", "-e", "-p", "-N", "-t", pane])}; }
w() {
  l=; c=0; n=0; s=0
  while :; do
    o=$(g) || return 1
    n=$((n + 1))
    if [ "$o" = "$l" ]; then c=$((c + 1)); else l=$o; c=0; fi
    if [ $c -ge $1 ] && [ $n -ge $2 ]; then s=1; break; fi
    [ $n -ge $3 ] && break
    nap 0.04
  done
  echo $s; printf '%s\n' "$o"
}
`;
const STEP_MS = 45;
const wait = (ms: number) => `w 4 6 ${Math.max(6, Math.ceil(ms / STEP_MS))}`;
/** Time for a script that waits on purpose, on top of the normal limit. */
const patience = (ms: number) => 5000 + ms * 2;

const ALIAS: Record<string, string> = {
  enter: "Enter", return: "Enter", esc: "Escape", escape: "Escape", tab: "Tab", "shift+tab": "BTab", backtab: "BTab", btab: "BTab",
  space: "Space", backspace: "BSpace", bspace: "BSpace", delete: "DC", del: "DC", dc: "DC", insert: "IC", ic: "IC", up: "Up", down: "Down", left: "Left",
  right: "Right", arrowup: "Up", arrowdown: "Down", arrowleft: "Left", arrowright: "Right", home: "Home", end: "End",
  pageup: "PPage", pgup: "PPage", ppage: "PPage", pagedown: "NPage", pgdn: "NPage", npage: "NPage",
};
/** tmux types an unknown key name as plain text, so names are checked here first. */
export function keyName(input: string): string {
  const direct = ALIAS[input.toLowerCase()];
  if (direct) return direct;
  const parts = input.length > 1 ? input.split(/[+-](?=.)/) : [input];
  const base = parts.pop()!;
  const mods = parts.map((m) => ({ c: "C", ctrl: "C", control: "C", m: "M", alt: "M", meta: "M", option: "M", s: "S", shift: "S" })[m.toLowerCase()]);
  const key = ALIAS[base.toLowerCase()] ?? (/^f([1-9]|1[0-2])$/i.test(base) ? base.toUpperCase() : [...base].length === 1 ? base : null);
  if (!key || mods.includes(undefined))
    throw new ToolError(`Unknown key "${input}". Use one character, or names such as Enter, Escape, Tab, Up, PageDown, F5, Ctrl+C, Alt+x, Shift+Tab. Use a text action to type words.`);
  // tmux types names such as S-a as plain text, and a terminal has no Ctrl+Shift+letter.
  if (mods.includes("S") && [...key].length === 1) {
    if (mods.includes("C") || key.toUpperCase() === key.toLowerCase()) throw new ToolError(`A terminal can't send "${input}". Give the character itself, such as ! instead of Shift+1.`);
    return [...mods.filter((m) => m !== "S"), key.toUpperCase()].join("-");
  }
  return [...mods, mods.includes("C") && key.length === 1 ? key.toLowerCase() : key].join("-");
}

export class Pair {
  readonly tmux: Tmux;
  readonly widths: WidthProbe;
  private leases = new Map<string, Lease>();
  private timers = new Map<string, NodeJS.Timeout>();
  /** Sizes asked for in open, restored once nobody is attached. A restarted tmux reuses pane ids,
   *  so the size belongs to a pane of one tmux process. */
  private wanted = new Map<string, { cols: number; rows: number; server: string }>();

  constructor(readonly channel: Channel, readonly socket: string) {
    this.tmux = new Tmux(channel, socket);
    this.widths = new WidthProbe(this.tmux);
  }

  get joinCommand() {
    const attach = `tmux -L ${this.socket} attach`;
    return this.channel.host ? `ssh -t ${this.channel.host} ${attach}` : attach;
  }

  async stop() {
    for (const t of this.timers.values()) clearTimeout(t);
    const panes = [...this.leases.values()].map((l) => l.state.pane);
    const unmark = async () => { if (panes.length) await this.tmux.script(panes.map((p) => cmd(["set", "-p", "-u", "-t", p, "@agent"])).join("\n"), 1500).catch(() => {}); };
    await Promise.race([unmark(), sleep(2000)]); // don't hang on a dead connection
    await this.channel.close();
  }

  // ---- panes -------------------------------------------------------------

  /** Opens a pane. Without a lease, the program has already ended. */
  async open(o: { command?: string; name?: string; cwd?: string; cols: number; rows: number }): Promise<{ pane: string; lease: Lease | null }> {
    const plain = (x: string) => x.replace(/#/g, "##"); // tmux expands #{...} in these two
    const name = o.name ?? o.command?.split(/\s/)[0]?.split("/").pop() ?? "shell";
    const common = [...(o.cwd ? ["-c", plain(o.cwd)] : []), "-e", "COLORTERM=truecolor", "-n", plain(name), "-P", "-F", "#{pane_id}", ...(o.command ? [literal(o.command)] : [])];
    const mark = "#{?@agent,#[reverse] agent is using this pane #[default] ,}";
    const script = `if ${cmd(["has-session", "-t", `=${SESSION}`])} 2>/dev/null; then
  # The size has to be right before the program starts: some never look at it again.
  ${cmd(["set", "-t", SESSION, "default-size", `${o.cols}x${o.rows}`])}
  p=$(${cmd(["new-window", "-d", "-t", `=${SESSION}:`, ...common])}) || return 1
else
  p=$(${cmd(["new-session", "-d", "-s", SESSION, "-x", String(o.cols), "-y", String(o.rows), ...common])}) || return 1
  t set -t ${SESSION} status-right ${q(mark)}"$(t show -gv status-right </dev/null)" </dev/null
fi
# Keep the last screen when a program exits, so its final output can still be read.
t set -w -t "$p" remain-on-exit on </dev/null 2>/dev/null
echo "$p $(t display -p '#{pid}' </dev/null)"`;
    let out: string;
    try { out = await this.tmux.script(script); }
    catch (e) { throw e instanceof NoAnswer ? new ToolError(`${e.message} The program may have been started anyway: call list before you try again.`) : e; }
    const [pane = "", server = ""] = out.trim().split(" ");
    if (!server) throw new ToolError("The program ended as soon as it started.");
    this.wanted.set(pane, { cols: o.cols, rows: o.rows, server });
    const { state } = await this.steady(pane, wait(1500), 1500);
    return { pane, lease: state.dead ? null : await this.lock(pane) };
  }

  /** A window keeps the size of the last person who left. Undo that when nobody is attached. */
  private restoreSize(pane: string): string {
    const w = this.wanted.get(pane);
    if (!w) return "";
    return `if [ -z "$(${cmd(["list-clients", "-t", pane])} 2>/dev/null)" ]; then
  case "$(${cmd(["display", "-p", "-t", pane, "#{pid} #{window_panes} #{pane_width}x#{pane_height}"])})" in
    "${w.server} 1 ${w.cols}x${w.rows}") ;;
    "${w.server} 1 "*) ${cmd(["resize-window", "-t", pane, "-x", String(w.cols), "-y", String(w.rows)])}; ${cmd(["set", "-w", "-u", "-t", pane, "window-size"])}; nap 0.05 ;;
  esac
fi
`;
  }

  async list(): Promise<PaneState[]> {
    const out = await this.reading(() => this.tmux.script(`${cmd(["list-panes", "-a", "-F", META])} 2>/dev/null\necho ${q(SPLIT)}\n${cmd(["list-clients", "-F", CLIENTS])} 2>/dev/null\ntrue`));
    const cut = out.startsWith(SPLIT) ? 0 : out.indexOf(`\n${SPLIT}\n`) + 1;
    return out.slice(0, cut).split("\n").filter(Boolean).map((l) => this.toState(l, out.slice(cut + SPLIT.length + 1)));
  }

  async close(pane: string) {
    paneId(pane);
    try { await this.tmux.run(["kill-pane", "-t", pane]); } catch (e) { throw this.missing(pane, e); }
    this.dropPane(pane);
    this.wanted.delete(pane);
  }

  // ---- looking -----------------------------------------------------------

  /** Looking again does no harm, so reads are tried twice. Never use this for something that sends input. */
  private async reading<T>(f: () => Promise<T>): Promise<T> {
    try { return await f(); }
    catch (e) { if (e instanceof NoAnswer) return f(); throw e; }
  }

  private toState(line: string, list: string): PaneState {
    const f = line.split("\t");
    const [id, server, w, h, command, dead, mode, cx, cy, cursorOn, tty, any, sgr, pid] = f as string[];
    const clients = list.split("\n").filter((l) => l.startsWith(id + "\t"));
    const seen = clients.map((l) => l.split("\t")).filter((c) => c[2] === "0");
    return {
      pane: id!, server: server!, pid: pid!, cols: +w!, height: +h!, command: command!, dead: dead === "1", mode: mode!, tty: tty!, title: f.slice(14).join("\t"),
      cursor: cursorOn === "1" && !mode ? { row: +cy!, col: Math.min(+cx!, +w! - 1) } : null,
      mouse: any === "1", sgrMouse: sgr === "1",
      humans: seen.length, humanActivity: Math.max(0, ...seen.map((c) => +c[1]!)), clients: clients.join("\n"),
    };
  }

  private async read(pane: string, out: string): Promise<Look> {
    const nl = out.indexOf("\n"), cut = out.indexOf(`\n${SPLIT}\n`, nl);
    const line = out.slice(0, nl);
    if (cut < 0 || !line.startsWith(pane + "\t")) throw this.missing(pane);
    const state = this.toState(line, out.slice(nl + 1, cut)), raw = rejoin(out.slice(cut + SPLIT.length + 2));
    await this.reading(() => this.widths.learn(raw));
    return { state, screen: parse(raw, state.cols, state.height, this.widths) };
  }

  private missing(pane: string, e?: unknown) {
    return e instanceof Error && !/can't find|no server running|error connecting|no current/.test(e.message) ? e
      : new NoPane(`Pane ${pane} does not exist on socket "${this.socket}"${this.channel.host ? ` on ${this.channel.host}` : ""}. Call list to see the panes.`);
  }

  async look(pane: string): Promise<Look> {
    paneId(pane);
    let out: string;
    try { out = await this.reading(() => this.tmux.script(LOOK(pane) + "g")); } catch (e) { throw this.missing(pane, e); }
    return this.read(pane, out);
  }

  /** Looks once the screen has stopped changing, or after the given time. */
  private async steady(pane: string, script: string, ms: number): Promise<Look & { settled: boolean }> {
    paneId(pane);
    let out: string;
    try { out = await this.reading(() => this.tmux.script(LOOK(pane) + this.restoreSize(pane) + script, patience(ms))); } catch (e) { throw this.missing(pane, e); }
    return { settled: out[0] === "1", ...(await this.read(pane, out.slice(2))) };
  }

  async history(pane: string, lines: number): Promise<string> {
    paneId(pane);
    try { return await this.reading(() => this.tmux.run(["capture-pane", "-p", "-J", "-S", `-${lines}`, "-t", pane])); } catch (e) { throw this.missing(pane, e); }
  }

  // ---- leases ------------------------------------------------------------

  async lock(pane: string): Promise<Lease> {
    // After a resize, a busy program can show its old layout for a while. A click would then land on
    // whatever the new layout has there. So a size that is new since the last lease gets a longer wait.
    const { state, screen } = await this.steady(pane, `${cmd(["set", "-p", "-t", pane, "@agent", "1"])} 2>/dev/null
z=$(${cmd(["display", "-p", "-t", pane, "#{pane_width}x#{pane_height}"])})
if [ "$z" = "$(${cmd(["show", "-pqv", "-t", pane, "@agent-size"])} 2>/dev/null)" ]; then w 2 3 9
else t set -p -t ${pane} @agent-size "$z" </dev/null 2>/dev/null; w 9 10 28; fi`, 1300);
    const no = (m: string) => { this.unmark(pane); return new ToolError(m); };
    if (state.dead) throw no(`The program in ${pane} has ended. Use capture or read to see its last screen, and close to remove it.`);
    if (state.mode) throw no(`A person is scrolling back in ${pane} (${state.mode}). Keys would go to tmux, not to the program. Wait, then try again.`);
    return this.grant(state, screen);
  }

  /** A lease for a screen that was just read. The pane is already marked as in use. */
  private grant(state: PaneState, screen: Screen): Lease {
    this.dropPane(state.pane, true);
    const id = "L" + randomBytes(4).toString("hex");
    const lease: Lease = { id, state, screen };
    this.leases.set(id, lease);
    this.timers.set(id, setTimeout(() => this.release(id), LEASE_MS).unref());
    return lease;
  }

  private unmark(pane: string) { void this.tmux.tryRun(["set", "-p", "-u", "-t", pane, "@agent"]); }

  release(id: string, keepMark = false) {
    const l = this.leases.get(id);
    if (!l) return;
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    this.leases.delete(id);
    if (!keepMark) this.unmark(l.state.pane);
  }
  private dropPane(pane: string, keepMark = false) { for (const l of [...this.leases.values()]) if (l.state.pane === pane) this.release(l.id, keepMark); }

  lease(id: string): Lease {
    const l = this.leases.get(id);
    if (!l) throw new ToolError(`Lease ${id} is not valid any more. Call capture_lock again.`);
    return l;
  }

  /** Why the lease no longer describes the pane, or null. */
  private stale(l: Lease, now: PaneState): string | null {
    if (now.server !== l.state.server) return "the tmux server was restarted";
    if (now.dead) return "the program has ended";
    if (now.mode) return `a person is scrolling back (${now.mode})`;
    if (now.cols !== l.state.cols || now.height !== l.state.height) return `the terminal was resized from ${l.state.cols}x${l.state.height} to ${now.cols}x${now.height}${now.humans > l.state.humans ? " because a person joined" : ""}`;
    if (now.humanActivity > l.state.humanActivity) return now.humans > l.state.humans ? "a person joined" : "a person typed in this pane";
    if (now.command !== l.state.command) return `the running program changed from ${l.state.command} to ${now.command}`;
    return null;
  }

  // ---- acting ------------------------------------------------------------

  async act(id: string, actions: Action[], o: { waitFor?: string; waitGone?: string; timeoutMs: number; expect?: string; expectSelected?: string }) {
    const lease = this.lease(id);
    const pane = lease.state.pane;
    const steps = actions.map((a) => (a.type === "key" ? { ...a, key: keyName(a.key) } : a));
    const appear = o.waitFor === undefined ? undefined : toRegex(o.waitFor);
    const gone = o.waitGone === undefined ? undefined : toRegex(o.waitGone);
    // One lease, one act: two calls at the same time must not both type.
    this.release(id, true);
    try { return await this.perform(lease, steps, { ...o, appear, gone }); }
    catch (e) { if (!(e instanceof Refused)) this.unmark(pane); throw e; }
  }

  private async perform(lease: Lease, steps: Action[], o: { appear?: RegExp; gone?: RegExp; timeoutMs: number; expect?: string; expectSelected?: string }) {
    const pane = lease.state.pane, total = steps.length, trim = (e: Error) => e.message.replace(/\.$/, "");
    const stop = (done: number, why: string) => new ToolError(`${done ? `Stopped after ${done} of ${total} actions` : "Nothing was sent"}: ${why}. Call capture_lock to look again.`);
    const ended = (screen: Screen) => ({ asked: lease.state, before, screen, state: { ...lease.state, dead: true }, lease: null, settled: true, closed: true });
    let now: Look & { settled: boolean };
    try { now = { ...(await this.look(pane)), settled: true }; }
    catch (e) { throw e instanceof ToolError ? stop(0, trim(e)) : e; }
    const before = now.screen;
    for (const [i, a] of steps.entries()) {
      const why = this.stale(lease, now.state);
      if (why) throw stop(i, why);
      if (!i && o.expect && !now.screen.rows.some((_, r) => rowText(now.screen, r).includes(o.expect!))) throw stop(0, `the screen no longer shows ${JSON.stringify(o.expect)}`);
      if (!i && o.expectSelected && !highlighted(now.screen, o.expectSelected)) throw stop(0, `${JSON.stringify(o.expectSelected)} is not highlighted`);
      const last = i === total - 1;
      let out: string;
      try { out = await this.send(a, lease, now, last && !o.appear && !o.gone ? o.timeoutMs : 600); }
      catch (e) {
        if (e instanceof NoAnswer) throw new ToolError(`${e.message} This happened during action ${i + 1} of ${total}, so it may or may not have arrived. Do not repeat it blindly: call capture_lock and check.`);
        if (e instanceof Unreachable || e instanceof Stale) throw stop(i, trim(e));
        if (!(e instanceof ToolError)) throw e;
        const l = await this.lock(pane).catch(() => null);
        if (!l) throw i ? stop(i, trim(e)) : e;
        throw new Refused(`${i ? `Stopped after ${i} of ${total} actions. ` : ""}${e.message}`, lease.screen, l);
      }
      // From here on this action has been sent, and no error may say otherwise.
      if (out.startsWith("GONE")) {
        if (last) return ended(before);
        throw new ToolError(`Stopped after ${i + 1} of ${total} actions: the program ended and its pane closed.`);
      }
      now = await this.sent(i + 1, total, async () => ({ settled: out[0] === "1", ...(await this.read(pane, out.slice(2))) }));
    }
    try { if (o.appear || o.gone) now = await this.sent(total, total, () => this.waitFor(pane, now, o.appear, o.gone, o.timeoutMs)); }
    catch (e) { if (e instanceof NoPane) return ended(now.screen); throw e; }
    let next: Lease | null = null;
    if (now.state.dead || now.state.mode) this.unmark(pane);
    else if (now.state.cols === lease.state.cols && now.state.height === lease.state.height) next = this.grant(now.state, now.screen);
    else next = await this.lock(pane).catch(() => null); // resized meanwhile: look again properly
    return { asked: lease.state, before, screen: next?.screen ?? now.screen, state: next?.state ?? now.state, lease: next, settled: now.settled, closed: false };
  }

  /** Looking failed after input was sent: say so, or the agent would send it again. */
  private async sent<T>(done: number, total: number, look: () => Promise<T>): Promise<T> {
    try { return await look(); }
    catch (e) {
      if (!(e instanceof NoAnswer || e instanceof Unreachable)) throw e;
      throw new ToolError(`${done === total ? "Everything was sent" : `${done} of ${total} actions were sent`}, but then the screen could not be read: ${e.message} Do not repeat it: call capture_lock and check.`);
    }
  }

  /** Checks, sends and waits in one script on the machine itself. However slow the network is,
   *  only a few milliseconds pass between the last check and the input. Returns what the script saw
   *  afterwards. If this throws a plain ToolError or Stale, nothing was sent. */
  private async send(a: Action, lease: Lease, now: Look, settleMs: number): Promise<string> {
    const pane = lease.state.pane;
    let extraMs = 0;
    let script = LOOK(pane) + `[ "$(${cmd(["list-clients", "-F", CLIENTS])} | grep ${q(`^${pane}\t`)})" = ${q(now.state.clients)} ] || { echo PERSON; return; }\n`;
    const buffer = () => `pair-${randomBytes(4).toString("hex")}`;
    const load = (buf: string, data: Buffer) => `printf ${octal(data)} | t load-buffer -b ${buf} -\n`;
    const paste = (buf: string, flag: string) => ["paste-buffer", flag, "-d", "-b", buf, "-t", pane];
    if (a.type === "text" || a.type === "key") {
      if (!(a.type === "key" && /^(C-[cd]|Escape)$/.test(a.key))) {
        if (looksLikePassword(now)) throw new ToolError(PASSWORD);
        // A terminal that reads whole lines without echoing them is asking for a password.
        script += `s=" $( { stty -a -F ${q(now.state.tty)} || stty -a -f ${q(now.state.tty)}; } 2>/dev/null </dev/null | tr ';\\n' '  ') "
case "$s" in *" icanon "*) case "$s" in *" -echo "*) echo PASSWORD; return ;; esac ;; esac\n`;
      }
      // tmux takes no more than about 16 KB in one command, so long text goes through a buffer too.
      if (a.type === "text" && (/[\n\r]/.test(a.text) || Buffer.byteLength(a.text) > 4000)) {
        const buf = buffer();
        script += load(buf, Buffer.from(a.text)) + this.guarded(now.state, paste(buf, "-p"), buf);
      } else if (a.type === "text") script += a.text ? this.guarded(now.state, ["send-keys", "-t", pane, "-l", "--", a.text]) : "";
      else script += this.guarded(now.state, ["send-keys", "-t", pane, "-N", String(a.times ?? 1), "--", a.key]);
    } else {
      if (!now.state.mouse) throw new ToolError(`${now.state.command} does not accept the mouse right now. Use keys instead.`);
      const { events, row, near } = this.mouse(a, lease, now);
      const flag = await this.rawPaste().catch((e: Error) => { throw new Unreachable(e.message); }); // nothing was sent yet
      if (near) script += `case "$(${cmd(["capture-pane", "-p", "-N", "-t", pane, "-S", String(row - 1), "-E", String(row - 1)])})" in *${q(near)}*) ;; *) echo MOVED; return ;; esac\n`;
      // Only the first event is guarded: once a button is down, its release must follow, or it stays
      // held. Real mice leave a gap between them, and some programs miss events that arrive at once.
      extraMs = events.length * 100;
      events.forEach((e, i) => {
        const buf = buffer();
        script += (i ? "nap 0.015\n" : "") + load(buf, e) + (i ? cmd(paste(buf, flag)) + "\n" : this.guarded(now.state, paste(buf, flag), buf));
      });
    }
    const out = await this.tmux.script(`${script}echo SENT\n${wait(settleMs)} 2>/dev/null || echo GONE`, patience(settleMs + extraMs));
    const nl = out.indexOf("\n"), word = out.slice(0, nl).split(" ")[0];
    if (word === "SENT") return out.slice(nl + 1);
    if (word === "PASSWORD") throw new ToolError(PASSWORD);
    if (word === "PERSON") throw new Stale("a person joined, left or typed at that moment");
    if (word === "CHANGED") throw new Stale("the terminal was resized or scrolled back at that moment");
    if (word === "MOVED") throw new ToolError("Nothing was clicked: the target moved at that moment.");
    throw new ToolError(`tmux refused the input, so nothing was sent: ${out.replace(/^FAILED /, "").trim() || "no reason given"}`);
  }

  /** Newer tmux makes control characters in buffers visible instead of sending them, unless told
   *  not to with -S. Older tmux doesn't know -S. */
  private rawPaste(): Promise<string> {
    return (this.raw ??= this.reading(() => this.tmux.run(["list-commands", "paste-buffer"])).then((u) => (/\[-\w*S\w*\]/.test(u) ? "-rS" : "-r"), (e) => { this.raw = null; throw e; }));
  }
  private raw: Promise<string> | null = null;

  /** Sends only if the pane still has the size, program and mode that were just checked. tmux
   *  decides and sends in one step, so a person can't resize or scroll back in between. It has to
   *  answer SENT: silence can also mean that the command failed. */
  private guarded(seen: PaneState, command: string[], buf?: string): string {
    const same = `#{&&:#{&&:#{==:#{pane_width}x#{pane_height},${seen.cols}x${seen.height}},#{==:#{pane_in_mode},0}},#{==:#{pane_pid},${seen.pid}}}`;
    const quote = (x: string) => `"${x.replace(/[\\"$]/g, "\\$&").replace(/^~/, "\\~")}"`;
    const drop = buf ? `t delete-buffer -b ${buf} </dev/null 2>/dev/null; ` : "";
    return `x=$(${cmd(["if-shell", "-F", "-t", seen.pane, same, `${command.map(quote).join(" ")} ; display-message -p SENT`, "display-message -p CHANGED"])} 2>&1)
case "$x" in SENT) ;; CHANGED) ${drop}echo CHANGED; return ;; *) ${drop}echo "FAILED $x"; return ;; esac\n`;
  }

  private mouse(a: Exclude<Action, { type: "text" | "key" }>, lease: Lease, now: Look): { events: Buffer[]; row: number; near: string } {
    // Text around the target, checked once more right before the click. Rows can't be compared as a
    // whole, because numbers elsewhere in them may change all the time.
    const target = (events: Buffer[], row: number, col: number) => {
      const cells = now.screen.rows[row - 1]!.filter((c) => c.col + c.width > col - 6 && c.col < col + 5);
      return { events, row, near: cells.some((c) => this.widths.get(c.char).pad) ? "" : cells.map((c) => c.char).join("").trim() };
    };
    const at = (row: number, col: number) => {
      if (row < 1 || col < 1 || row > now.state.height || col > now.state.cols) throw new ToolError(`r${row} c${col} is outside the ${now.state.cols}x${now.state.height} screen.`);
    };
    const same = (row: number, col: number) => {
      const from = col - 6, to = col + 5;
      const was = slice(lease.screen, row - 1, from, to), is = slice(now.screen, row - 1, from, to);
      if (was !== is) throw new ToolError(`Nothing was clicked: the screen changed at r${row} c${col} (was ${JSON.stringify(was.trim())}, now ${JSON.stringify(is.trim())}). Clicking by text is safer here.`);
    };
    const ev = (code: number, row: number, col: number, up = false) => {
      if (now.state.sgrMouse) return Buffer.from(`\x1b[<${code};${col};${row}${up ? "m" : "M"}`);
      if (row > 223 || col > 223) throw new ToolError("This program uses the old mouse protocol, which only reaches row and column 223.");
      return Buffer.concat([Buffer.from("\x1b[M"), Buffer.from([32 + (up ? 3 : code), 32 + col, 32 + row])]);
    };
    if (a.type === "scroll") {
      at(a.row, a.col);
      return { events: Array(a.amount ?? 3).fill(ev(a.direction === "up" ? 64 : 65, a.row, a.col)), row: a.row, near: "" };
    }
    if (a.type === "drag") {
      at(a.from.row, a.from.col); at(a.to.row, a.to.col); same(a.from.row, a.from.col);
      return target([ev(0, a.from.row, a.from.col), ev(32, a.to.row, a.to.col), ev(0, a.to.row, a.to.col, true)], a.from.row, a.from.col);
    }
    let row: number, col: number;
    if (a.text !== undefined) {
      let hits: Hit[] = findText(now.screen, a.text);
      if (a.row !== undefined) hits = hits.filter((h) => h.row === a.row! - 1);
      if (!hits.length) throw new ToolError(`Nothing was clicked: ${JSON.stringify(a.text)} is not on the screen${a.row !== undefined ? ` in row ${a.row}` : ""}.`);
      if (hits.length > 1) throw new ToolError(`Nothing was clicked: ${JSON.stringify(a.text)} appears ${hits.length} times, at ${hits.slice(0, 8).map((h) => `r${h.row + 1} c${h.col + 1}`).join(", ")}. Add row, or use longer text.`);
      row = hits[0]!.row + 1; col = hits[0]!.col + 1 + Math.floor((hits[0]!.width - 1) / 2);
    } else if (a.row !== undefined && a.col !== undefined) {
      row = a.row; col = a.col; at(row, col); same(row, col);
    } else throw new ToolError("A click needs either text, or row and col.");
    const code = { left: 0, middle: 1, right: 2 }[a.button ?? "left"];
    const once = [ev(code, row, col), ev(code, row, col, true)];
    return target(a.double ? [...once, ...once] : once, row, col);
  }

  private async waitFor(pane: string, now: Look, appear: RegExp | undefined, gone: RegExp | undefined, timeoutMs: number): Promise<Look & { settled: boolean }> {
    const start = Date.now();
    for (;;) {
      const has = (re: RegExp) => now.screen.rows.some((_, r) => re.test(rowText(now.screen, r)));
      if ((!appear || has(appear)) && (!gone || !has(gone))) return { ...(await this.steady(pane, wait(500), 500)), settled: true };
      if (now.state.dead || Date.now() - start > timeoutMs) return { ...now, settled: false };
      await sleep(80);
      now = await this.look(pane);
    }
  }
}

interface Look { state: PaneState; screen: Screen }
const PASSWORD = "This pane is asking for a password, so nothing was typed. Ask the person to type it, or press Ctrl+C to cancel.";

function paneId(pane: string) {
  if (!/^%\d+$/.test(pane)) throw new ToolError(`"${pane}" is not a pane id. Pane ids look like %3; call list to see them.`);
}

export function toRegex(s: string): RegExp {
  try { return new RegExp(s); } catch (e) { throw new ToolError(`Invalid pattern: ${(e as Error).message}`); }
}

/** Catches prompts on the far side of ssh or mosh, where the terminal settings of this pane say nothing. */
function looksLikePassword({ state, screen }: Look): boolean {
  return !!state.cursor && /(password|passphrase|passcode|密碼|密码|口令|パスワード)[^:：]*[:：]$/i.test(rowText(screen, state.cursor.row));
}
