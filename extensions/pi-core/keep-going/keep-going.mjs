// keep-going: a turn that hits the output limit is not the end of the task, and the models that overthink get the
// rules that stopped it (agentbox 0.3.0, 2026-12-03).
//
// - Every model. pi ends a task when the model's turn stops without a tool call, including a turn cut by the output
//   limit (stopReason "length"): the model thought until the limit, never acted, and the task was graded on files it had
//   barely touched. Inkling 2 Mini 3-bit, agentic-v4 ics-recurrence and agentic-v6 regex-engine (2026-12-03): two tool
//   calls, then a third turn of ~28k output tokens that ended at the limit with no answer; 1/11 and 1/32 hidden tests.
//   Now such a turn is followed by a note to act on what it has (up to maxNudges times per task).
// - Models with a measured gain get two rules at the end of the system prompt (overthink bench, 2026-11-27..29, Inkling
//   2 Mini on 3 tasks that overthinking lost; base 2/3 and 24/34 hidden tests in two runs):
//     "Thinking budget": 3/3 and 34/34 in three runs; all 5 hard tasks 80% -> 98%; agentic-v1 same score with 0.49x the
//       tokens; home benches unchanged.
//     "Ship, then improve" (doubt is answered by running code): 3/3 and 34/34 in two runs.
//   Rules that did worse are not here: "trust your first approach" 2/3, tests-first 2/3, one point at a time 2/3.
// - 0.3.1 (2026-12-03): the note carries the end of the cut turn's thinking. Inkling 2 Mini 3-bit on agentic-v6 with
//   0.3.0: after each note it read the same files again and thought the same ~100k characters over (regex-engine three
//   times, cron-dst twice), because a turn cut at the limit leaves nothing behind. With its own notes it picks up from
//   there. Only the end (CARRY characters): the model's conclusions come last. (The guard's 40k-character thinking cap,
//   with or without carried thinking or a summary, did worse in the overthink bench: 0-1/3 solved against 3/3; not used.)

export const LENGTH_NUDGE = "Your last turn ran out of output space before you acted, so nothing from it reached the files. " +
  "Do not start planning again. Take the next concrete step now with a tool: write the code you have in mind into the file " +
  "(a rough draft is fine), run the tests, then fix what fails.";

export const CARRY = 4000;   // characters of the cut turn's thinking that go back with the note (0 = none)

export function lengthNote(thinking, carry = CARRY, lead = LENGTH_NUDGE) {
  const tail = carry > 0 ? String(thinking || "").trim().slice(-carry).trim() : "";
  return tail ? `${lead}\n\nWhere your thinking had got to when it was cut (its last part):\n<thinking-so-far>\n${tail}\n</thinking-so-far>\nPick up from there and act: do not read the files again unless you must.` : lead;
}

// 2026-12-04 (bench failure review): Inkling 3-bit on agentic-v6 regex-engine probed Python's re module for 4 hours, 41
// bash calls, and never wrote the file it was asked to make (cron-dst and the 0.3.0 runs the same: no write or edit at all).
// After DRAFT_AFTER tool calls with nothing written, the tool's result carries a note to write a first version now (twice
// per task at most: at DRAFT_AFTER and at twice that).
export const DRAFT_AFTER = 20;
export const draftNote = n => `[keep-going] ${n} tool calls so far and nothing written yet. If this task asks for code or files, ` +
  "write a first version into the file now (a rough draft is fine), run the tests, then improve it. Probing more will not " +
  "settle what a running draft shows you.";

// 2026-12-05 (auto-harness a0 review): Inkling 2 Mini 3-bit on MLX (~9 tokens/s) spent 1855-1875 s of a 2400 s task in
// ONE thinking turn (16k tokens, cut at the output limit) on two agentic-v4 tasks; the length note above came with ~9
// minutes left, and both timed out at 1/11 and 1/13 hidden tests with nothing written. On a slow model the output limit
// is a time sink, so a turn that has only thought (no tool call, no answer text) for TURN_SECONDS is stopped and gets
// the same note with the end of its thinking. Counted with the length notes (maxNudges). Fast models reach the output
// limit long before this, so it only changes slow ones.
export const TURN_SECONDS = 600;
export const TIME_NUDGE = "Your last turn thought for a long time without acting, so it was stopped and nothing from it " +
  "reached the files. Do not start planning again. Take the next concrete step now with a tool: write the code you have in " +
  "mind into the file (a rough draft is fine), run the tests, then fix what fails.";

// 2026-12-05 (auto-harness a1 review): the note alone did not make Inkling 3-bit on MLX act. On agentic-v2 and agentic-v4
// it was cut at TURN_SECONDS once or three times in a row, and after each note it thought for another full TURN_SECONDS
// and wrote nothing until the task timed out (thinking level "high"). A shorter second cut did worse (a2, reverted). Now a
// time cut also lowers pi's thinking level to CUT_THINKING until the model's next tool result, then the level it had
// comes back; a new request from the person also brings it back.
export const CUT_THINKING = "low";

