import { resolve, isAbsolute, sep } from "node:path";
// small-tools: file tools for small models, run by the `lt` CLI (tools/lt). Edits go by line number from view_file, so
// the model never quotes old text exactly. agentbench #95-#96: 231 of LFM2.5-8B-A1B's 288 calls to pi's edit tool
// failed (100 wrong argument shape, 81 old text not found). For the models in SMALL (LFM), these tools plus bash
// replace pi's read, edit and write. AGENTBOX_SMALL_TOOLS: auto (default, by model) | on (every model) | off.
// AGENTBOX_LT: the lt binary (default ~/.local/share/agentbox-tools/lt; `go build -o <that> ./tools/lt`).
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

const SMALL = [/^lfm/i];
const LIMIT = 16000;   // characters of tool output the model gets

const P = (description, type = "string") => ({ type, description });
export const TOOLS = [
  { name: "view_file", label: "View file",
    description: "Show a file with line numbers (up to 400 lines). Use the numbers with replace_lines and insert_lines.",
    parameters: { type: "object", properties: { path: P("File path, relative to the task folder"),
      start: P("First line to show (default 1)", "integer"), end: P("Last line to show (default: end of file)", "integer") },
      required: ["path"] },
    args: p => ["view", p.path, ...(p.start != null ? [String(p.start)] : []), ...(p.end != null ? [String(p.end ?? "")] : [])] },
  { name: "replace_lines", label: "Replace lines",
    description: "Replace lines start..end of a file (numbers from view_file) with new_text. Empty new_text deletes the lines. Shows the result.",
    parameters: { type: "object", properties: { path: P("File path"), start: P("First line to replace", "integer"),
      end: P("Last line to replace", "integer"), new_text: P("The new lines (any number of lines)") },
      required: ["path", "start", "end", "new_text"] },
    args: p => ["replace", p.path, String(p.start), String(p.end)], stdin: p => p.new_text },
  { name: "insert_lines", label: "Insert lines",
    description: "Insert new_text after line `after` of a file (0 = at the top). Shows the result.",
    parameters: { type: "object", properties: { path: P("File path"), after: P("Insert after this line number", "integer"),
      new_text: P("The lines to insert") }, required: ["path", "after", "new_text"] },
    args: p => ["insert", p.path, String(p.after)], stdin: p => p.new_text },
  { name: "create_file", label: "Create file",
    description: "Write a whole file (creates folders, replaces the file if it exists).",
    parameters: { type: "object", properties: { path: P("File path"), content: P("The full file content") }, required: ["path", "content"] },
    args: p => ["create", p.path], stdin: p => p.content },
  { name: "find_text", label: "Find text",
    description: "List every line containing the text, as file:line: text (the task folder, or one file or folder).",
    parameters: { type: "object", properties: { text: P("Text to look for (exact, not a pattern)"), path: P("Only this file or folder") },
      required: ["text"] },
    args: p => ["find", p.text, ...(p.path ? [p.path] : [])] },
  { name: "run_tests", label: "Run tests",
    description: "Run the project's Python tests (unittest discover) and show the last lines of the output.",
    parameters: { type: "object", properties: {} },
    args: () => ["test"] },
];
export const TOOL_NAMES = TOOLS.map(t => t.name);

// The usual other names small models use for these arguments (pi rejects unknown shapes before the tool runs).
const ALIASES = { path: ["file_path", "file", "filename", "filepath"], start: ["start_line", "from", "line"], end: ["end_line", "to"],
  after: ["after_line", "line"], new_text: ["text", "content", "new_content", "replacement", "newText"], content: ["text", "new_text"],
  text: ["pattern", "query", "search"] };
const readText = (cwd, path) => { try { return readFileSync(resolve(cwd, String(path)), "utf8"); } catch { return null; } };

