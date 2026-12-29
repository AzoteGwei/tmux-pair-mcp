import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export class ToolError extends Error {}
/** The other side did not answer. If the script sent input, nobody knows whether it arrived. */
export class NoAnswer extends ToolError {}
/** The connection could not be made, so nothing was run. */
export class Unreachable extends ToolError {}

export const TIMEOUT_MS = 5000;
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Quotes a string for sh. */
export const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** Bytes as a printf format, for data that is not valid text. */
export const octal = (b: Buffer) => `'${[...b].map((x) => "\\" + x.toString(8).padStart(3, "0")).join("")}'`;

/** Defines nap: a short pause. POSIX only promises whole seconds for sleep, and the BusyBox in
 *  OpenWrt rejects fractions. tmux can wait too, and it is always there. $t is the tmux to ask. */
export const NAP = (t: string) => `nap() { sleep "$1" 2>/dev/null || ${t} run-shell -d "$1" </dev/null >/dev/null 2>&1 || sleep 1; }\n`;

/** A machine that can run sh scripts. Everything the server does goes through one of these.
 *  A whole step is one script, so it costs one round trip, and what it checks can't get old
 *  on the way back and forth. */
export interface Channel {
  /** null for this machine */
  readonly host: string | null;
  run(script: string, timeoutMs?: number): Promise<string>;
  close(): Promise<void>;
}

// Scripts must be plain POSIX sh, as in dash or BusyBox ash: no arrays, no [[, no local, no $'...'.
// The script arrives on stdin, so the login shell on the other side (fish, csh, ...) never sees it.
// It is wrapped in a function, so a connection that breaks halfway runs nothing.
const wrap = (script: string) =>
  `main() {\nunset TMUX TMUX_PANE\nPATH="$PATH:/usr/local/bin:/opt/homebrew/bin:/opt/local/bin"; export PATH\n${script}\n}\nmain\n`;

interface Result { code: number | null; out: string; err: string; timedOut: boolean }
function pipe(command: string, args: string[], input: string, timeoutMs: number): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "pipe" });
    const out: Buffer[] = [], err: Buffer[] = [];
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); child.stdout.destroy(); child.stderr.destroy(); }, timeoutMs);
    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => err.push(d));
    child.stdin.on("error", () => {});
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, timedOut, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString().trim() }); });
    child.stdin.end(input);
  });
}

function check(r: Result, timeoutMs: number, where: string): string {
  if (r.timedOut) throw new NoAnswer(`${where} did not answer within ${timeoutMs / 1000} s.`);
  if (r.code === 0) return r.out;
  if (/tmux: .*not found|tmux: command not found/.test(r.err)) throw new ToolError(`tmux is not installed on ${where}.`);
  throw new ToolError(r.err || `The command failed on ${where} (exit ${r.code}).`);
}

export class LocalChannel implements Channel {
  readonly host = null;
  async run(script: string, timeoutMs = TIMEOUT_MS) { return check(await pipe("sh", ["-s"], wrap(script), timeoutMs), timeoutMs, "this machine"); }
  async close() {}
}

export class SshChannel implements Channel {
  private readonly dir = mkdtempSync(join(tmpdir(), "tpair-"));
  private readonly control = join(this.dir, "s");
  private readonly common: string[];
  private master: ChildProcess | null = null;
  private starting: Promise<void> | null = null;
  private closed = false;

  constructor(readonly host: string, configFile?: string) {
    // BatchMode: never ask for a password or a host key, there is nobody to answer.
    this.common = [...(configFile ? ["-F", configFile] : []), "-S", this.control, "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5"];
  }

  /** One connection is kept open and shared: a new one for every script would be far slower. */
  private connect(): Promise<void> {
    if (this.closed) return Promise.reject(new Unreachable("The server is shutting down."));
    if (this.master && this.master.exitCode === null && this.master.signalCode === null && existsSync(this.control)) return Promise.resolve();
    return (this.starting ??= this.start().finally(() => (this.starting = null)));
  }

  private async start() {
    this.drop();
    const child = spawn("ssh", [...this.common, "-M", "-o", "ControlPersist=no", "-o", "ServerAliveInterval=3", "-o", "ServerAliveCountMax=3", "--", this.host, "cat"], { stdio: ["pipe", "ignore", "pipe"] });
    // `cat` ends when our end of the pipe closes, so the connection never outlives this process.
    child.stdin!.on("error", () => {});
    this.master = child;
    let err = "", gone = false;
    child.stderr!.on("data", (d) => (err = (err + d).slice(-2000)));
    child.on("error", (e) => { err = (e as NodeJS.ErrnoException).code === "ENOENT" ? "ssh is not installed" : e.message; gone = true; });
    child.on("exit", () => (gone = true));
    for (const end = Date.now() + 10_000; Date.now() < end; await sleep(15)) {
      if (gone) { await sleep(20); break; }
      if (existsSync(this.control)) return;
    }
    this.drop();
    const reason = err.trim().split("\n").pop() || "no answer";
    const hint = /host key|verification|denied|publickey/i.test(err) ? ` Logging in must work without questions. The person can check with: ssh ${this.host} true` : "";
    throw new Unreachable(`Could not connect to ${this.host}: ${reason.replace(/\.$/, "")}.${hint}`);
  }

  private drop() {
    this.master?.kill();
    this.master = null;
    rmSync(this.control, { force: true });
  }

  async run(script: string, timeoutMs = TIMEOUT_MS) {
    await this.connect();
    const master = this.master;
    const r = await pipe("ssh", [...this.common, "-o", "ControlMaster=no", "--", this.host, "exec sh -s"], wrap(script), timeoutMs);
    if (r.timedOut || r.code === 255) {
      // Is it the network or just this script? If the network, start over on the next call.
      const alive = await pipe("ssh", [...this.common, "-o", "ControlMaster=no", "--", this.host, "exec sh -s"], "exit 0\n", 1500).then((x) => x.code === 0, () => false);
      if (!alive && this.master === master) this.drop();
      if (r.code === 255) throw new NoAnswer(`The connection to ${this.host} was lost.`);
    }
    return check(r, timeoutMs, this.host);
  }

  async close() {
    this.closed = true;
    this.drop();
    rmSync(this.dir, { recursive: true, force: true });
  }
}
