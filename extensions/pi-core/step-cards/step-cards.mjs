import { readdirSync, readFileSync, statSync } from "node:fs";
import { join as joinPath } from "node:path";
import { traceDecision } from "../../../lib/trace.mjs";
// step-cards (owner, 2026-12-10): "make the card be the thinking". The model gets no hidden thinking (each reply starts
// with an empty one, PREFILL); what it writes before a tool call is a short card: a hypothesis it can be wrong about and
// what it expects to see. The harness keeps the rest: the goal, the todo list and its state, the facts learned so far,
// shown to the model every turn as a NOTEBOOK, so it never has to re-read or re-derive them. Old tool output is shortened
// (the notebook holds what was learned from it). Two wrong hypotheses in a row: the notebook says to step back.
//
// Why: LFM2.5-8B-A1B solves every 1-minute task and fails 3-minute ones; its thinking on those was 23% tracing examples
// by hand, 11% code written in its head, 13% the spec quoted back, and doubts guessed at instead of checked
// (agentbench benches/doubt_meter.py). It has the ability; it lacks the method.
// On with AGENTBOX_CARDS=1.

export const PREFILL = "<think>\n</think>\n";
const KEEP_RESULTS = 3;     // newest tool results kept whole
const SHORT = 300;          // older ones cut to this many characters

// no example calls written as text: LFM copied them and wrote its calls as JSON text (ladder-1m cards-4, 0/5)
export const METHOD = `## How to work: one small step at a time

Work like a scientist. Keep your thinking short: each step is one tool call that tests one idea.

- Start by calling the plan tool once with the goal and the todo list (every requirement, also ones no test checks). Then read the test file and run the tests.
- Each file and test tool asks for hypothesis (what you believe), expect (what the call will show if you are right) and learned (what the last result showed). Fill them in short.
- If you write your card as a JSON object instead, it must hold the call: a tool_call field with the tool's name and its arguments. A card without a call is a wasted turn.
- One failure or todo item at a time. Edit only once a result has shown where the problem is; make the smallest change; then run the tests.
- Never work out in your head what a tool can show you: run the test or read the file instead. A result that differs from your expect is the clue.
- Mark finished items with the plan tool (done). What plan returns is true: do not re-check it.
- Finish when the tests pass and every item is done, with a short summary.`;

// AGENTBOX_CARDS_PREFILL=0: keep the model's hidden thinking (LFM stopped making real tool calls after the empty thinking
// block: ladder-1m cards-1 and cards-2, 1/5 each, cards written as JSON text and no call)
// AGENTBOX_CARDS=1: the card rides in every tool call's arguments. AGENTBOX_CARDS=step: one tool, step, carries the
// card and the action; the harness runs the action and fills in what the result showed and whether it was expected
export const options = (env = process.env) => ({ on: ["1", "step"].includes(env.AGENTBOX_CARDS), step: env.AGENTBOX_CARDS === "step",
  prefill: env.AGENTBOX_CARDS_PREFILL !== "0" });

export const METHOD_STEP = `## How to work: one small step at a time
Work like a scientist. Keep your thinking short: each step tests one idea.
- Read the task's file and its test, then call the plan tool once with the goal and the todo list: what the finished
  code must do, one behaviour per item, from the task, the docstrings and the tests, also behaviour no test checks
  (not actions such as "run the tests"). Keep docstrings and comments: they are the spec.
- Then do every step by calling the step tool: hypothesis (what you believe), expect (what the result will show if you
  are right), tool (which tool to run) and args (its arguments). The harness runs the tool, shows you its output, and
  tells you whether your expectation matched. A surprise is the clue: the next hypothesis comes from it.
- Run the tests. Then one failure or todo item at a time. Edit only once a result has
  shown where the problem is; make the smallest change; then run the tests.
- Never work out in your head what a tool can show you: run the test or read the file instead.
- What the harness tells you (the notebook, the check) is true: do not re-check it.
- When the tests pass, mark the finished items with plan (done) and reply with a short summary.`;

const short = (t, n = 160) => { const x = String(t ?? "").replace(/\s+/g, " ").trim(); return x.length > n ? `${x.slice(0, n)}...` : x; };

// what python's unittest printed: how many ran, how many failed, and the first failure in one line
export function testSummary(out) {
  const t = String(out ?? "");
  const ran = t.match(/^Ran (\d+) tests?/m);
  if (!ran) return null;
  const f = t.match(/^FAILED \(([^)]*)\)/m);
  const failed = f ? [...f[1].matchAll(/(?:failures|errors)=(\d+)/g)].reduce((a, m) => a + Number(m[1]), 0) : 0;
  let first = null;
  const head = t.match(/^(?:FAIL|ERROR): (\w+)/m);
  if (head) {
    const after = t.slice(t.indexOf(head[0]));
    const err = after.match(/^(\w*(?:Error|Exception)\b.*)$/m);
    first = `${head[1]}: ${short(err ? err[1] : "failed", 120)}`;
  }
  return { ran: Number(ran[1]), failed, pass: !f && /^OK\b/m.test(t), first };
}

