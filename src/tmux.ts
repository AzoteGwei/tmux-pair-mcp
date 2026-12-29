import { NAP, q, type Channel } from "./channel.js";

/** tmux on one socket of one machine. Scripts call it as `t`. */
export class Tmux {
  constructor(readonly channel: Channel, readonly socket: string) {}

  script(body: string, timeoutMs?: number): Promise<string> {
    return this.channel.run(`command -v tmux >/dev/null 2>&1 || { echo "tmux: not found" >&2; return 1; }\nt() { tmux -u -L ${q(this.socket)} "$@"; }\n${NAP("t")}${body}`, timeoutMs);
  }
  run(args: string[]): Promise<string> { return this.script(cmd(args)); }
  async tryRun(args: string[]): Promise<string | null> {
    try { return await this.run(args); } catch { return null; }
  }
}

/** A tmux command for a script. A plain ";" separates commands. The script itself is on stdin, so keep tmux away from it. */
export const cmd = (args: string[]) => `t ${args.map(q).join(" ")} </dev/null`;

/** tmux treats a trailing ";" in an argument as a command separator. */
export const literal = (s: string) => (s.endsWith(";") ? s.slice(0, -1) + "\\;" : s);
