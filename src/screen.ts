import { clusters, type WidthProbe } from "./width.js";

export interface Style { fg: string | null; bg: string | null; bold: boolean; dim: boolean; italic: boolean; underline: boolean; strike: boolean; reverse: boolean; hidden: boolean }
export interface Cell { col: number; width: number; char: string; style: Style }
/** row and col are 0-based here and 1-based everywhere the agent sees them. */
export interface Screen { cols: number; rows: Cell[][] }

const PLAIN: Style = { fg: null, bg: null, bold: false, dim: false, italic: false, underline: false, strike: false, reverse: false, hidden: false };

const NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
const colorName = (n: number) => (n < 8 ? NAMES[n]! : n < 16 ? "bright-" + NAMES[n - 8] : `color${n}`);

function sgr(style: Style, params: string): Style {
  const s = { ...style };
  const p = (params || "0").split(/[;:]/).map(Number);
  // "4:3" (curly underline) and friends use ":"; treat every underline kind as underline.
  if (/^4:/.test(params)) { s.underline = p[1] !== 0; return s; }
  for (let i = 0; i < p.length; i++) {
    const n = p[i]!;
    if (n === 0) Object.assign(s, PLAIN);
    else if (n === 1) s.bold = true;
    else if (n === 2) s.dim = true;
    else if (n === 3) s.italic = true;
    else if (n === 4) s.underline = true;
    else if (n === 7) s.reverse = true;
    else if (n === 8) s.hidden = true;
    else if (n === 9) s.strike = true;
    else if (n === 22) s.bold = s.dim = false;
    else if (n === 23) s.italic = false;
    else if (n === 24) s.underline = false;
    else if (n === 27) s.reverse = false;
    else if (n === 28) s.hidden = false;
    else if (n === 29) s.strike = false;
    else if (n >= 30 && n <= 37) s.fg = colorName(n - 30);
    else if (n >= 90 && n <= 97) s.fg = colorName(n - 82);
    else if (n >= 40 && n <= 47) s.bg = colorName(n - 40);
    else if (n >= 100 && n <= 107) s.bg = colorName(n - 92);
    else if (n === 39) s.fg = null;
    else if (n === 49) s.bg = null;
    else if (n === 38 || n === 48 || n === 58) {
      let c: string | null = null;
      if (p[i + 1] === 5) { c = colorName(p[i + 2]!); i += 2; }
      else if (p[i + 1] === 2) { c = "#" + p.slice(i + 2, i + 5).map((x) => x.toString(16).padStart(2, "0")).join(""); i += 4; }
      if (n === 38) s.fg = c; else if (n === 48) s.bg = c;
    }
  }
  return s;
}

interface Token { char: string; cells: number; style: Style; drop: boolean }

/** Corrects the columns of a row for characters whose size in the capture varies.
 *
 *  Two things happen, and the text alone shows neither:
 *  - For some characters, such as a sign plus U+FE0F, capture-pane prints a space for the second
 *    cell, but only if the cell after the character was written directly.
 *  - tmux 3.4 gives joined emoji, such as a rainbow flag, a cell or two more than the cursor moved,
 *    unless something is written there. Those cells are not printed at all.
 *
 *  The row length gives both away: with -N, tmux prints a row up to the length it allocated, which
 *  is a quarter, half or all of the pane width. */
