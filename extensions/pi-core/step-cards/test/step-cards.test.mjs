import test from "node:test";
import assert from "node:assert/strict";
import { installStepCards, options, parseCard, notebookText, PREFILL } from "../step-cards.mjs";

function fakePi() {
  const handlers = {};
  return { on: (e, h) => { (handlers[e] ||= []).push(h); },
    fire: (e, ev, ctx) => (handlers[e] || []).map(h => h(ev, ctx)).find(r => r !== undefined) };
}
const ctx = { model: { id: "lfm2.5:8b-a1b" }, cwd: "/w" };
const asst = (text, calls = []) => ({ role: "assistant", api: "openai-completions", provider: "ollama", model: "lfm2.5:8b-a1b", stopReason: calls.length ? "toolUse" : "stop",
  content: [{ type: "text", text }, ...calls.map((c, i) => ({ type: "toolCall", id: `c${i}`, name: c, arguments: {} }))] });
const result = (id, text) => ({ role: "toolResult", toolCallId: id, toolName: "run_tests", content: [{ type: "text", text }], isError: false });

test("parseCard reads the card's lines", () => {
  const c = parseCard("GOAL: sort sales by total\nTODO:\n- round to 2 decimals\n- sort by total, biggest first\nHYPOTHESIS: report() sorts by name\nEXPECT: line 12 has sorted(totals.items())\nRESULT: refuted - it sorts by total already\nDONE: 2");
  assert.equal(c.goal, "sort sales by total");
  assert.deepEqual(c.todo, ["round to 2 decimals", "sort by total, biggest first"]);
  assert.equal(c.hypothesis, "report() sorts by name");
  assert.equal(c.expect, "line 12 has sorted(totals.items())");
  assert.deepEqual(c.result, { verdict: "refuted", fact: "it sorts by total already" });
  assert.deepEqual(c.done, ["2"]);
});

test("off unless AGENTBOX_CARDS=1", () => {
  const pi = fakePi(); installStepCards(pi, options({}));
  assert.equal(pi.fire("before_agent_start", { systemPrompt: "x" }, ctx), undefined);
});

test("the method goes in the system prompt", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "1" }));
  const r = pi.fire("before_agent_start", { systemPrompt: "base" }, ctx);
  assert.match(r.systemPrompt, /^base/);
  assert.match(r.systemPrompt, /hypothesis \(what you believe\), expect \(what the call will show/);
  assert.match(r.systemPrompt, /Start by calling the plan tool once with the goal and the todo list/);
  assert.doesNotMatch(r.systemPrompt, /\{"/, "no calls written as text (LFM copies them)");
});

test("the notebook keeps goal, todo state, facts; DONE ticks an item; two refuted in a row asks to step back", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "1" }));
  pi.fire("message_end", { message: asst("GOAL: fix the report\nTODO:\n- round totals\n- sort biggest first\nHYPOTHESIS: a\nEXPECT: b", ["view_file"]) }, ctx);
  pi.fire("message_end", { message: asst("RESULT: confirmed - totals are not rounded\nDONE: round totals\nHYPOTHESIS: c\nEXPECT: d", ["run_tests"]) }, ctx);
  let nb = notebookText(pi.state);
  assert.match(nb, /GOAL: fix the report/);
  assert.match(nb, /\[x\] 1\. round totals/);
  assert.match(nb, /\[ \] 2\. sort biggest first/);
  assert.match(nb, /totals are not rounded/);
  assert.doesNotMatch(nb, /step back/i);
  pi.fire("message_end", { message: asst("RESULT: refuted - x\nHYPOTHESIS: e\nEXPECT: f", ["run_tests"]) }, ctx);
  pi.fire("message_end", { message: asst("RESULT: refuted - y\nHYPOTHESIS: g\nEXPECT: h", ["run_tests"]) }, ctx);
  assert.match(notebookText(pi.state), /step back/i);
});

test("context: old tool output is shortened, the notebook comes last, then the empty thinking block", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "1" }));
  pi.fire("message_end", { message: asst("GOAL: g\nTODO:\n- a", ["run_tests"]) }, ctx);
  const long = "x".repeat(2000);
  const msgs = [{ role: "user", content: [{ type: "text", text: "task" }] }];
  for (let i = 0; i < 6; i++) msgs.push(asst(`HYPOTHESIS: h${i}\nEXPECT: e${i}`, ["run_tests"]), result("c0", long + i));
  const out = pi.fire("context", { messages: msgs }, ctx).messages;
  const results = out.filter(m => m.role === "toolResult");
  assert.ok(results[0].content[0].text.length < 600, "oldest result shortened");
  assert.equal(results.at(-1).content[0].text, long + 5, "newest result whole");
  const last = out.at(-1), nb = out.at(-2);
  assert.equal(last.role, "assistant");
  assert.equal(last.content[0].text, PREFILL);
  assert.equal(nb.role, "user");
  assert.match(nb.content[0].text, /NOTEBOOK/);
  assert.equal(msgs.length, 13, "the session's own messages are not changed");
});