/** The card fields in one reply. */
export function parseCard(text) {
  const c = { goal: null, todo: [], hypothesis: null, expect: null, result: null, done: [] };
  // LFM writes the card as a JSON object as often as as lines (ladder-1m cards-1): read both
  const j = String(text ?? "").match(/\{[\s\S]*"(?:HYPOTHESIS|GOAL|RESULT)"[\s\S]*\}/i);
  if (j) {
    try {
      const o = Object.fromEntries(Object.entries(JSON.parse(j[0])).map(([k, v]) => [k.toUpperCase(), v]));
      const one = (v) => (Array.isArray(v) ? v.join("; ") : v == null ? null : String(v));
      text = ["GOAL", "HYPOTHESIS", "EXPECT", "RESULT", "DONE"].filter((k) => o[k] != null).map((k) => `${k}: ${one(o[k])}`)
        .concat(o.TODO != null ? ["TODO:", ...(Array.isArray(o.TODO) ? o.TODO : [o.TODO]).map((t) => `- ${t}`)] : []).join("\n");
    } catch {}
  }
  let inTodo = false;
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.trim().replace(/^\*\*|\*\*$/g, "");
    const m = line.match(/^\**(GOAL|TODO|HYPOTHESIS|EXPECT|RESULT|DONE)\**\s*:\s*(.*)$/i);
    if (m) {
      const [, key, val] = [m[0], m[1].toUpperCase(), m[2].trim()];
      inTodo = key === "TODO";
      if (key === "GOAL") c.goal = val;
      else if (key === "TODO" && val) c.todo.push(val.replace(/^[-*]\s*/, ""));
      else if (key === "HYPOTHESIS") c.hypothesis = val;
      else if (key === "EXPECT") c.expect = val;
      else if (key === "DONE") c.done.push(...val.split(/\s*,\s*/).filter(Boolean));
      else if (key === "RESULT") {
        const r = val.match(/^(confirmed|refuted|new)\b\s*[-:–—]*\s*(.*)$/i);
        c.result = r ? { verdict: r[1].toLowerCase(), fact: r[2].trim() } : { verdict: "new", fact: val };
      }
      continue;
    }
    if (inTodo && /^([-*]|\d+[.)])\s+/.test(line)) c.todo.push(line.replace(/^([-*]|\d+[.)])\s+(\[[ x]\]\s*)?/i, ""));
    else if (line) inTodo = false;
  }
  return c;
}

export function notebookText(s) {
  const out = ["NOTEBOOK (kept by the harness: it is true, do not re-check it)"];
  if (s.goal) out.push(`GOAL: ${s.goal}`);
  if (s.todo.length) out.push("TODO:", ...s.todo.map((t, i) => `[${t.done ? "x" : " "}] ${i + 1}. ${t.text}`));
  if (s.task) out.push("TASK (the spec, also what no test checks):", s.task.length > 700 ? `${s.task.slice(0, 700)}...` : s.task);
    if (s.specs?.length) out.push("SPEC (from the docstrings; the code must meet every part, also what no test checks):", ...s.specs.slice(0, 12).map((x) => `- ${x}`));
    if (s.facts.length) out.push("FACTS:", ...s.facts.slice(-12).map((f) => `- (${f.verdict}) ${f.fact}`));
  if (s.next && !s.passing) out.push(`NEXT STEP: ${s.next}`);
  if (s.card) out.push(`LAST CARD: HYPOTHESIS: ${s.card.hypothesis} | EXPECT: ${s.card.expect ?? "(none)"}`);
  if (!s.goal) out.push("NEXT: call plan with the goal and the todo list, then read the tests and run them.");
  else if (s.refuted >= 2) out.push("NEXT: two hypotheses in a row were wrong. Step back: re-read the requirement and the test for this item, list what you know for sure, and form a new hypothesis from those facts only.");
  else if (s.step && s.passing) out.push("NEXT: the tests pass. Reply now with a short summary of what you changed. Change the code only if a todo item above is still not met.");
  else if (s.step) out.push("NEXT: call step with hypothesis, expect, tool and args.");
  else out.push("NEXT: the next tool call, with learned (what the output above showed), hypothesis and expect.");
  return out.join("\n");
}

// a tool's arguments as LFM writes them: an object, JSON text, or "key: value" lines where a key with nothing after the
// colon takes the rest as a block (step-4 write-greet: "path: greet.py\ncontent:\n\ndef greet...")
export function looseArgs(a) {
  if (a && typeof a === "object" && !Array.isArray(a)) return a;
  if (typeof a !== "string" || !a.trim()) return {};
  try { const o = JSON.parse(a); if (o && typeof o === "object" && !Array.isArray(o)) return o; } catch {}
  const out = {}, lines = a.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^([A-Za-z_][\w]*):\s?(.*)$/);
    if (!m) continue;
    if (m[2].trim() === "" || m[2].trim() === "|") {
      out[m[1]] = lines.slice(i + 1).join("\n").replace(/^\n+/, "").replace(/\n+$/, "");
      break;
    }
    const v = m[2].trim();
    out[m[1]] = /^-?\d+$/.test(v) ? Number(v) : v.replace(/^["'](.*)["']$/, "$1");
  }
  return out;
}