export const RULES = {
  budget: "## Thinking budget\nThink at most about 300 words before each action. Long thinking is wasted: you lose it " +
    "when the turn ends. If a question needs more than that, write code or a quick script that answers it instead.",
  terse: "## Be terse\nKeep your reasoning short: decide and act with a tool call instead of deliberating. Answers and " +
    "summaries in one or two lines; code without commentary around it.",
  // 2026-12-08 (Flint 1.1 agentic failures, fast screen + smoke): forth spent 335 of 600 s looking for the hidden tests
  // (curl to exercism, find /, grep -r), money-multicurrency 3 of 9 calls searching the disk for a reference; calc-evaluator
  // lost a spec test to a denied /tmp write, forth tripped on macOS's missing `timeout`.
  local: "## Work inside the task\nEverything you need is in the task and the workspace. Hidden tests and reference " +
    "solutions are not on this machine or on the network: do not search the disk (find /, grep -r /) or the web for them. " +
    "Put scratch files in the workspace (/tmp may be read-only). macOS has no `timeout` command.",
  // 2026-12-08: calc-evaluator passed its one visible test and lost 2 hidden ones to a bug any function call with two
  // arguments shows (min(4, 9)); forth passed the visible 3 and lost 5 hidden on spec cases it never tried.
  spec: "## Test the spec, not only the sample\nThe visible tests are a sample; the grader checks every requirement " +
    "and example in the task. Once they pass, write one assert per requirement or example from the task into a test " +
    "file in the workspace, run it, and fix what fails.",
  ship: "## Ship, then improve\nYou are an experienced engineer who ships. An imperfect draft that runs beats a perfect " +
    "plan: write the draft, run the tests, fix what fails. Doubt is answered by running code, not by thinking longer.",
};

export const PROFILES = [
  { id: "inkling", match: model => /^inkling(?::|-|$)/i.test(model ?? ""), rules: ["budget", "ship"] },
  // 2026-12-07 (owner: "Flint 1.1 seems like the superior choice ... make its answers terse, like we did for other models";
  // "run smoke tests with all the improvements that we found out for the inklings 2 model"): Inkling's two rules plus terse
  // (agentbench's TERSE style); Flint's quick check wrote 396 tokens an answer against Inkling's ~165
  // 2026-12-08 (Flint 1.1 transcripts, agentic-v4/v5/v6): it ignores the 300-word budget by 15-40x (thinking turns of
  // 250-650 s, 22-86k characters) and makes only 7-12 tool calls a task, so the turn cut at 600 s and the draft note at
  // 20 calls never fired; money-multicurrency and regex-engine ended with nothing written. Flint gets a 300 s turn cut,
  // the draft note after 6 calls, and the local and spec rules.
  { id: "flint", match: model => /^flint(?::|-|$)/i.test(model ?? ""), rules: ["terse", "budget", "ship", "local", "spec"],
    turnSeconds: 300, draftAfter: 6 },
  // 2026-12-09: LFM2.5 (Liquid AI): the compact prompt above in place of pi's preamble
  { id: "lfm", match: model => /^lfm/i.test(model ?? ""), rules: [], compact: true, emptyIsCall: true, callsInThinking: true, jsonCommands: true, verify: true },
];

// 2026-12-09 (LFM2.5-8B-A1B, Liquid AI): under pi's coding prompt it wrote its tool calls as JSON text in the agent-terminal
// style it was trained on ({"commands": [{"keystrokes": "ls -la\n"}]}, {"analysis": ...}, {"edit": {...}}), so pi ended
// the task on its first or second turn: 0 of 20 agentic tasks. Native tool calls on the first turns of six tasks (Ollama):
// pi's prompt 4/12; this compact prompt in its place 14/18 (other compact wordings 9-14/18; adding the edit format and
// stay-in-the-folder rules: 12/18). pi's generic preamble (its intro, <tools>, <rules>, <docs>) is replaced; whatever
// follows it (the folder, project context, appended rules such as mini's) stays.
export const COMPACT = cwd => `You are a coding agent. Current folder: ${cwd}\nUse the tools to do the task. Do not describe a ` +
  "plan; call a tool. When the tests pass, reply with a short summary.";
const PI_INTRO = /^You are an expert coding assistant operating inside pi[^\n]*\n+/;

