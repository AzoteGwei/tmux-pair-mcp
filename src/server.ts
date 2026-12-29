import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createRequire } from "node:module";
import { z } from "zod";
import { Pair, Refused, toRegex, type Lease, type PaneState } from "./pair.js";
import { describeStyles, diff, highlights, rowText, type Screen } from "./screen.js";
import { render } from "./render.js";
import { ToolError } from "./channel.js";

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
const text = (t: string): Content => ({ type: "text", text: t });
const image = (s: Screen, ruler: boolean, st: PaneState): Content => ({ type: "image", mimeType: "image/png", data: render(s, { ruler, cursor: st.cursor }).toString("base64") });
const run = async (f: () => Promise<Content[]>) => {
  try { return { content: await f() }; }
  catch (e) {
    if (e instanceof Refused) return { isError: true, content: [text(`${e.message}\nNew ${locked(e.lease)}\nSince your last look: ${changes(e.before, e.lease.screen)}`)] };
    if (e instanceof ToolError) return { isError: true, content: [text(e.message)] };
    throw e;
  }
};

const describe = (s: PaneState) => [
  `${s.pane} ${s.command} ${s.cols}x${s.height}`,
  s.dead ? "program ended" : "",
  s.humans ? `${s.humans} ${s.humans === 1 ? "person" : "people"} watching` : "",
  s.mode ? `person is scrolling back (${s.mode})` : "",
  s.mouse ? "accepts mouse" : "no mouse",
].filter(Boolean).join(", ");
const cursor = (s: PaneState) => (s.cursor ? `cursor r${s.cursor.row + 1} c${s.cursor.col + 1}` : "cursor hidden");
/** Rows with their numbers. Runs of empty rows become one line. */
function numbered(s: Screen, rows = s.rows.map((_, i) => i)): string {
  const out: string[] = [];
  let blank: [number, number] | null = null;
  const flush = () => { if (blank) out.push(blank[0] === blank[1] ? `${blank[0] + 1} (blank)`.padStart(11) : `${blank[0] + 1}-${blank[1] + 1} (blank)`); blank = null; };
  for (const i of rows) {
    const t = rowText(s, i);
    if (t) { flush(); out.push(`${String(i + 1).padStart(3)} ${t}`); }
    else if (blank && blank[1] === i - 1) blank[1] = i;
    else { flush(); blank = [i, i]; }
  }
  flush();
  return out.join("\n");
}
const UNCHANGED = "Nothing on the screen changed.";
const lit = (s: Screen) => { const h = highlights(s); return h.length ? `Highlighted:\n${h.join("\n")}` : "Nothing is highlighted."; };
function changes(a: Screen, b: Screen): string {
  const d = diff(a, b);
  return [
    d.rows.length && `Changed rows:\n${numbered(b, d.rows)}`,
    d.highlights.length && `Newly highlighted:\n${d.highlights.join("\n")}`,
    d.colors.length && `Changed colour:\n${d.colors.join("\n")}`,
  ].filter(Boolean).join("\n") || UNCHANGED;
}
const locked = (l: Lease) => `lease ${l.id} (${describe(l.state)}, ${cursor(l.state)})`;

const INSTRUCTIONS = `Terminal apps in a tmux socket that a person can share with you.
Look with capture_lock, then pass its lease to act. act returns what changed and a new lease, so keep using the newest one.
A lease stops working when a person types, scrolls back or resizes the terminal, or when a different program takes over the pane. That is normal: call capture_lock again and look before you continue.
A program that updates its own screen does not end the lease. When a list can move, click by text, put steps that belong together in one act, and use expect or expect_selected before anything destructive.
Colour often carries meaning: look at the picture, or use read with colors.
Use capture to only watch, and read for exact text to copy or quote; never copy long text from an image.
Rows and columns start at 1.`;