test("a tool call without a card gets a reminder in its result", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "1" }));
  pi.fire("message_end", { message: asst("GOAL: g\nTODO:\n- a\nHYPOTHESIS: h\nEXPECT: e", ["view_file"]) }, ctx);
  pi.fire("message_end", { message: asst("let me just run it", ["run_tests"]) }, ctx);
  const r = pi.fire("tool_result", { toolCallId: "c0", toolName: "run_tests", content: [{ type: "text", text: "OK" }] }, ctx);
  assert.match(r.content.at(-1).text, /hypothesis and expect arguments/);
});

test("cards-1 run: a card written as a JSON object is read like the text card", () => {
  const c = parseCard('{\n  "HYPOTHESIS": "add subtracts",\n  "EXPECT": "line 3 is a - b",\n  "TODO": ["run tests", "fix add"],\n  "GOAL": "fix calc"\n}');
  assert.equal(c.hypothesis, "add subtracts");
  assert.equal(c.expect, "line 3 is a - b");
  assert.deepEqual(c.todo, ["run tests", "fix add"]);
  assert.equal(c.goal, "fix calc");
});

test("cards-1 run: a reply with a card but no tool call is not an ending: make the call (3 times at most)", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "1" }));
  for (let i = 0; i < 4; i++) {
    pi.fire("message_end", { message: asst('{"HYPOTHESIS": "h", "EXPECT": "e"}') }, ctx);
    const r = pi.fire("agent_before_settle", { outcome: "completed", entries: [] }, ctx);
    if (i < 3) { assert.equal(r.continue, true); assert.match(r.entries.at(-1).content, /tool call/); }
    else assert.equal(r, undefined);
  }
  const pi2 = fakePi(); installStepCards(pi2, options({ AGENTBOX_CARDS: "1" }));
  pi2.fire("message_end", { message: asst("All tests pass. DONE: 1") }, ctx);
  assert.equal(pi2.fire("agent_before_settle", { outcome: "completed", entries: [] }, ctx), undefined, "a real answer ends");
});

const piWithTools = () => { const p = fakePi(); p.tools = {}; p.registerTool = t => { p.tools[t.name] = t; }; return p; };

test("the plan tool sets goal and todo, ticks items, and answers with the notebook", async () => {
  const pi = piWithTools(); installStepCards(pi, options({ AGENTBOX_CARDS: "1" }));
  let r = await pi.tools.plan.execute("p1", { goal: "fix calc", todo: ["run the tests", "fix add"] });
  assert.match(r.content[0].text, /GOAL: fix calc/);
  assert.match(r.content[0].text, /\[ \] 2\. fix add/);
  r = await pi.tools.plan.execute("p2", { done: [2] });
  assert.match(r.content[0].text, /\[x\] 2\. fix add/);
});

test("the card in a call's arguments goes in the notebook; learned is a fact; no card text needed", () => {
  const pi = piWithTools(); installStepCards(pi, options({ AGENTBOX_CARDS: "1" }));
  pi.state.goal = "g";
  const call = (args) => ({ role: "assistant", content: [{ type: "toolCall", id: "x", name: "view_file", arguments: args }] });
  pi.fire("message_end", { message: call({ path: "calc.py", hypothesis: "add subtracts", expect: "line 3 is a - b" }) }, ctx);
  pi.fire("message_end", { message: call({ path: "x", learned: "confirmed - line 3 is a - b", hypothesis: "h2", expect: "e2" }) }, ctx);
  const nb = notebookText(pi.state);
  assert.match(nb, /\(confirmed\) line 3 is a - b/);
  assert.match(nb, /HYPOTHESIS: h2/);
  assert.equal(pi.state.cardless.size, 0);
});