export function compactPrompt(model, prompt, cwd = process.cwd()) {
  if (typeof prompt !== "string" || !PROFILES.find(p => p.match(model))?.compact) return null;
  const folder = prompt.match(/<cwd>\n([^\n]*)\n<\/cwd>/)?.[1] ?? cwd;
  const body = prompt.replace(PI_INTRO, "").replace(/<(tools|rules|docs)>[\s\S]*?<\/\1>\n*/g, "").trim();
  return `${COMPACT(folder)}\n\n${body}`.trim();
}

// The same models, on any turn: a reply that is a tool call or a plan written as JSON, or empty, is not an answer. pi
// would end the task on it; the turn is asked again instead (a note in the session, counted with the other notes,
// maxNudges), and the reply and the note are left out of the model's later requests (see the context handler).
const TEXT_CALL_START = "Your last reply was a tool call or a plan written as text, so nothing ran and nothing changed. ";
// the note names the tools the model has (#98: LFM had view_file, replace_lines...; the note said read, edit)
export const textCallNudge = tools => !tools?.length ? TEXT_CALL_NUDGE : TEXT_CALL_START +
  `Do not write JSON or a plan. Make the next step now as a real tool call (${tools.length > 1 ? tools.slice(0, -1).join(", ") + " or " + tools.at(-1) : tools[0]}).`;
export const TEXT_CALL_NUDGE = "Your last reply was a tool call or a plan written as text, so nothing ran and nothing changed. " +
  "Do not write JSON or a plan. Make the next step now as a real tool call (read, bash, edit or write).";
// 2026-12-09 #97: the engine (Ollama's llama-server) answers a tool call the model broke with a 500; pi retries the same
// request and ends the task. These errors are the model's output, so the task goes on with this note (3 times at most).
export const BROKEN_CALL_NUDGE = "Your last tool call was cut off or malformed, so it did not run. " +
  "Make it again as one complete tool call with short arguments (change a few lines at a time).";
export const BROKEN_CALL = /invalid tool call arguments|does not match the expected [\w-]+ format|failed to parse tool call/i;
const BROKEN_RETRIES = 3;
// pi's tools and small-tools' (the line-number tools LFM gets in their place)
const PI_TOOLS = new Set(["read", "bash", "edit", "write", "grep", "find", "ls",
  "view_file", "replace_lines", "insert_lines", "create_file", "find_text", "run_tests"]);
const PLAN_KEYS = new Set(["commands", "keystrokes", "analysis", "plan", "tool", "tool_name", "arguments"]);

// LFM's native call list, `[name(key=value, ...), ...]` with Python literals (strings in ' " or triple quotes, numbers,
// True/False/None, lists, dicts). Keyword arguments only. Returns [{name, arguments}] or null when it is not exactly that.
export function parsePythonicCalls(src) {
  const s = String(src ?? ""); let i = 0;
  const ws = () => { while (i < s.length && /\s/.test(s[i])) i++; };
  const fail = () => { throw 0; };
  const eat = ch => { ws(); if (s[i] !== ch) fail(); i++; };
  const ident = () => { ws(); const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(i)); if (!m) fail(); i += m[0].length; return m[0]; };
  const ESC = { n: "\n", t: "\t", r: "\r", "\\": "\\", "'": "'", '"': '"', "0": "\0", b: "\b", f: "\f" };
  const str = () => {
    const q = s.startsWith("'''", i) || s.startsWith('"""', i) ? s.slice(i, i + 3) : s[i]; i += q.length; let out = "";
    for (;;) {
      if (i >= s.length) fail();
      if (s.startsWith(q, i)) { i += q.length; return out; }
      const c = s[i++];
      if (c !== "\\") { if (c === "\n" && q.length === 1) fail(); out += c; continue; }
      const e = s[i++];
      if (e === "u" || e === "x") {
        const n = e === "u" ? 4 : 2, h = s.slice(i, i + n);
        if (h.length !== n || !/^[0-9a-fA-F]+$/.test(h)) fail();
        out += String.fromCharCode(parseInt(h, 16)); i += n;
      } else if (e === "\n") { /* line continuation */ }
      else out += e in ESC ? ESC[e] : "\\" + e;
    }
  };
  const value = () => {
    ws(); const c = s[i];
    if (c === "'" || c === '"') return str();
    if (c === "[" || c === "(") {
      const close = c === "[" ? "]" : ")"; i++; const a = []; ws();
      while (s[i] !== close) { a.push(value()); ws(); if (s[i] === ",") { i++; ws(); } else if (s[i] !== close) fail(); }
      i++; return a;
    }
    if (c === "{") {
      i++; const o = {}; ws();
      while (s[i] !== "}") {
        const k = value(); if (typeof k !== "string") fail(); eat(":"); o[k] = value(); ws();
        if (s[i] === ",") { i++; ws(); } else if (s[i] !== "}") fail();
      }
      i++; return o;
    }
    const m = /^-?\d+(\.\d+)?([eE][-+]?\d+)?/.exec(s.slice(i)); if (m) { i += m[0].length; return Number(m[0]); }
    const w = ident(); if (w === "True") return true; if (w === "False") return false; if (w === "None") return null; fail();
  };
  try {
    eat("["); const calls = []; ws();
    while (s[i] !== "]") {
      const name = ident(); eat("("); const args = {}; ws();
      while (s[i] !== ")") { const k = ident(); eat("="); args[k] = value(); ws(); if (s[i] === ",") { i++; ws(); } else if (s[i] !== ")") fail(); }
      i++; calls.push({ name, arguments: args }); ws();
      if (s[i] === ",") { i++; ws(); } else if (s[i] !== "]") fail();
    }
    i++; ws(); if (i !== s.length || !calls.length) fail();
    return calls;
  } catch { return null; }
}

