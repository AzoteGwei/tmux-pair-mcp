import { randomBytes } from "node:crypto";
import { NAP, octal, q } from "./channel.js";
import type { Tmux } from "./tmux.js";

export interface Width {
  /** Cells the cluster occupies on the tmux screen. Older tmux gives long joined emoji more than 2. */
  cells: number;
  /** Above 0 if capture-pane can print an extra space for a cell the cluster already occupies. */
  pad: number;
}

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
/** tmux 3.4 stores what is joined to a sign plus U+FE0F in the extra cell after it, so the parts of
 *  a rainbow flag or a keycap are captured with a space, and maybe a style, in between. */
export const rejoin = (captured: string) =>
  captured.replace(/\ufe0f((?:\x1b\[[\d;:]*m)*) ((?:\u200d\p{Extended_Pictographic}[\u{1f3fb}-\u{1f3ff}]?\ufe0f?|\u20e3)+)/gu, "\ufe0f$2$1");
export const clusters = (s: string): string[] => Array.from(segmenter.segment(s), (x) => x.segment);

const NARROW: Width = { cells: 1, pad: 0 };
/** Characters that every tmux build draws in one cell: ASCII, Latin-1, box drawing, blocks, braille. */
const simple = (c: string) => {
  if (c.length !== 1) return false;
  const o = c.charCodeAt(0);
  return o < 0x7f || (o >= 0xa1 && o <= 0x17f && o !== 0xad) || (o >= 0x2500 && o <= 0x259f) || (o >= 0x2801 && o <= 0x28ff);
};
/** Whole blocks share one width, so one character is asked for all of them. */
const BLOCKS: [number, number][] = [[0x3041, 0x3096], [0x30a1, 0x30fa], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xac00, 0xd7a3], [0xff01, 0xff5e]];
const key = (c: string) => {
  if (c.length !== 1) return c;
  const o = c.charCodeAt(0), b = BLOCKS.find(([from, to]) => o >= from && o <= to);
  return b ? String.fromCharCode(b[0]) : c;
};

/** Asks the machine's own tmux how wide a character is, instead of guessing: the answer
 *  depends on the tmux version, how it was built, and the system's libc. */
export class WidthProbe {
  private cache = new Map<string, Width>();
  private queue: Promise<unknown> = Promise.resolve();
  private options: Promise<string> | null = null;

  constructor(private source: Tmux) {}

  get(c: string): Width { return simple(c) ? NARROW : this.cache.get(key(c)) ?? NARROW; }

  async learn(text: string): Promise<void> {
    const unknown = () => [...new Set(clusters(text.replace(/\x1b\[[\d;:]*m|\n/g, "\n")).filter((c) => c !== "\n" && !simple(c)).map(key))].filter((c) => !this.cache.has(c));
    if (!unknown().length) return;
    const job = this.queue.then(() => this.probe(unknown()));
    this.queue = job.catch(() => {});
    await job;
  }

  /** Width settings of the person's tmux, as commands for the probe. */
  private settings() {
    return (this.options ??= (async () => {
      const names = ["codepoint-widths", "variation-selector-always-wide", "ambiguous-width"];
      const out = await this.source.script(names.map((o) => `echo "=${o}"; t show -sv ${o} </dev/null 2>/dev/null`).join("\n") + "\ntrue");
      let name = "", n = 0, set = "";
      for (const line of out.split("\n")) {
        if (line.startsWith("=")) { name = line.slice(1); n = 0; }
        else if (line) set += `p set -s ${q(name === "codepoint-widths" ? `${name}[${n++}]` : name)} ${q(line)} </dev/null 2>/dev/null\n`;
      }
      return set;
    })().catch((e) => { this.options = null; throw e; }));
  }

  /** Prints each cluster and a "|" in a private tmux, then reads the cursor and the row back. */
  private async probe(list: string[]) {
    if (!list.length) return;
    const settings = await this.settings();
    for (let i = 0; i < list.length; i += 100) {
      const batch = list.slice(i, i + 100);
      const name = `${this.source.socket}-probe-${randomBytes(4).toString("hex")}`;
      const out = await this.source.channel.run(`p() { tmux -u -L ${q(name)} "$@"; }
${NAP("p")}p -f /dev/null new-session -d -x 40 -y 24 'stty raw -echo 2>/dev/null; echo ready; exec sleep 60' </dev/null || return 1
${settings}tty=$(p display -p '#{pane_tty}' </dev/null); path=$(p display -p '#{socket_path}' </dev/null)
n=0; while [ $n -lt 100 ] && [ -z "$(p capture-pane -p </dev/null | grep ready)" ]; do n=$((n+1)); nap 0.02; done
y=0
m() {
  y=$(( (y + 1) % 20 )); n=0; o=
  printf "\\\\033[$((y + 1));1H\\\\033[2K$1|" >"$tty"
  while [ $n -lt 60 ]; do
    o=$(p display -p '#{cursor_y} #{cursor_x}' ';' capture-pane -p -S $y -E $y </dev/null)
    case "$o" in "$y 0"*) ;; "$y "*) break ;; esac
    n=$((n + 1)); nap 0.01
  done
  printf '%s\\n' "$o" | tr '\\n' '\\t'; echo
}
${batch.map((c) => `m ${octal(Buffer.from(c))}`).join("\n")}
p kill-server </dev/null; rm -f "$path"`, 20_000);
      out.split("\n").slice(0, batch.length).forEach((line, r) => {
        const [pos = "", row = ""] = line.split("\t");
        const x = Number(pos.split(" ")[1] ?? 0), before = row.slice(0, Math.max(0, row.indexOf("|")));
        const c = batch[r]!;
        this.cache.set(c, { cells: Math.max(1, Math.min(8, x - 1 || 1)), pad: /^\s+$/.test(c) ? 0 : before.length - before.trimEnd().length });
      });
    }
  }
}