export function createServer(pair: Pair) {
  const host = pair.channel.host;
  const server = new McpServer({ name: "tmux-pair", version }, { instructions: INSTRUCTIONS + (host ? `\nThese terminals run on ${host}, not on this machine. File paths and programs are the ones over there.` : "") });
  const pane = z.string().describe("Pane id, such as %3");
  const point = z.object({ row: z.number().int(), col: z.number().int() });

  server.registerTool("open", {
    title: "Open a terminal",
    description: `Start a shell, or one program,${host ? ` on ${host},` : ""} in a new pane on the shared tmux socket. Returns the pane id, a first picture and a lease. If a person is attached, the size follows their terminal.`,
    inputSchema: {
      command: z.string().optional().describe("Program to run, as a shell command. Leave out for a shell."),
      name: z.string().optional().describe("Window name the person sees"),
      cwd: z.string().optional(),
      cols: z.number().int().min(20).max(300).default(120),
      rows: z.number().int().min(5).max(100).default(36),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, (a) => run(async () => {
    const { pane: id, lease: l } = await pair.open(a);
    if (!l) return [text(`Opened ${id}, but the program has already ended. Use read to see its output.`)];
    const join = `The person can join with: ${pair.joinCommand}`;
    return [text(`Opened ${id}. ${join}\n${locked(l)}\n${lit(l.screen)}`), text(numbered(l.screen)), image(l.screen, true, l.state)];
  }));

  server.registerTool("list", {
    title: "List terminals", description: "List the panes on the shared tmux socket.", inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, () => run(async () => {
    const all = await pair.list();
    return [text(all.length ? all.map((s) => `${describe(s)}${s.title ? `, title ${JSON.stringify(s.title)}` : ""}`).join("\n") : "No panes yet. Use open.")];
  }));

  server.registerTool("capture", {
    title: "Watch a terminal",
    description: "Take a picture of a pane, only to look. It has no rulers, because the screen may change at any time. Use capture_lock when you want to act.",
    inputSchema: { pane }, annotations: { readOnlyHint: true, openWorldHint: false },
  }, (a) => run(async () => {
    const { state, screen } = await pair.look(a.pane);
    return [text(describe(state)), image(screen, false, state)];
  }));

  server.registerTool("capture_lock", {
    title: "Look before acting",
    description: "Take a picture of a pane with row and column rulers, and get a lease for act. Also lists highlighted text, such as the selected item.",
    inputSchema: { pane, view: z.enum(["both", "image", "text"]).default("both").describe("Picture, exact numbered rows, or both") },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, (a) => run(async () => {
    const l = await pair.lock(a.pane);
    const out = [text(`${locked(l)}\n${lit(l.screen)}`)];
    if (a.view !== "image") out.push(text(numbered(l.screen)));
    if (a.view !== "text") out.push(image(l.screen, true, l.state));
    return out;
  }));

  server.registerTool("read", {
    title: "Read exact text",
    description: "Read exact characters from a pane. Give a lease to read the frozen screen of that lease, or a pane to read the live screen or its history.",
    inputSchema: {
      pane: pane.optional(), lease: z.string().optional(),
      from_row: z.number().int().min(1).optional(), to_row: z.number().int().min(1).optional(),
      history: z.number().int().min(1).max(20000).optional().describe("Also return this many lines from before the visible screen (needs pane)"),
      pattern: z.string().optional().describe("Only return lines that match this regular expression"),
      colors: z.boolean().default(false).describe("Also list the colour of each run of text"),
      from_col: z.number().int().min(1).optional().describe("With colors: only runs from this column"), to_col: z.number().int().min(1).optional(),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, (a) => run(async () => {
    const re = a.pattern === undefined ? null : toRegex(a.pattern);
    if (a.history) {
      if (!a.pane) throw new ToolError("history needs pane.");
      let lines = (await pair.history(a.pane, a.history)).replace(/\n+$/, "").split("\n");
      if (re) lines = lines.filter((l) => re.test(l));
      const cut = lines.length > 2000;
      return [text((cut ? `(last 2000 of ${lines.length} lines)\n` : "") + (lines.slice(-2000).join("\n") || "(no matching lines)"))];
    }
    if (!a.lease && !a.pane) throw new ToolError("Give a pane or a lease.");
    const screen = a.lease ? pair.lease(a.lease).screen : (await pair.look(a.pane!)).screen;
    const from = (a.from_row ?? 1) - 1, to = Math.min(a.to_row ?? screen.rows.length, screen.rows.length);
    const rows = Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i).filter((i) => !re || re.test(rowText(screen, i)));
    const body = numbered(screen, rows) || "(no matching rows)";
    const out = [text(body)];
    if (a.colors) out.push(text(describeStyles(screen, from, to, (a.from_col ?? 1) - 1, a.to_col).join("\n") || "No colours."));
    return out;
  }));

  server.registerTool("act", {
    title: "Type, press or click",
    description: "Send actions to the pane of a lease, in order, then wait for the screen to settle. Returns the rows that changed and a new lease. Nothing is sent if the lease is out of date.",
    inputSchema: {
      lease: z.string(),
      actions: z.array(z.discriminatedUnion("type", [
        z.object({ type: z.literal("text"), text: z.string().describe("Typed as is. Does not press Enter.") }),
        z.object({ type: z.literal("key"), key: z.string().describe("Enter, Escape, Tab, Up, PageDown, F5, Ctrl+C, or one character"), times: z.number().int().min(1).max(200).optional() }),
        z.object({ type: z.literal("click"), text: z.string().optional().describe("Click this visible text (preferred)"), row: z.number().int().optional(), col: z.number().int().optional(), button: z.enum(["left", "middle", "right"]).optional(), double: z.boolean().optional() }),
        z.object({ type: z.literal("scroll"), direction: z.enum(["up", "down"]), row: z.number().int(), col: z.number().int(), amount: z.number().int().min(1).max(50).optional() }),
        z.object({ type: z.literal("drag"), from: point, to: point }),
      ])).min(1).max(30),
      expect: z.string().optional().describe("Only act if this text is somewhere on the screen, for example the question in a dialog"),
      expect_selected: z.string().optional().describe("Only act if highlighted text contains this. Use it before deleting or killing the selected item."),
      wait_for: z.string().optional().describe("Wait until a row matches this regular expression, for slow commands. The command you typed is on the screen too, so pick something it does not contain."),
      wait_gone: z.string().optional().describe("Wait until no row matches this regular expression, for example a process you ended"),
      timeout_ms: z.number().int().min(100).max(120000).optional().describe("Longest wait for the screen. Default 2000, or 30000 with wait_for or wait_gone."),
      image: z.boolean().default(false).describe("Also return a picture of the new screen"),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  }, (a) => run(async () => {
    const r = await pair.act(a.lease, a.actions, { waitFor: a.wait_for, waitGone: a.wait_gone, expect: a.expect, expectSelected: a.expect_selected, timeoutMs: a.timeout_ms ?? (a.wait_for || a.wait_gone ? 30000 : 2000) });
    const same = changes(r.before, r.screen);
    const changed = same === UNCHANGED && /^(ssh|mosh-client)$/.test(r.state.command)
      ? `${same} This is a remote connection, so the input may still be on its way. Look again before you repeat it.` : same;
    const from = r.asked, moved = from.cols !== r.state.cols || from.height !== r.state.height
      ? `\nWarning: the terminal was resized from ${from.cols}x${from.height} to ${r.state.cols}x${r.state.height} while this ran, so a click may have landed somewhere else. Check the result.` : "";
    const note = moved + (r.settled ? "" : a.wait_for || a.wait_gone ? "\nWhat you were waiting for did not happen in time." : "\nThe screen is still changing.");
    const out = [text([
      r.lease ? locked(r.lease) : r.closed ? "The program has ended and its pane closed." : r.state.dead ? "The program has ended." : "A person is scrolling back, so there is no new lease.",
    ].join("") + note),
      text(changed)];
    if (a.image) out.push(image(r.screen, true, r.state));
    return out;
  }));

  server.registerTool("close", {
    title: "Close a terminal", description: "End the program in a pane and remove the pane.", inputSchema: { pane },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  }, (a) => run(async () => { await pair.close(a.pane); return [text(`Closed ${a.pane}.`)]; }));

  return server;
}
