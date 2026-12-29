import { createCanvas, GlobalFonts, type SKRSContext2D } from "@napi-rs/canvas";
import type { Cell, Screen } from "./screen.js";

const CW = 10, CH = 20, FONT = 16, LEFT = 34, TOP = 18;
const BG = "#181921", FG = "#e6e6e6", RULER = "#9a9ab0";
const BASE = ["#2e3440", "#ff5555", "#50fa7b", "#f1fa8c", "#6e96ff", "#ff79c6", "#8be9fd", "#d8d8d8",
  "#7f849c", "#ff8080", "#86ffab", "#ffffb0", "#a0bcff", "#ffa5da", "#b8f4ff", "#ffffff"];
const NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];

const MONO = ["DejaVu Sans Mono", "Menlo", "Consolas", "Cascadia Mono", "Liberation Mono", "Noto Sans Mono"];
const CJK: Record<string, string[]> = {
  tc: ["Noto Sans Mono CJK TC", "Noto Sans CJK TC", "PingFang TC", "Microsoft JhengHei"],
  sc: ["Noto Sans Mono CJK SC", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei"],
  jp: ["Noto Sans Mono CJK JP", "Noto Sans CJK JP", "Hiragino Sans", "Yu Gothic"],
  hk: ["Noto Sans Mono CJK HK", "Noto Sans CJK HK", "PingFang HK", "Microsoft JhengHei"],
  kr: ["Noto Sans Mono CJK KR", "Noto Sans CJK KR", "Apple SD Gothic Neo", "Malgun Gothic"],
};
/** One font often holds the glyphs of every region, and only the language says which to use. */
const LANG: Record<string, string> = { tc: "zh-TW", sc: "zh-CN", hk: "zh-HK", jp: "ja", kr: "ko" };
const EMOJI = ["Noto Color Emoji", "Apple Color Emoji", "Segoe UI Emoji"];
const region = () => (LANG[process.env.TMUX_PAIR_CJK ?? ""] ? process.env.TMUX_PAIR_CJK! : "tc");
let fonts: { text: string; emoji: string } | null = null;
function fontStacks() {
  if (fonts) return fonts;
  const have = new Set(GlobalFonts.families.map((f) => f.family));
  const order = [...CJK[region()]!, ...Object.values(CJK).flat()];
  const extra = process.env.TMUX_PAIR_FONT ? [process.env.TMUX_PAIR_FONT] : [];
  const q = (l: string[]) => [...new Set(l)].filter((f) => have.has(f)).map((f) => `"${f}"`);
  fonts = { text: [...q([...extra, ...MONO, ...order, ...EMOJI]), "monospace"].join(","), emoji: [...q(EMOJI), "sans-serif"].join(",") };
  return fonts;
}

export function css(name: string | null, fallback: string): string {
  if (!name) return fallback;
  if (name[0] === "#") return name;
  if (name === "bg") return BG;
  if (name === "fg") return FG;
  const bright = name.startsWith("bright-");
  const i = NAMES.indexOf(bright ? name.slice(7) : name);
  if (i >= 0) return BASE[i + (bright ? 8 : 0)]!;
  const n = Number(name.slice(5));
  if (n < 16) return BASE[n] ?? fallback;
  if (n >= 232) { const v = 8 + (n - 232) * 10; return `rgb(${v},${v},${v})`; }
  const c = (x: number) => (x ? 55 + x * 40 : 0), k = n - 16;
  return `rgb(${c(Math.floor(k / 36))},${c(Math.floor(k / 6) % 6)},${c(k % 6)})`;
}

// Arms of each line character as [left, right, up, down]; 0 none, 1 light, 2 heavy, 3 double.
const ARMS: Record<string, string> = {};
const arms = (chars: string, spec: string) => { const s = spec.split(" "); [...chars].forEach((c, i) => (ARMS[c] = s[i]!)); };
arms("─━│┃═║", "1100 2200 0011 0022 3300 0033");
arms("┌┐└┘╭╮╰╯", "0101 1001 0110 1010 0101 1001 0110 1010");
arms("┏┓┗┛╔╗╚╝", "0202 2002 0220 2020 0303 3003 0330 3030");
arms("├┤┬┴┼┣┫┳┻╋", "0111 1011 1101 1110 1111 0222 2022 2202 2220 2222");
arms("╠╣╦╩╬╟╢╤╧╞╡╪╫", "0333 3033 3303 3330 3333 0133 1033 3301 3310 0311 3011 3311 1133");
arms("╴╶╵╷╸╺╹╻┠┨┯┷┿╂", "1000 0100 0010 0001 2000 0200 0020 0002 0122 1022 2201 2210 2211 1122");
arms("┄┅┆┇┈┉┊┋╌╍╎╏", "1100 2200 0011 0022 1100 2200 0011 0022 1100 2200 0011 0022");

/** Draws characters that must touch their neighbours. Fonts leave gaps there. */
function drawShape(g: SKRSContext2D, c: string, x: number, y: number): boolean {
  const o = c.codePointAt(0)!;
  const a = ARMS[c];
  if (a) {
    const mx = x + CW / 2, my = y + CH / 2;
    const h = (from: number, to: number, w: number) => {
      if (w === 3) { g.fillRect(from, my - 2, to - from, 1); g.fillRect(from, my + 1, to - from, 1); }
      else if (w) g.fillRect(from, my - (w - 1), to - from, w === 2 ? 3 : 1);
    };
    const v = (from: number, to: number, w: number) => {
      if (w === 3) { g.fillRect(mx - 2, from, 1, to - from); g.fillRect(mx + 1, from, 1, to - from); }
      else if (w) g.fillRect(mx - (w - 1), from, w === 2 ? 3 : 1, to - from);
    };
    h(x, mx + 1, +a[0]!); h(mx, x + CW, +a[1]!); v(y, my + 1, +a[2]!); v(my, y + CH, +a[3]!);
    return true;
  }
  if (o >= 0x2580 && o <= 0x259f) {
    if (o === 0x2580) g.fillRect(x, y, CW, CH / 2);
    else if (o <= 0x2588) { const h = Math.round((CH * (o - 0x2580)) / 8); g.fillRect(x, y + CH - h, CW, h); }
    else if (o <= 0x258f) g.fillRect(x, y, Math.max(1, Math.round((CW * (0x2590 - o)) / 8)), CH);
    else if (o === 0x2590) g.fillRect(x + CW / 2, y, CW / 2, CH);
    else if (o <= 0x2593) { const old = g.globalAlpha; g.globalAlpha = old * [0.25, 0.5, 0.75][o - 0x2591]!; g.fillRect(x, y, CW, CH); g.globalAlpha = old; }
    else if (o === 0x2594) g.fillRect(x, y, CW, 2);
    else if (o === 0x2595) g.fillRect(x + CW - 1, y, 1, CH);
    else {
      const q = [4, 8, 1, 13, 9, 7, 11, 2, 6, 14][o - 0x2596]!; // bits: 1 upper-left, 2 upper-right, 4 lower-left, 8 lower-right
      for (const [bit, dx, dy] of [[1, 0, 0], [2, 1, 0], [4, 0, 1], [8, 1, 1]] as const)
        if (q & bit) g.fillRect(x + (dx * CW) / 2, y + (dy * CH) / 2, CW / 2, CH / 2);
    }
    return true;
  }
  if (o >= 0x2800 && o <= 0x28ff) {
    const b = o - 0x2800;
    for (const [bit, dx, dy] of [[1, 0, 0], [2, 0, 1], [4, 0, 2], [8, 1, 0], [16, 1, 1], [32, 1, 2], [64, 0, 3], [128, 1, 3]] as const)
      if (b & bit) g.fillRect(x + 2 + dx * 5, y + 2 + dy * 5, 2, 2);
    return true;
  }
  if (o >= 0xe0b0 && o <= 0xe0b3) {
    const right = o < 0xe0b2, tip = right ? x + CW : x, base = right ? x : x + CW;
    g.beginPath(); g.moveTo(base, y); g.lineTo(tip, y + CH / 2); g.lineTo(base, y + CH);
    if (o % 2 === 0) g.fill(); else { g.strokeStyle = g.fillStyle; g.stroke(); }
    return true;
  }
  return false;
}

const HELPER = "\u{1F308}";
/** Draws an emoji into a box. The canvas library pulls some joined emoji apart, such as the rainbow
 *  flag: those where a plain symbol is joined to a coloured one. It keeps them together after another
 *  emoji, so one is put in front and clipped away. Returns the width used, in widths of one emoji. */
export function drawEmoji(g: SKRSContext2D, c: string, x: number, y: number, w: number, h: number): number {
  const one = g.measureText(HELPER).width;
  const split = c.includes("\u200d") && g.measureText(c).width > one * 1.5;
  const lead = split ? HELPER : "", skip = split ? one : 0;
  const width = g.measureText(lead + c).width - skip, scale = Math.min(1, w / width);
  g.save();
  g.beginPath(); g.rect(x, y, w, h); g.clip();
  g.translate(x + (w - width * scale) / 2, y + 15);
  g.scale(scale, 1);
  g.textAlign = "left";
  g.fillText(lead + c, -skip, 0);
  g.restore();
  return width / one;
}

export interface RenderOptions { ruler: boolean; cursor?: { row: number; col: number } | null }

export function render(s: Screen, opt: RenderOptions): Buffer {
  const ox = opt.ruler ? LEFT : 0, oy = opt.ruler ? TOP : 0;
  const canvas = createCanvas(ox + s.cols * CW, oy + s.rows.length * CH);
  const g = canvas.getContext("2d");
  const { text, emoji } = fontStacks();
  g.lang = LANG[region()]!;
  // Programs put light text on blue, so blue needs to be darker as a background than as text.
  const backdrop = (c: string) => (c === BASE[4] ? "#3457b8" : c);
  g.fillStyle = BG;
  g.fillRect(0, 0, canvas.width, canvas.height);
  const colors = (c: Cell) => {
    let fg = css(c.style.fg, FG), bg = css(c.style.bg, BG);
    if (c.style.reverse) [fg, bg] = [bg, fg];
    return { fg, bg: backdrop(bg) };
  };
  // Backgrounds first, so that a wide glyph is never cut by the next cell.
  s.rows.forEach((row, r) => row.forEach((c) => {
    const { bg } = colors(c);
    if (bg !== BG) { g.fillStyle = bg; g.fillRect(ox + c.col * CW, oy + r * CH, c.width * CW, CH); }
  }));
  s.rows.forEach((row, r) => row.forEach((c) => {
    if (c.style.hidden) return;
    const x = ox + c.col * CW, y = oy + r * CH, w = c.width * CW;
    g.fillStyle = colors(c).fg;
    g.globalAlpha = c.style.dim ? 0.6 : 1;
    if (c.char.trim() && !drawShape(g, c.char, x, y)) {
      const isEmoji = /\p{Emoji_Presentation}|\ufe0f/u.test(c.char);
      g.font = `${c.style.italic ? "italic " : ""}${c.style.bold ? "bold " : ""}${FONT}px ${isEmoji ? emoji : text}`;
      g.textAlign = "center";
      g.textBaseline = "alphabetic";
      if (isEmoji) drawEmoji(g, c.char, x, y, w, CH);
      else g.fillText(c.char, x + w / 2, y + 15, w);
    }
    if (c.style.underline) g.fillRect(x, y + CH - 3, w, 1);
    if (c.style.strike) g.fillRect(x, y + CH / 2, w, 1);
    g.globalAlpha = 1;
  }));
  if (opt.cursor) {
    g.strokeStyle = "#ffb454";
    g.lineWidth = 2;
    g.strokeRect(ox + opt.cursor.col * CW + 1, oy + opt.cursor.row * CH + 1, CW - 2, CH - 2);
  }
  if (opt.ruler) {
    g.fillStyle = RULER;
    g.font = `11px ${text}`;
    g.textAlign = "right";
    for (let r = 0; r < s.rows.length; r++) g.fillText(String(r + 1), LEFT - 8, oy + r * CH + 14);
    g.textAlign = "center";
    for (let c = 0; c < s.cols; c++) {
      const n = c + 1, x = ox + c * CW + CW / 2;
      if (n === 1 || n % 10 === 0) { g.fillText(String(n), x, 11); g.fillRect(x, 13, 1, 4); }
      else if (n % 5 === 0) g.fillRect(x, 15, 1, 2);
    }
  }
  return canvas.toBuffer("image/png");
}
