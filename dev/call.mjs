// Usage: node call.mjs SOCK LOGFILE TOOL '{"json":"args"}'   (TOOL "--tools" lists the tools)
import net from "node:net"; import fs from "node:fs";
const [sock, log, tool, args = "{}"] = process.argv.slice(2);
const t0 = Date.now(); let b = "";
// TP_MODE=text hides pictures completely, for comparing text with text plus pictures.
const textOnly = process.env.TP_MODE === "text", input = JSON.parse(args);
if (textOnly) { if (tool === "capture") { console.log("[ERROR]\nUnknown tool"); process.exit(1); } if (tool === "capture_lock") input.view = "text"; delete input.image; }
const s = net.connect(sock, () => s.end(JSON.stringify({ tool, args: input })));
s.on("data", (d) => (b += d)); s.on("end", () => { const r = JSON.parse(b);
  if (tool === "--tools") { if (textOnly) { r.tools = r.tools.filter((t) => t.name !== "capture"); for (const t of r.tools) { delete t.inputSchema.properties.view; delete t.inputSchema.properties.image; t.description = t.description.replace("Take a picture of a pane with row and column rulers", "Read a pane with row numbers").replace("a first picture", "its first screen"); } r.instructions = r.instructions.replace("Use capture to only watch, and read", "Use read").replace("; never copy long text from an image", "").replace("look at the picture, or use read", "use read"); }
  console.log(r.instructions + "\n"); for (const t of r.tools) console.log(`## ${t.name}\n${t.description}\n${JSON.stringify(t.inputSchema)}\n`); return; }
  if (r.isError) console.log("[ERROR]");
  const sizes = []; for (const c of r.content) { if (textOnly && c.type !== "text") continue; if (c.type === "text") { console.log(c.text); sizes.push(c.text.length); } else { const f = `${log}.${Date.now()}.png`; fs.writeFileSync(f, Buffer.from(c.data, "base64")); console.log(`[image: ${f}]`); sizes.push("img"); } }
  fs.appendFileSync(log, JSON.stringify({ tool, args: JSON.parse(args), ms: Date.now() - t0, error: !!r.isError, sizes, first: r.content[0]?.text?.slice(0, 200) }) + "\n"); });