const CALL_IN_THINKING = /<\|tool_call_start\|>([\s\S]*?)<\|tool_call_end\|>\s*$/;
// An assistant message with no call and no text whose thinking ends with a complete native call of a known tool: the
// engine (Ollama with LFM, #95) left the call in the thinking field. Returns the repaired message, or null.
export function callFromThinking(message, tools = PI_TOOLS) {
  const parts = Array.isArray(message?.content) ? message.content : [];
  if (message?.role !== "assistant" || parts.some(c => c?.type === "toolCall")) return null;
  if (parts.some(c => c?.type === "text" && String(c.text ?? "").trim())) return null;
  const ti = parts.findIndex(c => c?.type === "thinking" && CALL_IN_THINKING.test(c.thinking ?? ""));
  if (ti < 0) return null;
  const m = CALL_IN_THINKING.exec(parts[ti].thinking);
  const calls = parsePythonicCalls(m[1]);
  if (!calls || !calls.every(c => tools.has(c.name))) return null;
  const stamp = Date.now().toString(36);
  const content = parts.map((c, k) => k === ti ? { ...c, thinking: c.thinking.slice(0, m.index).trimEnd() } : c)
    .filter(c => !(c?.type === "text" && !String(c.text ?? "").trim()));
  calls.forEach((c, k) => content.push({ type: "toolCall", id: `kg_${stamp}_${k}`, name: c.name, arguments: c.arguments }));
  return { ...message, content, stopReason: "toolUse" };
}

// 2026-12-10 #98: LFM's fallback when it does not call a tool is a terminal-agent reply,
// {"analysis", "plan", "commands": [{"keystrokes": "cat events.py\n"}]} (or "tool_calls"; entries naming a tool with its
// arguments). The commands say exactly what to run. Shell lines in a row become one bash call (the format means one shell
// session, so a "cd" carries over); an entry naming a known tool becomes that call. Anything unclear: null.
export function callsFromJson(text, tools = PI_TOOLS) {
  let t = String(text ?? "").trim();
  const fence = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  if (fence) t = fence[1];
  if (!t.startsWith("{")) return null;
  let d;
  try { d = JSON.parse(t); } catch { return null; }
  if (!d || typeof d !== "object" || Array.isArray(d)) return null;
  let list = d.commands ?? d.tool_calls ?? d.tool_call;
  if (list && !Array.isArray(list)) list = [list];
  if (!Array.isArray(list) || !list.length) return null;
  const calls = [], shell = [];
  const flush = () => { if (shell.length) { calls.push({ name: "bash", arguments: { command: shell.join("\n") } }); shell.length = 0; } };
  const line = v => typeof v === "string" && v.trim() ? v.replace(/\s+$/, "") : null;
  for (const e of list) {
    if (!e || typeof e !== "object" || Array.isArray(e)) return null;
    const name = e.tool_name ?? e.name ?? e.tool;
    const args = e.arguments ?? e.args;
    if (name === "bash") {
      const cmd = line(e.command) ?? line(e.keystrokes) ?? line(args) ?? line(args?.command);
      if (!cmd) return null;
      shell.push(cmd);
    } else if (name !== undefined) {
      if (typeof name !== "string" || !tools.has(name) || (args !== undefined && (typeof args !== "object" || Array.isArray(args) || !args))) return null;
      flush(); calls.push({ name, arguments: args ?? {} });
    } else {
      const cmd = line(e.keystrokes) ?? line(e.command);
      if (!cmd) return null;
      shell.push(cmd);
    }
  }
  flush();
  if (calls.some(c => !tools.has(c.name))) return null;
  return calls;
}

