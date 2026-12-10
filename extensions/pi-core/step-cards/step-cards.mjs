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
export const options = (env = process.env) => ({ on: env.AGENTBOX_CARDS === "1", prefill: env.AGENTBOX_CARDS_PREFILL !== "0" });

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
  if (s.facts.length) out.push("FACTS:", ...s.facts.slice(-12).map((f) => `- (${f.verdict}) ${f.fact}`));
  if (s.next) out.push(`NEXT STEP: ${s.next}`);
  if (s.card) out.push(`LAST CARD: HYPOTHESIS: ${s.card.hypothesis} | EXPECT: ${s.card.expect ?? "(none)"}`);
  if (!s.goal) out.push("NEXT: call plan with the goal and the todo list, then read the tests and run them.");
  else if (s.refuted >= 2) out.push("NEXT: two hypotheses in a row were wrong. Step back: re-read the requirement and the test for this item, list what you know for sure, and form a new hypothesis from those facts only.");
  else out.push("NEXT: the next tool call, with learned (what the output above showed), hypothesis and expect.");
  return out.join("\n");
}

export function installStepCards(pi, opts) {
  if (!opts.on) return;
  const s = pi.state = { goal: null, todo: [], facts: [], card: null, refuted: 0, cardless: new Set(), uncalled: false, nudges: 0 };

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
      goal: { type: "string", description: "The task in one sentence (first call)" },
      // no types on todo and done: LFM sends done as a number or a string as often as a list (ladder-1m cards-7: 9 refused)
      todo: { description: "Each requirement, one per item (first call): a list of strings" },
      done: { description: "Numbers of the items now finished: a list, or one number" } } },
    async execute(_id, p) {
      // LFM calls plan again and again with its next step as the goal (ladder-1m cards-9: 4-5 plan calls a task, ~3 s
      // each): the goal stays the first one; a later goal is the next step, and the answer is short: act
      const real = (d) => d != null && d !== "" && Number(d) !== 0;   // cards-14: "done": 0 meant nothing done
      const noDone = !(Array.isArray(p?.done) ? p.done.some(real) : real(p?.done));
      const again = s.goal && noDone;   // cards-10: it re-sent goal and todo every time
      if (again) {
        if (p?.goal) s.next = String(p.goal);
        return { content: [{ type: "text", text: `Noted. Now act: make the tool call for this step (view_file, run_tests, replace_lines...), with your card.` }] };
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

  pi.on("before_agent_start", (event) => {
    if (typeof event?.systemPrompt !== "string") return undefined;
    return { systemPrompt: `${event.systemPrompt}\n\n${METHOD}` };
  });

  pi.on("message_end", (event) => {
    const m = event?.message;
    if (m?.role !== "assistant") return undefined;
    const text = (m.content || []).filter((c) => c?.type === "text").map((c) => c.text || "").join("\n");
    // LFM calls plan by writing its arguments as JSON text ({"plan": ..., "todo": [...], "done": []}; ladder-1m cards-5,
    // 0/5, the same JSON every turn): make it the call it meant
    if (!(m.content || []).some((x) => x?.type === "toolCall")) {
      const j = text.match(/^\s*(\{[\s\S]*\})\s*$/);
      let o = null;
      try { o = j && JSON.parse(j[1]); } catch {}
      // cards-10: LFM writes its whole state as one JSON object (learned, hypothesis, expect, todo, done, plan); with a
      // tool_call in it, that is the step: record the card and todo, make the call
      const tc = o && typeof o === "object" ? (o.tool_call ?? o.toolCall ?? o.action ?? o.call) : null;
      const tname = tc && typeof tc === "object" ? String(tc.name ?? tc.tool ?? tc.tool_name ?? "") : "";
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
    if (calls.length && s.goal && !c.hypothesis && !c.goal) for (const x of calls) s.cardless.add(x.id);
    return undefined;
  });

  pi.on("agent_before_settle", (event) => {
    if (event?.continue || event?.outcome !== "completed" || !s.uncalled || s.nudges >= 3) return undefined;
    s.nudges++; s.uncalled = false;
    return { entries: [...(event.entries || []), { type: "custom_message", customType: "step-cards", display: true,
      content: "You wrote a card as text but made no tool call. Make the tool call now, with the card in its arguments (hypothesis, expect, learned)." }], continue: true };
  });

  pi.on("tool_result", (event) => {
    if (!s.cardless.has(event?.toolCallId)) return undefined;
    s.cardless.delete(event.toolCallId);
    return { content: [...(event.content || []), { type: "text", text: "(Card missing: give every call hypothesis and expect arguments, and learned for what the last result showed.)" }] };
  });

  pi.on("context", (event, ctx) => {
    const msgs = event?.messages;
    if (!Array.isArray(msgs)) return undefined;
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