function fitRow(tokens: Token[], cols: number, widths: WidthProbe): void {
  const total = tokens.reduce((n, t) => n + t.cells, 0);
  const spaces: { at: number; gap: number }[] = [], joined: { at: number; gap: number }[] = [];
  tokens.forEach((t, i) => {
    if (t.char === " ") return;
    let gap = 0;
    while (tokens[i + 1 + gap]?.char === " ") gap++;
    if (gap && widths.get(t.char).pad) spaces.push({ at: i + 1, gap });
    if (/[\u200d\u20e3\u{e0020}-\u{e007f}]/u.test(t.char)) joined.push({ at: i, gap });
  });
  const allocated = [cols, cols >> 1, cols >> 2];
  if (allocated.includes(total) || !(spaces.length + joined.length)) return;
  let extra = 0, short = 0;
  for (let n = 1; n <= Math.max(spaces.length, joined.length * 2) && !extra && !short; n++) {
    if (n <= spaces.length && allocated.includes(total - n)) extra = n;
    else if (n <= joined.length * 2 && allocated.includes(total + n)) short = n;
  }
  // A row kept from before a resize has another length. Then assume the common case.
  if (!extra && !short) extra = spaces.length;
  // A long gap was more likely made by moving the cursor than by writing spaces.
  spaces.sort((a, b) => a.gap - b.gap).slice(0, extra).forEach((x) => (tokens[x.at]!.drop = true));
  joined.sort((a, b) => b.gap - a.gap);
  for (let n = 0; n < short; n++) tokens[joined[n % joined.length]!.at]!.cells++;
}

/** Turns `capture-pane -e -p -N` output into cells. tmux has already run the terminal
 *  emulation, so only colours and character widths are left to resolve. */
export function parse(captured: string, cols: number, height: number, widths: WidthProbe): Screen {
  const lines = captured.replace(/\n$/, "").split("\n");
  const rows: Cell[][] = [];
  let style = PLAIN;
  for (let r = 0; r < height; r++) {
    const tokens: Token[] = [];
    for (const m of (lines[r] ?? "").matchAll(/\x1b\[([\d;:]*)m|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|([^\x1b]+)|\x1b/g)) {
      if (m[1] !== undefined) { style = sgr(style, m[1]); continue; }
      if (m[2] === undefined) continue;
      for (const char of clusters(m[2])) {
        tokens.push({ char, cells: widths.get(char).cells, style, drop: false });
      }
    }
    fitRow(tokens, cols, widths);
    const cells: Cell[] = [];
    let col = 0;
    for (const t of tokens) if (!t.drop) { cells.push({ col, width: t.cells, char: t.char, style: t.style }); col += t.cells; }
    rows.push(cells);
  }
  return { cols, rows };
}

export const rowText = (s: Screen, r: number) => (s.rows[r] ?? []).map((c) => c.char).join("").trimEnd();

/** Text of columns [from, to) of a row. */
export const slice = (s: Screen, r: number, from: number, to: number) =>
  (s.rows[r] ?? []).filter((c) => c.col + c.width > from && c.col < to).map((c) => c.char).join("");

export interface Hit { row: number; col: number; width: number }
export function findText(s: Screen, needle: string): Hit[] {
  const hits: Hit[] = [];
  s.rows.forEach((cells, row) => {
    let text = "";
    const at: number[] = [];
    cells.forEach((c, i) => { for (let k = 0; k < c.char.length; k++) at.push(i); text += c.char; });
    for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + needle.length)) {
      const a = cells[at[i]!]!, b = cells[at[i + needle.length - 1]!]!;
      hits.push({ row, col: a.col, width: b.col + b.width - a.col });
    }
  });
  return hits;
}

const visible = (s: Style) => (s.reverse ? { fg: s.bg ?? "bg", bg: s.fg ?? "fg" } : { fg: s.fg, bg: s.bg });

interface Run { row: number; col: number; end: number; tag: string; text: string }
const short = (t: string) => JSON.stringify(t.length > 60 ? t.slice(0, 57) + "..." : t);
const show = (x: Run) => `r${x.row + 1} c${x.col + 1}-${x.end} ${x.tag}: ${x.text.trim() ? short(x.text.trim()) : "(blank)"}`;