export function prepare(name, raw, cwd = process.cwd()) {
  const tool = TOOLS.find(t => t.name === name);
  const a = raw && typeof raw === "object" ? { ...raw } : {};
  for (const key of Object.keys(tool?.parameters.properties ?? {})) {
    if (a[key] === undefined) for (const alt of ALIASES[key] ?? []) if (a[alt] !== undefined) { a[key] = a[alt]; delete a[alt]; break; }
    if (tool.parameters.properties[key].type === "integer" && typeof a[key] === "string" && /^\s*-?\d+\s*$/.test(a[key])) a[key] = Number(a[key]);
  }
  // ladder-2m step-5 slug-two-files: replace_lines with end and new_text but no start, 14 times; new_text's first line,
  // found in the file, is where it starts
  if (name === "replace_lines" && a.start === undefined && a.path && typeof a.new_text === "string") {
    const first = a.new_text.split("\n").find(l => l.trim())?.trim();
    const lines = readText(cwd, a.path)?.split("\n") ?? [];
    const at = first ? lines.findIndex(l => l.trim() === first) : -1;
    if (at >= 0) a.start = at + 1;
  }
  return a;
}

// what an edit would make of the file, to check it before writing
function contentAfter(name, p, old) {
  if (name === "create_file") return String(p.content ?? "");
  if (old == null) return null;
  const lines = old.split("\n"), add = String(p.new_text ?? "") === "" ? [] : String(p.new_text).replace(/\n$/, "").split("\n");
  if (name === "replace_lines") { const a = Number(p.start), b = Number(p.end); if (!(a >= 1 && b >= a)) return null; lines.splice(a - 1, b - a + 1, ...add); return lines.join("\n"); }
  if (name === "insert_lines") { lines.splice(Number(p.after) || 0, 0, ...add); return lines.join("\n"); }
  return null;
}
// a Python syntax error in the text, as "line N: message", or "" when it compiles (or python3 is missing)
export function pySyntaxError(text) {
  try {
    return execFileSync("python3", ["-c", "import ast,sys\ntry:\n ast.parse(sys.stdin.read())\nexcept SyntaxError as e:\n print(f'line {e.lineno}: {e.msg}')"],
      { input: text, encoding: "utf8", timeout: 10_000 }).trim();
  } catch { return ""; }
}

export function options(env = process.env) {
  return { mode: (env.AGENTBOX_SMALL_TOOLS ?? "auto").trim(), lt: env.AGENTBOX_LT || join(homedir(), ".local/share/agentbox-tools/lt"), cards: env.AGENTBOX_CARDS === "1",
    // step mode (AGENTBOX_CARDS=step, an experiment): edits that would break a compiling file are refused, and the tests
    // run after each edit
    step: env.AGENTBOX_CARDS === "step" };
}

function runLt(lt, cwd, args, stdin, signal) {
  return new Promise(resolve => {
    const child = execFile(lt, ["--root", cwd, ...args], { cwd, timeout: 600_000, signal, maxBuffer: 32 << 20, encoding: "utf8" },
      (error, stdout, stderr) => resolve({ out: (stdout || "") + (stderr || ""), ok: !error }));
    child.stdin.end(stdin ?? "");
  });
}

// step-cards (AGENTBOX_CARDS=1): the card rides in every call: what the model expects and why, and what it learned
// from the last result (written as text, LFM ended on the card instead of calling: ladder-1m cards-1..3, 0-1/5)
export const CARD_FIELDS = {
  learned: { type: "string", description: "What the last result showed, one line: confirmed / refuted / new - the fact" },
  hypothesis: { type: "string", description: "The one thing you believe that this call can prove wrong" },
  expect: { type: "string", description: "What this call will show if you are right" },
};
// optional: required card fields cost a turn per forgotten card (ladder-1m cards-6: 20 calls refused); step-cards notes
// a missing card in the result instead
export const withCard = (params) => ({ ...params, properties: { ...params.properties, ...CARD_FIELDS } });