export function installStepCards(pi, opts) {
  if (!opts.on) return;
  const s = pi.state = { goal: null, todo: [], facts: [], card: null, refuted: 0, cardless: new Set(), uncalled: false, nudges: 0, step: !!opts.step, specs: [], specFns: [], probeNudges: 0,
    sinceProgress: 0, plansSinceProgress: 0, lastSig: null, sameRun: 0, restarts: 0, restartPending: false, cutLen: null, restartText: null, lastTests: null, lastTestText: "" };

  const tick = (d) => {
    const n = Number(d), item = Number.isInteger(n) ? s.todo[n - 1]
      : s.todo.find((t) => t.text.toLowerCase().includes(String(d).toLowerCase()) || String(d).toLowerCase().includes(t.text.toLowerCase()));
    if (item) item.done = true;
  };
  const learn = (line) => {
    if (!line) return;
    const r = String(line).match(/^(confirmed|refuted|new)\b\s*[-:–—]*\s*(.*)$/i);
    const f = r ? { verdict: r[1].toLowerCase(), fact: r[2].trim() } : { verdict: "new", fact: String(line) };
    s.facts.push(f);
    s.refuted = f.verdict === "refuted" ? s.refuted + 1 : 0;
  };
  pi.registerTool?.({
    name: "plan", label: "Plan",
    description: "Set the goal and the todo list (first call), or mark items done by number. Returns the notebook: goal, todo state, facts learned.",
    promptSnippet: "Set the goal and todo list; mark items done",
    parameters: { type: "object", properties: {
      goal: { description: "The task in one sentence (first call)" },   // no type: step-6, 84 goals sent as objects
      // no types on todo and done: LFM sends done as a number or a string as often as a list (ladder-1m cards-7: 9 refused)
      todo: { description: "Each requirement, one per item (first call): a list of strings" },
      done: { description: "Numbers of the items now finished: a list, or one number" } } },
    async execute(_id, p0) {
      const p = { ...(p0 ?? {}) };
      if (p.goal != null && typeof p.goal !== "string") p.goal = typeof p.goal === "object" ? String(p.goal.goal ?? p.goal.text ?? JSON.stringify(p.goal)) : String(p.goal);
      // LFM calls plan again and again with its next step as the goal (ladder-1m cards-9: 4-5 plan calls a task, ~3 s
      // each): the goal stays the first one; a later goal is the next step, and the answer is short: act
      const real = (d) => d != null && d !== "" && Number(d) !== 0;   // cards-14: "done": 0 meant nothing done
      const noDone = !(Array.isArray(p?.done) ? p.done.some(real) : real(p?.done));
      const todoIn = Array.isArray(p?.todo) ? p.todo : typeof p?.todo === "string" ? p.todo.split(/\n|;\s*/) : [];
      const itemsIn = todoIn.map((t) => String(t).replace(/^\s*([-*]|\d+[.)])\s*/, "").trim()).filter(Boolean);
      // step-2 sent a todo of actions back for requirements; step-6: LFM could not write one and resent the same list 51
      // times (158 plan calls, slug-two-files timed out). The spec comes from the files instead (SPEC); the todo is accepted.
      const again = s.goal && noDone && !(itemsIn.length && !s.todo.length);   // cards-10: it re-sent goal and todo every time
      if (again) {
        if (p?.goal) s.next = String(p.goal);
        return { content: [{ type: "text", text: s.step ? "Noted. Now act: call step with hypothesis, expect, tool and args." : `Noted. Now act: make the tool call for this step (view_file, run_tests, replace_lines...), with your card.` }] };
      }
      if (p?.goal && !s.goal) s.goal = String(p.goal);
      const todo = Array.isArray(p?.todo) ? p.todo : typeof p?.todo === "string" ? p.todo.split(/\n|;\s*/) : [];
      const items = todo.map((t) => String(t).replace(/^\s*([-*]|\d+[.)])\s*/, "").trim()).filter(Boolean);
      if (items.length) s.todo = items.map((t) => ({ text: t, done: false }));
      const done = Array.isArray(p?.done) ? p.done : p?.done == null || p.done === "" ? [] : String(p.done).split(/\s*,\s*/);
      for (const d of done) tick(d);
      return { content: [{ type: "text", text: notebookText(s) }] };
    },
  });

  const OWN = ["plan", "step"];
  // only the active tools: pi registers its own ls, find, grep, read, edit even when they are off (step-2: listed as
  // runnable, LFM called them and got "Tool ls not found" 25 times)
  const runnable = () => {
    const active = pi.getActiveTools?.();
    const on = Array.isArray(active) && active.length ? new Set(active.map((t) => (typeof t === "string" ? t : t?.name))) : null;
    return (pi.getAllTools?.() ?? []).filter((t) => t?.name && !OWN.includes(t.name) && (!on || on.has(t.name)));
  };
  // what the model has seen of each file, by line number (from view_file and any "N| text" output), to show what an
  // edit removes (step-2 write-greet: create_file replaced the docstring that held the requirement no test checked)
  const seen = new Map();
  // the spec the harness pins: each docstring the model reads, once (step-4 write-greet: LFM read "with an empty name,
  // return 'Hello, world!'" and wrote raise NotImplementedError for it; its own todo was never a list of requirements)
  const pinSpecs = (path, text) => {
    let fn = null;
    for (const m of String(text).matchAll(/^\s*\d+\| ?(.*)$/gm)) {
      const line = m[1], def = line.match(/^\s*(?:async\s+)?(?:def|class)\s+(\w+)/);
      if (def) { fn = def[1]; continue; }
      const doc = line.match(/^\s*(?:"""|\'\'\')(.+?)(?:"""|\'\'\')\s*$/);
      if (doc && fn) {
        const spec = `${path.replace(/^\.\//, "")} ${fn}: ${doc[1].trim()}`;
        if (!s.specs.includes(spec)) { s.specs.push(spec); s.specFns.push({ file: path.replace(/^\.\//, "").split("/").pop(), fn, text: doc[1].trim(), probed: false }); }
        fn = null;
      }
    }
  };
  const remember = (path, text) => {
    if (!path) return;
    if (!/^test_|_test\./.test(String(path).split("/").pop())) pinSpecs(path, text);
    const lines = seen.get(path) ?? new Map();
    for (const m of String(text).matchAll(/^\s*(\d+)\| ?(.*)$/gm)) lines.set(Number(m[1]), m[2]);
    if (lines.size) seen.set(path, lines);
  };
  const removedBy = (tool, a = {}) => {
    const path = a.path, old = seen.get(path);
    if (!path || !old) return [];
    let before = [], after = [];
    if (tool === "create_file" || tool === "write") { before = [...old.values()]; after = String(a.content ?? "").split("\n"); }
    else if (tool === "replace_lines") {
      for (let n = Number(a.start); n <= Number(a.end); n++) if (old.has(n)) before.push(old.get(n));
      after = String(a.new_text ?? a.text ?? "").split("\n");
    } else return [];
    const keep = new Set(after.map((l) => l.trim()));
    // only lines that hold a spec (docstrings, comments): a changed code line is the fix itself (step-3 fix-vowels: each
    // corrected line was reported as removed, with "put it back", and LFM went back and forth between the two)
    const spec = (l) => /^("""|\'\'\'|#|\/\/)/.test(l) || /("""|\'\'\')\s*$/.test(l);
    return before.map((l) => l.trim()).filter((l) => l && !keep.has(l) && spec(l));
  };
  const afterCall = (tool, a = {}, text = "") => {   // notes on what a call removed; then what is known of the file now
    const removed = removedBy(tool, a);
    if (["create_file", "write", "replace_lines", "insert_lines", "edit"].includes(tool) && a.path) (s.changed ??= new Set()).add(a.path);
    if (tool === "create_file" || tool === "write") seen.set(a.path, new Map(String(a.content ?? "").split("\n").map((l, i) => [i + 1, l])));
    else remember(a.path ?? String(text).match(/^(\S+): \d+ lines/)?.[1], text);
    if (tool === "replace_lines" && seen.has(a.path)) {   // apply the replacement to what is known, then any lines it printed
      const old = seen.get(a.path), start = Number(a.start), end = Number(a.end), add = String(a.new_text ?? a.text ?? "").split("\n");
      const lines = new Map();
      for (const [n, l] of old) if (n < start) lines.set(n, l); else if (n > end) lines.set(n - (end - start + 1) + add.length, l);
      add.forEach((l, i) => lines.set(start + i, l));
      seen.set(a.path, lines);
      remember(a.path, text);
    }
    return removed.length ? [`REMOVED from ${a.path}: ${removed.map((l) => short(l, 120)).join("\n  ")}\nIf a removed line held a requirement (a docstring, a comment, a rule), the code must still meet it: put it back or keep it on the todo.`] : [];
  };
  // the names LFM guesses (pi's own tools, shell commands) when the real one is not the one it expects: ladder-1m step-1,
  // 71 calls to read, ls, find... while the tools were hidden
  const alias = (name, a = {}) => {
    const known = runnable().map((t) => t.name);
    if (known.includes(name) || !known.length) return [name, a];
    const path = a.path ?? a.file ?? a.file_path ?? a.filename ?? ".";
    if (["read", "cat", "open", "open_file", "read_file", "view"].includes(name) && known.includes("view_file")) return ["view_file", { path }];
    if (["ls", "list", "list_files", "list_dir", "dir"].includes(name) && known.includes("bash")) return ["bash", { command: `ls -la ${path}` }];
    if (name === "find" && known.includes("bash")) return ["bash", { command: `ls -laR ${path}` }];
    return [name, a];
  };
  // the factual half of the card, filled by the harness: what the result showed, and for a test run, whether it matched
  // the last expectation (checked once)
  const progress = () => { s.sinceProgress = 0; s.plansSinceProgress = 0; s.sameRun = 0; s.lastSig = null; };
  const check = (tool, text, isError, card, args = {}) => {
    if (!isError && ["create_file", "write", "replace_lines", "insert_lines", "edit"].includes(tool)) progress();
    const notes = isError ? [] : afterCall(tool, args, text), ts = testSummary(text), hyp = card?.hypothesis ?? "", exp = card?.expect ?? "";
    let got, verdict = "seen";
    if (isError) got = `${tool} error: ${short(text, 140)}`;
    else if (ts) {
      got = ts.pass ? `tests: all ${ts.ran} pass` : `tests: ${ts.failed} of ${ts.ran} failed${ts.first ? ` (${ts.first})` : ""}`;
      if (got !== s.lastTests) progress();
      s.lastTests = got; s.lastTestText = String(text).slice(-1500);
      const wantPass = /\b(pass|passes|passing|ok|succeed|succeeds|green)\b/i.test(exp) && !/\b(fail|fails|failure|error)\b/i.test(exp);
      const wantFail = /\b(fail|fails|failure|failing|error|red)\b/i.test(exp);
      if (wantPass || wantFail) {
        const match = wantPass === ts.pass;
        verdict = match ? "confirmed" : "refuted";
        notes.push(match ? "MATCH: as you expected." : `SURPRISE: you expected the tests to ${wantPass ? "pass" : "fail"}; ${ts.pass ? `all ${ts.ran} pass` : `${ts.failed} of ${ts.ran} failed`}. Your hypothesis was wrong or incomplete: the output above shows why.`);
      }
      if (ts.pass) {
        // step-9 cart-two-bugs: "check each SPEC line ... run the tests again" looped (63 run_tests after passing); the
        // probe gate at the end does the checking
        notes.push("The tests pass.");
        s.passing = true; s.next = null;
        s.good = new Map([...seen].map(([f, lines]) => [f, new Map(lines)]));   // the files as they were when the tests passed
        s.changed = new Set();
      } else if (s.passing || s.good) {
        // step-3 fix-vowels: the tests passed, LFM kept editing, broke the file and ran out of time rewriting it
        s.passing = false;
        const files = [...(s.changed ?? [])].filter((f) => s.good?.has(f));
        if (files.length) notes.push(`The tests passed before your last changes. Put back the passing version:\n${files.map((f) =>
          `${f} when the tests passed:\n${[...s.good.get(f)].sort((a, b) => a[0] - b[0]).map(([n, l]) => `${n}| ${l}`).join("\n")}`).join("\n")}`);
      }
      s.card = null;
    } else {
      got = `${tool} ${short(text.split("\n")[0], 120)}`;
      // step-7 cart-two-bugs: a printed value against the expectation, compared by the harness, not in the model's head
      const out = String(text).trim().split("\n").filter((l) => l.trim()).pop()?.trim();
      const want = exp ? (exp.match(/=\s*([^=]+)$/)?.[1] ?? exp).trim().replace(/^["'`]|["'`.]$/g, "").trim() : "";
      if (tool === "bash" && out && want && want.length <= 60 && out.length <= 200) {
        if (out === want || out.replace(/^["']|["']$/g, "") === want) { verdict = "confirmed"; notes.push("MATCH: as you expected."); }
        else { verdict = "refuted"; got = `bash printed ${short(out, 80)}, expected ${want}`;
          notes.push(`DIFFERENT: the output is ${short(out, 80)}; you expected ${want}. Either the code or your working-out is wrong: work the spec out again step by step, then fix whichever is wrong.`); }
      }
      // a probe counts when the harness could compare it with an expectation (step-8: LFM printed the visible test's own
      // case, expecting nothing, and the leading-space bug stayed)
      if (tool === "bash" && s.passing && verdict !== "seen") for (const f of s.specFns) if (String(args?.command ?? "").includes(f.fn)) f.probed = true;
    }
    s.facts.push({ verdict, fact: hyp && verdict !== "seen" ? `${hyp} -> ${got}` : got });
    if (verdict === "refuted") s.refuted++;
    else if (verdict === "confirmed" || ts?.pass) s.refuted = 0;
    return notes;
  };
  if (opts.step) pi.registerTool?.({
    name: "step", label: "Step",
    description: "Do one step: what you believe (hypothesis), what the result will show if you are right (expect), and the tool to run (tool, args). The harness runs the tool, returns its output and checks your expectation.",
    promptSnippet: "One step: hypothesis, expect, and the tool to run",
    // no types on tool and args: LFM sends args as a JSON string or the action as one object (see execute)
    parameters: { type: "object", properties: {
      hypothesis: { type: "string", description: "What you believe now, in one sentence" },
      expect: { type: "string", description: "What the result will show if you are right" },
      tool: { description: "The tool to run, e.g. view_file, run_tests, replace_lines" },
      args: { description: "The tool's arguments, as an object" } } },
    async execute(_id, p, signal, _onUpdate, ctx) {
      const act = p?.action ?? p?.tool_call ?? p?.call;
      const tool = String((act && typeof act === "object" ? act.name ?? act.tool : null) ?? p?.tool ?? p?.tool_name ?? p?.name ?? "").trim();
      let args = act && typeof act === "object" ? act.arguments ?? act.args ?? {} : p?.args ?? p?.arguments;
      args = looseArgs(args);
      if (!Object.keys(args).length) {   // LFM puts the tool's arguments next to the card: path, start, ...
        const skip = new Set(["hypothesis", "expect", "tool", "tool_name", "name", "args", "arguments", "action", "tool_call", "call", "learned"]);
        args = Object.fromEntries(Object.entries(p ?? {}).filter(([k]) => !skip.has(k)));
      }
      const names = runnable().map((t) => t.name);
      if (!tool || OWN.includes(tool)) return { isError: true, content: [{ type: "text", text: `step needs the tool to run: name the tool to run: ${names.join(", ")}; and its args.` }] };
      const [real, realArgs] = alias(tool, args);
      const hyp = short(p?.hypothesis ?? "", 200), exp = short(p?.expect ?? "", 200);
      const card = hyp || exp ? { hypothesis: hyp, expect: exp || null } : s.card;
      if (hyp) s.card = card;
      const outcome = await ctx.executeTool(real, realArgs, { signal });
      const content = outcome?.result?.content ?? [];
      const text = content.filter((c) => c?.type === "text").map((c) => c.text || "").join("\n");
      const notes = check(real, text, !!outcome?.isError, card, realArgs);
      if (!testSummary(text) && exp && !outcome?.isError && !notes.some((n) => /^(MATCH|DIFFERENT)/.test(n))) notes.push(`You expected: ${exp}. Compare it with the output above.`);
      const out = [...content];
      if (notes.length) out.push({ type: "text", text: `\n[harness check] ${notes.join(" ")}` });
      return { content: out, isError: !!outcome?.isError };
    },
  });

  pi.on("before_agent_start", (event) => {
    if (typeof event?.systemPrompt !== "string") return undefined;
    if (!opts.step) return { systemPrompt: `${event.systemPrompt}\n\n${METHOD}` };
    // step-8 parse-duration: the spec was the task text, not a docstring; it is pinned, and each function it names in
    // backticks is probed before the end, with the task's quoted examples as inputs
    if (typeof event?.prompt === "string" && event.prompt.trim() && !s.task) {
      s.task = event.prompt.trim();
      const file = s.task.match(/\b(\w+\.py)\b/)?.[1] ?? "";
      const examples = [...s.task.matchAll(/"([^"\n]{1,30})"/g)].map((m) => m[1]);
      for (const m of s.task.matchAll(/`(\w+)\(([^)`]*)\)`/g))
        if (file && !s.specFns.some((f) => f.fn === m[1])) s.specFns.push({ file, fn: m[1], text: "the task", examples, probed: false });
    }
    return { systemPrompt: `${event.systemPrompt}\n\n${METHOD_STEP}` };
  });

  pi.on("message_end", (event) => {
    const m = event?.message;
    if (m?.role !== "assistant") return undefined;
    // clean restart (the research's advice; ladder-2m: failing runs were 30-150 calls long, passing ones 10-30): the same
    // call three times in a row, or 15 calls without an edit or a new test result
    if (opts.step) for (const x of (m.content || []).filter((c) => c?.type === "toolCall")) {
      const a = { ...(x.arguments || {}) }; delete a.hypothesis; delete a.expect; delete a.learned;
      const sig = `${x.name} ${JSON.stringify(a)}`;
      s.sameRun = sig === s.lastSig ? s.sameRun + 1 : 1; s.lastSig = sig; s.sinceProgress++;
      // step10 rung 2: plan rewritten with new words each time (up to 20 plan calls a task) passed the same-call check
      if (x.name === "plan") s.plansSinceProgress++;
      if ((s.sameRun >= 3 || s.sinceProgress >= 15 || s.plansSinceProgress >= 4) && s.restarts < 2) {
        s.restartPending = true;
        s.restartWhy = s.sameRun >= 3 ? "same_call" : s.plansSinceProgress >= 4 ? "plan_loop" : "no_progress";
      }
    }
    if (opts.step && (m.content || []).some((x) => x?.type === "toolCall" && alias(x.name, x.arguments)[0] !== x.name)) {
      const content = m.content.map((x) => { if (x?.type !== "toolCall") return x; const [name, args] = alias(x.name, x.arguments || {});
        return name === x.name ? x : { ...x, name, arguments: args }; });
      return { message: { ...m, content } };
    }
    const text = (m.content || []).filter((c) => c?.type === "text").map((c) => c.text || "").join("\n");
    // LFM calls plan by writing its arguments as JSON text ({"plan": ..., "todo": [...], "done": []}; ladder-1m cards-5,
    // 0/5, the same JSON every turn): make it the call it meant
    if (!(m.content || []).some((x) => x?.type === "toolCall")) {
      const j = text.match(/^\s*(\{[\s\S]*\})\s*$/);
      let o = null;
      try { o = j && JSON.parse(j[1]); } catch {}
      // cards-10: LFM writes its whole state as one JSON object (learned, hypothesis, expect, todo, done, plan); with a
      // tool_call in it, that is the step: record the card and todo, make the call
      // step-4 fix-even: {"step": {...}}, five times, until the nudges ran out
      if (opts.step && o && typeof o === "object" && o.step && typeof o.step === "object" && !Array.isArray(o.step)) o = o.step;
      // step-2: the step written as flat JSON text: {"hypothesis", "expect", "tool", "args"}
      if (opts.step && o && typeof o === "object" && typeof o.tool === "string" && o.tool.trim()) {
        const args = looseArgs(o.args ?? o.arguments ?? {});
        const call = { hypothesis: String(o.hypothesis ?? ""), expect: String(o.expect ?? ""), tool: o.tool.trim(), args };
        return { message: { ...m, content: [{ type: "toolCall", id: `sc_${Date.now()}`, name: "step", arguments: call }], stopReason: "toolUse" } };
      }
      const tc = o && typeof o === "object" ? (o.tool_call ?? o.toolCall ?? o.action ?? o.call) : null;
      const tname = tc && typeof tc === "object" ? String(tc.name ?? tc.tool ?? tc.tool_name ?? "") : "";
      if (tname && opts.step && !OWN.includes(tname)) {
        const args = { ...(tc.arguments ?? tc.args ?? tc.parameters ?? {}) };
        const call = { hypothesis: String(o.hypothesis ?? args.hypothesis ?? ""), expect: String(o.expect ?? args.expect ?? ""), tool: tname, args };
        delete args.hypothesis; delete args.expect; delete args.learned;
        return { message: { ...m, content: [{ type: "toolCall", id: `sc_${Date.now()}`, name: "step", arguments: call }], stopReason: "toolUse" } };
      }
      if (tname) {
        if (!s.goal && (o.goal || o.plan)) s.goal = String(o.goal ?? o.plan);
        if (!s.todo.length && Array.isArray(o.todo)) s.todo = o.todo.map((t) => ({ text: String(t), done: false }));
        for (const d of Array.isArray(o.done) ? o.done : o.done != null && o.done !== "" ? [o.done] : []) tick(d);
        const args = { ...(tc.arguments ?? tc.args ?? tc.parameters ?? {}) };
        for (const k of ["learned", "hypothesis", "expect"]) if (o[k] != null && args[k] == null) args[k] = String(o[k]);
        learn(args.learned);
        if (args.hypothesis) s.card = { hypothesis: String(args.hypothesis), expect: args.expect ? String(args.expect) : null };
        delete args.learned;   // recorded here; the tool's own record step skips it
        return { message: { ...m, content: [{ type: "toolCall", id: `sc_${Date.now()}`, name: tname, arguments: args }], stopReason: "toolUse" } };
      }
      if (o && typeof o === "object" && !Array.isArray(o) && ("todo" in o || "goal" in o || ("plan" in o && !("commands" in o))) &&
          Object.keys(o).every((k) => ["plan", "goal", "todo", "done", "analysis"].includes(k))) {
        const args = { goal: o.goal ?? o.plan, ...(o.todo !== undefined ? { todo: o.todo } : {}), ...(o.done !== undefined ? { done: o.done } : {}) };
        return { message: { ...m, content: [{ type: "toolCall", id: `sc_${Date.now()}`, name: "plan", arguments: args }], stopReason: "toolUse" } };
      }
    }
    const c = parseCard(text);
    if (c.goal && !s.goal) s.goal = c.goal;
    if (c.todo.length && !s.todo.length) s.todo = c.todo.map((t) => ({ text: t, done: false }));
    if (c.result) learn(`${c.result.verdict} - ${c.result.fact}`);
    for (const d of c.done) tick(d);
    if (c.hypothesis) s.card = { hypothesis: c.hypothesis, expect: c.expect };
    const calls = (m.content || []).filter((x) => x?.type === "toolCall");
    for (const x of calls) {   // the card in the call's arguments
      const a = x.arguments || {};
      learn(a.learned);
      if (a.hypothesis) { s.card = { hypothesis: String(a.hypothesis), expect: a.expect ? String(a.expect) : null }; c.hypothesis = s.card.hypothesis; }
      if (x.name === "plan") c.goal = c.goal || "plan";
    }
    // a card, then no call, or anything shaped like a JSON object (cards-14: broken JSON was taken as the answer): not an ending
    s.uncalled = !calls.length && (!!(c.hypothesis || c.goal || c.todo.length) || /^\s*\{/.test(text));
    if (opts.step) {}
    else if (calls.length && s.goal && !c.hypothesis && !c.goal) for (const x of calls) s.cardless.add(x.id);
    return undefined;
  });

  pi.on("agent_before_settle", (event) => {
    if (event?.continue || event?.outcome !== "completed") return undefined;
    // step-7 cart-two-bugs: told to check the code against the SPEC, LFM wrote "Our changes satisfy both" and finished;
    // the hidden test found the rounding wrong. The check has to be a real call: one probe per SPEC function.
    const open = opts.step && s.passing && !s.uncalled ? s.specFns.filter((f) => !f.probed) : [];
    if (open.length && s.probeNudges < 3) {
      s.probeNudges++;
      // awkward inputs made from the docstring's own example ("Hello  World!" -> ...): padded, empty, one character
      const tries = (f) => {
        if (f.examples?.length) return ` Try for example: ${[...f.examples.slice(0, 4), ""].map((x) => `${f.fn}("${x}")`).join(", ")}.`;
        const ex = f.text.match(/"([^"]+)"\s*->/)?.[1];
        return ex ? ` Try for example: ${[`"  ${ex}  "`, '""', `"${ex[0]}"`].map((x) => `${f.fn}(${x})`).join(", ")}.` : "";
      };
      const lines = open.slice(0, 4).map((f) => `- ${f.fn} (${f.text}): python3 -c "from ${f.file.replace(/\.py$/, "")} import *; print(...)".${tries(f)}`);
      return { entries: [...(event.entries || []), { type: "custom_message", customType: "step-cards", display: true,
        content: `Before you finish, test each SPEC line with a real call, not in your head. For each one, call step with tool bash and a python3 -c command that prints the result for awkward inputs (odd numbers that do not divide evenly, zero, empty, extra spaces), and put in expect the value the SPEC gives, worked out step by step:\n${lines.join("\n")}` }], continue: true };
    }
    if (!s.uncalled || s.nudges >= 3) return undefined;
    s.nudges++; s.uncalled = false;
    return { entries: [...(event.entries || []), { type: "custom_message", customType: "step-cards", display: true,
      content: "You wrote a card as text but made no tool call. Make the tool call now, with the card in its arguments (hypothesis, expect, learned)." }], continue: true };
  });

  pi.on("tool_result", (event) => {
    if (opts.step) {   // a direct call (not step's own, not plan): the harness still fills its half of the card
      if (event?.parentToolCallId || OWN.includes(event?.toolName)) return undefined;
      const text = (event?.content || []).filter((c) => c?.type === "text").map((c) => c.text || "").join("\n");
      const notes = check(event?.toolName ?? "tool", text, !!event?.isError, s.card, event?.input ?? {});
      return notes.length ? { content: [...(event.content || []), { type: "text", text: `\n[harness check] ${notes.join(" ")}` }] } : undefined;
    }
    if (!s.cardless.has(event?.toolCallId)) return undefined;
    s.cardless.delete(event.toolCallId);
    return { content: [...(event.content || []), { type: "text", text: opts.step ? "(Use the step tool for every action: hypothesis, expect, tool and args. The harness checks your expectation.)" : "(Card missing: give every call hypothesis and expect arguments, and learned for what the last result showed.)" }] };
  });

  // what the restart starts from: the notebook, the files as they are on disk, the last test output
  const restartText = (cwd) => {
    const files = [];
    let room = 6000;
    try {
      for (const f of readdirSync(cwd).filter((f) => /\.(py|txt|md|json|csv)$/.test(f) && !f.startsWith(".")).sort()) {
        const p = joinPath(cwd, f);
        if (!statSync(p).isFile() || statSync(p).size > 20000) continue;
        const body = readFileSync(p, "utf8").split("\n").map((l, i) => `${i + 1}| ${l}`).join("\n");
        if (body.length > room) break;
        room -= body.length; files.push(`${f}:\n${body}`);
      }
    } catch {}
    return ["RESTART: the earlier attempt went in circles, so its conversation was cleared. Start from what is known now.",
      notebookText(s), files.length ? `THE FILES NOW:\n${files.join("\n\n")}` : "",
      s.lastTestText ? `LAST TEST OUTPUT:\n${s.lastTestText}` : ""].filter(Boolean).join("\n\n");
  };

  pi.on("context", (event, ctx) => {
    let msgs = event?.messages;
    if (!Array.isArray(msgs)) return undefined;
    if (opts.step && s.restartPending && s.restarts < 2) {
      s.restartPending = false; s.restarts++; s.cutLen = msgs.length; s.restartText = restartText(ctx?.cwd ?? process.cwd());
      // step10: the restart only changes what the model sees, so the saved runs could not show it: record it
      traceDecision("step-cards", "clean_restart", { restart: s.restarts, cut_messages: msgs.length, why: s.restartWhy,
        restart_chars: s.restartText.length });
      s.sinceProgress = 0; s.plansSinceProgress = 0; s.sameRun = 0; s.lastSig = null;
    }
    if (opts.step && s.cutLen != null) {
      const fi = msgs.findIndex((m) => m?.role === "user");
      const task = fi >= 0 ? (typeof msgs[fi].content === "string" ? msgs[fi].content : (msgs[fi].content || []).filter((c) => c?.type === "text").map((c) => c.text).join("\n")) : "";
      msgs = [...msgs.slice(0, Math.max(fi, 0)), { ...(msgs[fi] ?? { role: "user" }), content: [{ type: "text", text: `${task}\n\n${s.restartText}` }] }, ...msgs.slice(s.cutLen)];
    }
    const resultIdx = msgs.map((m, i) => (m?.role === "toolResult" ? i : -1)).filter((i) => i >= 0);
    const old = new Set(resultIdx.slice(0, -KEEP_RESULTS));
    const out = msgs.map((m, i) => {
      if (!old.has(i)) return m;
      const t = (m.content || []).filter((c) => c?.type === "text").map((c) => c.text || "").join("\n");
      if (t.length <= SHORT) return m;
      return { ...m, content: [{ type: "text", text: `${t.slice(0, SHORT)}\n[older output shortened: what was learned from it is in the NOTEBOOK]` }] };
    });
    const shape = [...msgs].reverse().find((m) => m?.role === "assistant") ??
      { api: ctx?.model?.api, provider: ctx?.model?.provider, model: ctx?.model?.id };
    out.push({ role: "user", content: [{ type: "text", text: notebookText(s) }], timestamp: Date.now() });
    if (opts.prefill) out.push({ role: "assistant", api: shape.api, provider: shape.provider, model: shape.model, content: [{ type: "text", text: PREFILL }],
      stopReason: "stop", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: Date.now() });
    return { messages: out };
  });
}