/** Runs of coloured text. Without `all`, only runs that stand out by background or reverse video. */
function styleRuns(s: Screen, from: number, to: number, all: boolean): Run[] {
  const runs: Run[] = [];
  const bgCount = new Map<string | null, number>();
  for (const row of s.rows) for (const c of row) { const b = visible(c.style).bg; bgCount.set(b, (bgCount.get(b) ?? 0) + c.width); }
  const mainBg = [...bgCount].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  for (let r = from; r < to; r++) for (const c of s.rows[r] ?? []) {
    const v = visible(c.style);
    const tags: string[] = [];
    if (c.style.reverse) tags.push("reverse");
    else if (v.bg !== mainBg && v.bg !== null) tags.push(`bg=${v.bg}`);
    if (all) {
      if (v.fg && !c.style.reverse) tags.push(`fg=${v.fg}`);
      for (const k of ["bold", "dim", "italic", "underline", "strike"] as const) if (c.style[k]) tags.push(k);
    }
    const tag = tags.join(" ");
    if (!tag) continue;
    const last = runs[runs.length - 1];
    if (last && last.row === r && last.end === c.col && last.tag === tag) { last.end += c.width; last.text += c.char; }
    else runs.push({ row: r, col: c.col, end: c.col + c.width, tag, text: c.char });
  }
  // A blank run with its own background is often a colour swatch or a bar.
  return runs.filter((x) => x.text.trim() || (all && /bg=|reverse/.test(x.tag)));
}

const limit = (list: string[], max: number) => (list.length > max ? [...list.slice(0, max), `... ${list.length - max} more`] : list);

export const describeStyles = (s: Screen, from: number, to: number, fromCol = 0, toCol = s.cols, max = 200) =>
  limit(styleRuns(s, from, to, true).filter((r) => r.end > fromCol && r.col < toCol).map(show), max);

/** Highlighted text. Rows with many short runs, such as a bar of function keys, become one line. */
export function highlights(s: Screen, max = 25): string[] {
  const byRow = new Map<number, Run[]>();
  for (const r of styleRuns(s, 0, s.rows.length, false)) byRow.set(r.row, [...(byRow.get(r.row) ?? []), r]);
  const single: string[] = [], bars: string[] = [];
  for (const [row, list] of byRow) {
    if (list.length > 4) bars.push(`r${row + 1} bar: ${list.map((x) => x.text.trim()).join(" | ")}`);
    else single.push(...list.map(show));
  }
  if (bars.length > 6) bars.splice(0, bars.length, `${bars.length} rows are filled with colour, such as a grid or chart. Use the picture, or read with colors and a row range.`);
  return limit([...single, ...bars], max);
}
export const highlighted = (s: Screen, text: string) => styleRuns(s, 0, s.rows.length, false).some((r) => r.text.includes(text));

/** What differs between two screens: changed rows, new highlights, and text that only changed colour. */
export function diff(a: Screen, b: Screen): { rows: number[]; highlights: string[]; colors: string[] } {
  const rows = b.rows.map((_, i) => i).filter((i) => rowText(a, i) !== rowText(b, i));
  const old = new Set(highlights(a, Infinity));
  const color = (s: Style) => { const v = visible(s); return v.fg ?? "default"; };
  // A list that reorders moves text to other rows, so colours are compared by what each row says.
  const was = new Map<string, Cell[]>();
  a.rows.forEach((cells, i) => { const t = rowText(a, i); if (t.trim() && !was.has(t)) was.set(t, cells); });
  const colors: string[] = [];
  b.rows.forEach((cells, i) => {
    const before = was.get(rowText(b, i)) ?? a.rows[i] ?? [];
    let run: { col: number; end: number; from: string; to: string; text: string } | null = null;
    const flush = () => { if (run?.text.trim()) colors.push(`r${i + 1} c${run.col + 1}-${run.end} ${short(run.text.trim())} ${run.from} -> ${run.to}`); run = null; };
    cells.forEach((c, k) => {
      const o = before[k];
      if (!o || o.char !== c.char || o.style.reverse !== c.style.reverse || o.style.bg !== c.style.bg || color(o.style) === color(c.style)) return flush();
      const from = color(o.style), to = color(c.style);
      if (run && run.end === c.col && run.from === from && run.to === to) { run.end += c.width; run.text += c.char; }
      else { flush(); run = { col: c.col, end: c.col + c.width, from, to, text: c.char }; }
    });
    flush();
  });
  return { rows, highlights: highlights(b, Infinity).filter((h) => !old.has(h)).slice(0, 25), colors: limit(colors, 25) };
}