export function installSmallTools(pi, opts = options()) {
  if (opts.mode === "off") return;
  for (const t of TOOLS) {
    pi.registerTool({
      name: t.name, label: t.label, description: t.description, parameters: opts.cards ? withCard(t.parameters) : t.parameters, defaultActive: false,
      prepareArguments: raw => prepare(t.name, raw),
      async execute(_id, params, signal, _update, ctx) {
        const cwd = ctx?.cwd ?? process.cwd();
        const p = prepare(t.name, params, cwd);
        const edit = ["create_file", "replace_lines", "insert_lines"].includes(t.name);
        // ladder-2m step-5 slug-two-files: 12 rewrites of a 4-line file each broke its docstring's quoting; each was written,
        // so the file never compiled again. A file that compiles is not overwritten with one that does not.
        if (opts.step && edit && /\.py$/.test(String(p.path ?? ""))) {
          const old = readText(cwd, p.path), next = old != null ? contentAfter(t.name, p, old) : null;
          if (old != null && next != null && !pySyntaxError(old)) {
            const err = pySyntaxError(next);
            if (err) return { isError: true, content: [{ type: "text", text: `NOT written: ${p.path} would not compile (${err}). The file is unchanged and still compiles. Change only the lines that need it (replace_lines with the line numbers from view_file), and check the quotes and brackets of those lines.` }] };
          }
        }
        const r = await runLt(opts.lt, cwd, t.args(p), t.stdin?.(p), signal);
        let out = r.out;
        if (opts.step && edit && r.ok) {   // the edit's result is what the tests say now
          const tr = await runLt(opts.lt, cwd, ["test"], "", signal);
          const tail = tr.out.trim().slice(-2500);
          out = `${out.trim()}\n\nTests after this edit (run by the harness):\n${tail}`;
        }
        const text = out.length > LIMIT ? out.slice(0, LIMIT) + `\n[... ${out.length - LIMIT} more characters]` : out;
        return { content: [{ type: "text", text: text.trim() || "(no output)" }], details: { ok: r.ok }, ...(r.ok ? {} : { isError: true }) };
      },
    });
  }
  let on = false;
  // ladder-1m cards-9 (LFM): "cd <the run folder> && python3 -m unittest" (a folder above the task folder, or its path cut
  // off) ran the tests in the wrong place three times in a row; such a cd goes to the task folder, as lt does for paths
  pi.on("tool_call", (event, ctx) => {
    if (!on || event?.toolName !== "bash" || typeof event?.input?.command !== "string") return undefined;
    const root = ctx?.cwd;
    if (!root) return undefined;
    event.input.command = event.input.command.replace(/(^|[;&|\n]\s*)cd\s+("[^"]+"|'[^']+'|[^\s;&|]+)/g, (m, pre, raw) => {
      const dir = raw.replace(/^["']|["']$/g, "").replace(/\/+$/, "");
      const above = isAbsolute(dir) && dir !== root && (root.startsWith(dir + sep) || root.startsWith(dir));
      return above ? `${pre}cd ${root}` : m;
    });
    return undefined;
  });

  pi.on("before_agent_start", (_event, ctx) => {
    const id = String(ctx?.model?.id ?? "");
    on = false;
    if (!existsSync(opts.lt)) return undefined;
    if (opts.mode === "on" || (opts.mode === "auto" && SMALL.some(r => r.test(id)))) { // keep tools other parts added (step-cards' plan); drop only pi's read/edit/write
      const kept = (pi.getActiveTools?.() ?? []).filter(t => !["read", "edit", "write", "bash", ...TOOL_NAMES].includes(t));
      pi.setActiveTools([...TOOL_NAMES, "bash", ...kept]); on = true; }
    return undefined;
  });
  // #99: LFM cd'd to the folder above the task folder; the sandbox said "Operation not permitted" and nothing more
  pi.on("tool_result", (event, ctx) => {
    if (!on || event?.toolName !== "bash" || !event.isError || !ctx?.cwd) return undefined;
    const root = resolve(ctx.cwd);
    const out = [...String(event?.input?.command ?? "").matchAll(/(?:^|[;&|\n]\s*)cd\s+("[^"]+"|'[^']+'|[^\s;&|]+)/g)]
      .map(m => m[1].replace(/^["']|["']$/g, "")).filter(d => isAbsolute(d) && !(resolve(d) + sep).startsWith(root + sep));
    if (!out.length) return undefined;
    return { content: [...(event.content || []), { type: "text", text: `\n(This command cd'd to ${out[0]}, outside the task folder. The task folder is ${root}: run commands there, with paths relative to it.)` }] };
  });
}