// #99: tool names LFM made up, each plainly one of its tools (sent there only when the model has that tool and not the name)
export const TOOL_ALIASES = {
  edit_lines: "replace_lines", fix_lines: "replace_lines", edit_file: "replace_lines", replace: "replace_lines",
  read_file: "view_file", view: "view_file", cat: "view_file", open_file: "view_file",
  find_lines: "find_text", grep: "find_text", search: "find_text", find: "find_text",
  write_file: "create_file", add_lines: "insert_lines", test: "run_tests", run_test: "run_tests",
};
function renameCalls(message, tools) {
  const parts = Array.isArray(message?.content) ? message.content : [];
  let changed = false;
  const content = parts.map(c => {
    if (c?.type !== "toolCall" || tools.has(c.name)) return c;
    const to = TOOL_ALIASES[c.name];
    if (!to || !tools.has(to)) return c;
    changed = true;
    return { ...c, name: to };
  });
  return changed ? { ...message, content, renamed: true } : null;
}

// an assistant reply that is only a JSON command list (no tool call) -> the same reply with those calls in place of the text
function jsonToCalls(message, tools) {
  const parts = Array.isArray(message?.content) ? message.content : [];
  if (message?.role !== "assistant" || parts.some(c => c?.type === "toolCall")) return null;
  const text = parts.filter(c => c?.type === "text").map(c => c.text || "").join("\n");
  const calls = callsFromJson(text, tools);
  if (!calls) return null;
  const stamp = Date.now().toString(36);
  const content = parts.filter(c => c?.type !== "text");
  calls.forEach((c, k) => content.push({ type: "toolCall", id: `kj_${stamp}_${k}`, name: c.name, arguments: c.arguments }));
  return { ...message, content, stopReason: "toolUse", fromJson: true };
}

// only tool-argument names: {"port": 8080} or {"summary": ...} can be a real answer (LFM also answers people in mini)
const ARG_KEYS = new Set(["path", "file", "file_path", "filepath", "filename", "files", "cwd", "dir", "directory", "start", "end",
  "start_line", "end_line", "line", "lines", "after", "command", "cmd", "content", "new_text", "old_text", "pattern", "relative_path", "view_file_path"]);
const argKeysOnly = keys => keys.length > 0 && keys.every(k => ARG_KEYS.has(k.toLowerCase()));