test("cards-5 run: the plan written as JSON text becomes a real plan call", () => {
  const pi = piWithTools(); installStepCards(pi, options({ AGENTBOX_CARDS: "1" }));
  const m = asst('\n\n{\n  "plan": "First, view calc.py",\n  "todo": ["View calc.py", "Fix add"],\n  "done": []\n}');
  const r = pi.fire("message_end", { message: m }, ctx);
  const call = r.message.content.find(c => c.type === "toolCall");
  assert.equal(call.name, "plan");
  assert.deepEqual(call.arguments, { goal: "First, view calc.py", todo: ["View calc.py", "Fix add"], done: [] });
  assert.equal(r.message.stopReason, "toolUse");
  assert.equal(pi.fire("message_end", { message: asst('{"port": 8080}') }, ctx), undefined, "other JSON is left alone");
});

test("cards-7 run: plan takes done as one number or a string, and todo as one string", async () => {
  const pi = piWithTools(); installStepCards(pi, options({ AGENTBOX_CARDS: "1" }));
  await pi.tools.plan.execute("p1", { goal: "g", todo: "- view calc.py\n- fix add" });
  let r = await pi.tools.plan.execute("p2", { done: 1 });
  assert.match(r.content[0].text, /\[x\] 1\. view calc.py/);
  r = await pi.tools.plan.execute("p3", { done: "2" });
  assert.match(r.content[0].text, /\[x\] 2\. fix add/);
  assert.equal(pi.tools.plan.parameters.properties.done.type, undefined);
});

test("cards-9 run: the goal is set once; plan called again with only a new 'goal' is a next step, and is told to act", async () => {
  const pi = piWithTools(); installStepCards(pi, options({ AGENTBOX_CARDS: "1" }));
  await pi.tools.plan.execute("p1", { goal: "fix largest", todo: ["return None for []", "work for negatives"] });
  const r = await pi.tools.plan.execute("p2", { goal: "First view stats.py, then run the tests" });
  assert.equal(pi.state.goal, "fix largest");
  assert.match(r.content[0].text, /^Noted\. Now act/);
  assert.ok(r.content[0].text.length < 300, "a short answer, not the whole notebook again");
  assert.match(notebookText(pi.state), /NEXT STEP: First view stats.py/);
});

test("cards-10 run: LFM's JSON state with a tool_call becomes that call, and its card and todo are recorded", () => {
  const pi = piWithTools(); installStepCards(pi, options({ AGENTBOX_CARDS: "1" }));
  const text = JSON.stringify({ learned: "confirmed - add returns a - b", hypothesis: "a + b on line 3 fixes it", expect: "OK",
    todo: ["run tests", "fix add"], done: [1], tool_call: { name: "replace_lines", arguments: { path: "calc.py", start: 3, end: 3, new_text: "    return a + b" } } });
  const r = pi.fire("message_end", { message: asst(text) }, ctx);
  const call = r.message.content.find(c => c.type === "toolCall");
  assert.equal(call.name, "replace_lines");
  assert.equal(call.arguments.start, 3);
  assert.equal(r.message.stopReason, "toolUse");
  const nb = notebookText(pi.state);
  assert.match(nb, /\(confirmed\) add returns a - b/);
  assert.match(nb, /HYPOTHESIS: a \+ b on line 3 fixes it/);
  assert.match(nb, /\[x\] 1\. run tests/);
});

test("cards-10 run: after the first plan, a plan call without done is a repeat: short answer", async () => {
  const pi = piWithTools(); installStepCards(pi, options({ AGENTBOX_CARDS: "1" }));
  await pi.tools.plan.execute("p1", { goal: "g", todo: ["a", "b"] });
  const r = await pi.tools.plan.execute("p2", { goal: "First list files", todo: ["a", "b", "c"], done: [] });
  assert.match(r.content[0].text, /^Noted\. Now act/);
  assert.equal(pi.state.todo.length, 2);
});

test("cards-14 run: done 0 is no done, so the repeated plan is told to act", async () => {
  const pi = piWithTools(); installStepCards(pi, options({ AGENTBOX_CARDS: "1" }));
  await pi.tools.plan.execute("p1", { goal: "g", todo: ["a"] });
  for (const done of [0, "0", [0], "", null]) {
    const r = await pi.tools.plan.execute("p2", { goal: "next", todo: ["a"], done });
    assert.match(r.content[0].text, /^Noted\. Now act/, JSON.stringify(done));
  }
});

test("cards-14 run: a reply that looks like a JSON object (even broken) is not an ending", () => {
  const pi = piWithTools(); installStepCards(pi, options({ AGENTBOX_CARDS: "1" }));
  pi.fire("message_end", { message: asst('\n\n{\n  "content": "greet.py\\n",\n  "hypothesis": "h", "expect": "e"},\n  "plan": "view greet.py"') }, ctx);
  const r = pi.fire("agent_before_settle", { outcome: "completed", entries: [] }, ctx);
  assert.equal(r?.continue, true);
});