export function textCall(text, emptyToo = true) {
  let t = String(text ?? "").trim();
  if (!t) return emptyToo;
  if (/<\|tool_call_(start|end)\|>/.test(t)) return true;   // LFM's native call markers in the text: a mangled call (#96)
  // the whole reply is a patch (```diff or ---/+++ headers): the change was written out, not made (LFM, #95)
  if (emptyToo && /^(```(diff|patch)\s*\n)?(--- \S+\n\+\+\+ \S+|diff --git )/.test(t)) return true;
  const fence = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  if (fence) t = fence[1];
  if (!t.startsWith("{")) return false;
  let d;
  // broken JSON that opens with a tool or plan key: {"edit": [..., or {"edit", "path": ... (#95)
  try { d = JSON.parse(t); } catch {
    if (/^\{\s*"(commands|keystrokes|analysis|plan|diff|read|bash|edit|write|grep|find|ls)("\s*[:,]|\()/.test(t)) return true;
    // LFM (#101): {"path": "config.py", 'start': 1} -- a broken object of tool-argument keys
    return emptyToo && argKeysOnly([...t.matchAll(/(?:^\{|,)\s*["'](\w+)["']\s*:/g)].map(m => m[1]));
  }
  if (!d || typeof d !== "object" || Array.isArray(d)) return false;
  const keys = Object.keys(d);
  // LFM (#101): an object of tool-argument keys only ({"cwd", "files"}, {"start", "end"}) is a call, not an answer
  if (emptyToo && argKeysOnly(keys)) return true;
  if (emptyToo && keys.some(k => k === "diff" || k === "patch")) return true;   // a patch in JSON, alone or with a summary (#95)
  // #95: {"edit", "bash"}; #96: {"read": "<path>", "limit": 50} (a tool name first, its arguments after)
  return keys.some(k => PLAN_KEYS.has(k)) || (keys.length > 0 && PI_TOOLS.has(keys[0]));
}

export function options(env = process.env) {
  const n = Number(env.PI_KEEP_GOING_MAX_NUDGES);
  return {
    maxNudges: Number.isFinite(n) && n >= 0 ? n : 3,
    carry: Number.isFinite(Number(env.PI_KEEP_GOING_CARRY)) && env.PI_KEEP_GOING_CARRY !== undefined && env.PI_KEEP_GOING_CARRY !== "" ? Number(env.PI_KEEP_GOING_CARRY) : CARRY,
    rules: (env.PI_KEEP_GOING_RULES ?? "auto").trim(),   // auto (by model) | off | a comma list of rule names
    compact: (env.PI_KEEP_GOING_COMPACT ?? "auto").trim() !== "off",
    // turns asked again after a call written as text, per task (each is one more request; the reply is hidden)
    textRetries: Number.isFinite(Number(env.PI_KEEP_GOING_TEXT_RETRIES)) && env.PI_KEEP_GOING_TEXT_RETRIES ? Number(env.PI_KEEP_GOING_TEXT_RETRIES) : 8,   // the compact prompt for models whose profile asks for it
    draftSet: !!env.PI_KEEP_GOING_DRAFT_AFTER,
    turnSet: env.PI_KEEP_GOING_TURN_SECONDS !== undefined && env.PI_KEEP_GOING_TURN_SECONDS !== "",
    draftAfter: Number.isFinite(Number(env.PI_KEEP_GOING_DRAFT_AFTER)) && env.PI_KEEP_GOING_DRAFT_AFTER ? Number(env.PI_KEEP_GOING_DRAFT_AFTER) : DRAFT_AFTER,   // 0 = off
    // seconds a turn may only think before it is stopped and told to act (0 = off)
    turnMs: (env.PI_KEEP_GOING_TURN_SECONDS !== undefined && env.PI_KEEP_GOING_TURN_SECONDS !== "" && Number(env.PI_KEEP_GOING_TURN_SECONDS) >= 0
      ? Number(env.PI_KEEP_GOING_TURN_SECONDS) : TURN_SECONDS) * 1000,
    // thinking level after a turn-time cut, until the next tool result ("keep" or "" = leave the level alone)
    cutThinking: env.PI_KEEP_GOING_CUT_THINKING === undefined ? CUT_THINKING
      : ["", "keep"].includes(env.PI_KEEP_GOING_CUT_THINKING.trim()) ? "" : env.PI_KEEP_GOING_CUT_THINKING.trim(),
  };
}

// A profile's own turn cut and draft point, unless the environment chose them.
export function tuned(model, opts) {
  const p = PROFILES.find(x => x.match(model));
  return { ...opts,
    turnMs: !opts.turnSet && p?.turnSeconds !== undefined ? p.turnSeconds * 1000 : opts.turnMs,
    draftAfter: !opts.draftSet && p?.draftAfter !== undefined ? p.draftAfter : opts.draftAfter };
}

// 2026-12-08: Flint writes files with bash (cat > f <<EOF, tee, sed -i), which the draft note did not count as writing.
// 2026-12-10 #100: 14 of 20 LFM tasks ended with changes no passing test run had checked (often one write, then "done").
export const VERIFY_NUDGE = "You changed files and have not run the tests since, or they failed. Run the tests now; " +
  "finish only when they pass (fix what fails first).";
const verifyNote = tools => tools?.has("run_tests") ? VERIFY_NUDGE.replace("Run the tests now", "Run the tests now with run_tests") : VERIFY_NUDGE;
const TEST_RUN = /\b(unittest|pytest|py\.test)\b|\b(npm|yarn|pnpm|go|cargo)\s+test\b/;
const WRITE_TOOLS = new Set(["write", "edit", "replace_lines", "insert_lines", "create_file"]);
const VERIFY_NUDGES = 3;
const RUNAWAY_CHARS = 6000;
export const BASH_WRITE = /(^|[^0-9&>])>>?\s*(?!&|\/dev\/)[^\s|&;]|\btee\b|\bsed\s+(-\w*\s+)*-i|\b(cp|mv|touch|mkdir|patch)\s|\bopen\([^)]*['"][wa]/;

export function rulesFor(model, opts = options()) {
  if (opts.rules === "off") return [];
  if (opts.rules !== "auto") return opts.rules.split(",").map(s => s.trim()).filter(r => RULES[r]);
  return PROFILES.find(p => p.match(model))?.rules ?? [];
}

const modelId = ctx => ctx?.model?.id ?? ctx?.model?.name ?? "";

import { budgetStopped } from "../execution-budget/budget.mjs";
import { traceDecision } from "../../../lib/trace.mjs";

export function installKeepGoing(pi, base = options(), { now = () => Date.now() } = {}) {
  let opts = base;
  let lastText = "", lastCalled = false, profile = null, retries = 0, broken = 0, lastError = "", unchecked = false, verifies = 0;
  let lastStop = null, lastThinking = "", nudges = 0, calls = 0, wrote = false, drafts = 0;
  let turnStart = null, acting = false, streamed = "", cut = false, resending = false, savedLevel = null;
  let replyText = "", runaway = false;   // LFM: the reply streamed so far, and whether it was stopped as a runaway JSON plan
  const restoreLevel = () => {
    if (savedLevel === null) return;
    try { pi.setThinkingLevel?.(savedLevel); } catch {}
    savedLevel = null;
  };
  const workerContinuation = () => {
    const claim = {};
    pi.events?.emit?.("agentbox:worker-continuation", claim);
    return claim.resume;
  };
  const activeTools = () => { try { const a = pi.getActiveTools?.(); return Array.isArray(a) && a.length ? new Set(a) : null; } catch { return null; } };
  pi.on("agent_start", () => { lastStop = null; });
  pi.on("before_agent_start", (event, ctx) => {
    if (resending) resending = false;   // keep-going's own follow-up: the same task, same counts
    else { nudges = 0; calls = 0; wrote = false; drafts = 0; retries = 0; broken = 0; unchecked = false; verifies = 0; restoreLevel(); }
    opts = tuned(modelId(ctx), base);
    profile = PROFILES.find(p => p.match(modelId(ctx)));
    const rules = rulesFor(modelId(ctx), opts);
    if (typeof event?.systemPrompt !== "string") return undefined;
    const compact = opts.compact ? compactPrompt(modelId(ctx), event.systemPrompt) : null;
    if (compact) traceDecision("keep-going", "compact_prompt", { model: modelId(ctx) });
    if (!rules.length && !compact) return undefined;
    const prompt = compact ?? event.systemPrompt;
    return { systemPrompt: rules.length ? `${prompt}\n\n${rules.map(r => RULES[r]).join("\n\n")}` : prompt };
  });
  // The turn-time cut: a turn that has streamed only thinking for opts.turnMs is aborted (agent_settled sends the note).
  pi.on("message_start", event => {
    if (event?.message?.role !== "assistant") return;
    turnStart = now(); acting = false; streamed = ""; replyText = "";
  });
  pi.on("message_update", (event, ctx) => {
    const s = event?.assistantMessageEvent;
    if (!s || cut || turnStart === null) return;
    // 2026-12-10 ladder-1m: LFM's reply was a JSON plan that never closed (22,675 characters in 60 s)
    if (profile?.jsonCommands && s.type === "text_delta" && typeof s.delta === "string" && retries < opts.textRetries) {
      replyText += s.delta;
      const t = replyText.trimStart();
      if (t.startsWith("{") && (t.length > RUNAWAY_CHARS ||
          (t.match(/"plan"\s*:/g) || []).length >= 2 || (t.match(/"analysis"\s*:/g) || []).length >= 2)) {
        cut = true; runaway = true;
        traceDecision("keep-going", "runaway_json_cut", { chars: t.length });
        try { ctx?.abort?.(); } catch {}
        return;
      }
    }
    if (s.type === "thinking_delta" && typeof s.delta === "string") {
      if (opts.carry > 0) streamed = (streamed + s.delta).slice(-opts.carry);
    } else if (/^(toolcall|text)_/.test(s.type || "")) acting = true;
    if (acting || !opts.turnMs || nudges >= opts.maxNudges || now() - turnStart < opts.turnMs) return;
    cut = true;
    traceDecision("keep-going", "turn_cut", { elapsed_ms: now() - turnStart, nudges });
    try { ctx?.abort?.(); } catch {}
  });
  pi.on("agent_settled", (event, ctx) => {
    if (!cut) return;
    cut = false; turnStart = null;
    if (budgetStopped() || !event?.aborted) { runaway = false; return; }
    const resumeWorker = workerContinuation();
    if (resumeWorker) {
      runaway = false; streamed = ""; lastThinking = "";
      traceDecision("keep-going", "worker_deadline_handoff", {});
      return resumeWorker(ctx);
    }
    if (runaway) {
      runaway = false; retries++; lastStop = null; resending = true;
      const content = textCallNudge(activeTools() && [...activeTools()]);
      traceDecision("keep-going", "resume", { retries, content });
      pi.sendUserMessage?.(content);
      return;
    }
    nudges++; lastStop = null; resending = true;
    if (opts.cutThinking && savedLevel === null) {
      try {
        const level = pi.getThinkingLevel?.();
        if (level && level !== "off" && level !== opts.cutThinking) { savedLevel = level; pi.setThinkingLevel?.(opts.cutThinking); }
      } catch {}
    }
    const content = lengthNote(streamed, opts.carry, TIME_NUDGE); streamed = ""; lastThinking = "";
    traceDecision("keep-going", "resume", { nudges, content });
    pi.sendUserMessage?.(content);
  });
  pi.on("message_end", event => {
    if (event?.message?.role !== "assistant") return;
    const active = activeTools();
    const repaired = (profile?.callsInThinking ? callFromThinking(event.message, active ?? PI_TOOLS) : null) ??
      (profile?.jsonCommands ? jsonToCalls(event.message, active ?? PI_TOOLS) : null) ??
      (profile?.jsonCommands && active ? renameCalls(event.message, active) : null);
    if (repaired) {
      traceDecision("keep-going", repaired.fromJson ? "calls_from_json" : repaired.renamed ? "renamed_calls" : "call_from_thinking", { calls: repaired.content.filter(c => c.type === "toolCall").map(c => c.name) });
      lastStop = "toolUse"; lastText = ""; lastCalled = true; lastThinking = "";
      const { fromJson, renamed, ...message } = repaired;
      return { message };
    }
    lastStop = event.message.stopReason ?? null;
    lastError = lastStop === "error" ? String(event.message.errorMessage ?? "") : "";
    const parts = event.message.content || [];
    lastText = parts.filter(c => c?.type === "text").map(c => c.text || "").join("\n");
    lastCalled = parts.some(c => c?.type === "toolCall");
    lastThinking = (event.message.content || []).filter(c => c?.type === "thinking").map(c => c.thinking || "").join("\n");
  });
  pi.on("tool_result", event => {
    calls++;
    restoreLevel();   // it acted: the thinking level it had before a turn-time cut
    if ((event?.toolName === "write" || event?.toolName === "edit") && !event.isError) wrote = true;
    const cmd = String(event?.input?.command ?? "");
    if (event?.toolName === "run_tests" || (event?.toolName === "bash" && TEST_RUN.test(cmd))) unchecked = !!event.isError;   // a failing run: still to fix
    else if ((WRITE_TOOLS.has(event?.toolName) && !event.isError) || (event?.toolName === "bash" && BASH_WRITE.test(cmd))) unchecked = true;
    if (event?.toolName === "bash" && !event.isError && BASH_WRITE.test(String(event?.input?.command ?? ""))) wrote = true;
    if (wrote || !opts.draftAfter || drafts >= 2 || calls < opts.draftAfter * (drafts + 1)) return undefined;
    drafts++;
    traceDecision("keep-going", "draft_nudge", { calls, drafts });
    return { content: [...(event.content || []), { type: "text", text: `\n${draftNote(calls)}` }] };
  });
  // 2026-12-09: the note alone rescued 0 of 12 (LFM copies its own JSON once it is in the conversation). Those replies and
  // their notes are left out of every later request, so the turn is asked again as if it had not happened.
  const textOf = m => (Array.isArray(m?.content) ? m.content : []).filter(c => c?.type === "text").map(c => c.text || "").join("\n");
  const hidden = m => (m?.role === "assistant" && !(m.content || []).some(c => c?.type === "toolCall") &&
      textCall(textOf(m), !!profile?.emptyIsCall)) ||
    (m?.role === "assistant" && m.stopReason === "error" && BROKEN_CALL.test(String(m.errorMessage ?? ""))) ||
    (m?.role === "custom" && m.customType === "keep-going" && String(m.content ?? "").startsWith(TEXT_CALL_START));
  pi.on("context", event => {
    const msgs = event?.messages;
    if (!Array.isArray(msgs) || !msgs.some(hidden)) return undefined;
    return { messages: msgs.filter(m => !hidden(m)) };
  });
  pi.on("agent_before_settle", event => {
    if (budgetStopped() || event?.continue || workerContinuation()) return undefined;
    if (event?.outcome === "error" && lastStop === "error" && BROKEN_CALL.test(lastError)) {
      if (broken >= BROKEN_RETRIES) return undefined;
      broken++; lastStop = null;
      traceDecision("keep-going", "broken_call_retry", { broken, error: lastError.slice(0, 200) });
      return { entries: [...(event.entries || []), { type: "custom_message", customType: "keep-going", content: BROKEN_CALL_NUDGE, display: true }], continue: true };
    }
    if (event?.outcome !== "completed") return undefined;
    // an empty reply only for the models that end tasks with one by mistake (LFM: 4 of 103 turns in #84); for others it
    // can be the normal end after their last tool call
    if (lastStop === "stop" && !lastCalled && textCall(lastText, !!profile?.emptyIsCall)) {
      if (retries >= opts.textRetries) return undefined;
      retries++; lastStop = null;
      traceDecision("keep-going", "text_call_retry", { retries, text: lastText.slice(0, 200) });
      return { entries: [...(event.entries || []), { type: "custom_message", customType: "keep-going", content: textCallNudge(activeTools() && [...activeTools()]), display: true }], continue: true };
    }
    if (profile?.verify && lastStop === "stop" && unchecked && verifies < VERIFY_NUDGES) {
      verifies++; lastStop = null;
      const content = verifyNote(activeTools());
      traceDecision("keep-going", "verify_nudge", { verifies });
      return { entries: [...(event.entries || []), { type: "custom_message", customType: "keep-going", content, display: true }], continue: true };
    }
    if (lastStop !== "length" || nudges >= opts.maxNudges) return undefined;
    nudges++; lastStop = null;
    const content = lengthNote(lastThinking, opts.carry); lastThinking = "";
    traceDecision("keep-going", "length_nudge", { nudges, content });
    return { entries: [...(event.entries || []), { type: "custom_message", customType: "keep-going", content, display: true }], continue: true };
  });
}
