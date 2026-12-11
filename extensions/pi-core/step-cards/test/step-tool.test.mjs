// AGENTBOX_CARDS=step: one tool, step, carries the card and the action; the harness runs the action and fills in the
// factual half of the card (what the result showed, whether it matched the expectation)
import test from "node:test";
import assert from "node:assert/strict";
import { installStepCards, options, testSummary, notebookText } from "../step-cards.mjs";

function fakePi() {
  const handlers = {}, p = { tools: {} };
  p.on = (e, h) => { (handlers[e] ||= []).push(h); };
  p.fire = (e, ev, ctx) => (handlers[e] || []).map(h => h(ev, ctx)).find(r => r !== undefined);
  p.registerTool = t => { p.tools[t.name] = t; };
  p.getActiveTools = () => ["view_file", "run_tests", "bash", "plan", "step"];
  p.getAllTools = () => [{ name: "ls", description: "pi's own, inactive", parameters: { properties: { path: {} } } }, { name: "read", description: "pi's own, inactive", parameters: { properties: { path: {} } } },{ name: "view_file", description: "Show a file with line numbers", parameters: { properties: { path: {}, start: {}, end: {} } } },
    { name: "run_tests", description: "Run the tests", parameters: { properties: {} } }, { name: "bash", description: "Run a shell command", parameters: { properties: { command: {} } } }, { name: "plan", description: "", parameters: { properties: {} } },
    p.tools.step];
  return p;
}
const ctx = { model: { id: "lfm2.5:8b-a1b" }, cwd: "/w" };
const FAIL = "test_add (test_calc.T.test_add) ... FAIL\n\n======\nFAIL: test_add (test_calc.T.test_add)\n------\nTraceback (most recent call last):\n  File \"test_calc.py\", line 7, in test_add\n    self.assertEqual(add(2, 3), 5)\nAssertionError: -1 != 5\n\n------\nRan 1 test in 0.000s\n\nFAILED (failures=1)\n";
const OK = "test_add (test_calc.T.test_add) ... ok\n\n------\nRan 1 test in 0.000s\n\nOK\n";
const tctx = (outputs, calls = []) => ({ ...ctx, executeTool: async (name, args) => { calls.push([name, args]);
  return { isError: false, result: { content: [{ type: "text", text: outputs[name] ?? `${name} ran` }] } }; } });

test("step mode is AGENTBOX_CARDS=step", () => {
  assert.deepEqual([options({ AGENTBOX_CARDS: "step" }).on, options({ AGENTBOX_CARDS: "step" }).step], [true, true]);
  assert.equal(options({ AGENTBOX_CARDS: "1" }).step, false);
});

test("testSummary reads unittest output", () => {
  assert.deepEqual(testSummary(FAIL), { ran: 1, failed: 1, pass: false, first: "test_add: AssertionError: -1 != 5" });
  assert.deepEqual(testSummary(OK), { ran: 1, failed: 0, pass: true, first: null });
  assert.equal(testSummary("listing"), null);
});

test("step runs the named tool and returns its output with the harness's check of the expectation", async () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  const calls = [];
  const r = await pi.tools.step.execute("s1", { hypothesis: "add subtracts", expect: "the test passes", tool: "run_tests", args: {} }, undefined, undefined, tctx({ run_tests: FAIL }, calls));
  assert.deepEqual(calls, [["run_tests", {}]]);
  const t = r.content.map(c => c.text).join("\n");
  assert.match(t, /AssertionError: -1 != 5/, "the tool's own output");
  assert.match(t, /SURPRISE: you expected the tests to pass; 1 of 1 failed/);
  assert.match(notebookText(pi.state), /\(refuted\) add subtracts -> tests: 1 of 1 failed \(test_add: AssertionError: -1 != 5\)/);
});

test("a matched expectation is confirmed; a file read is recorded as a fact without a verdict", async () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  let r = await pi.tools.step.execute("s1", { hypothesis: "add is broken", expect: "a failure", tool: "run_tests" }, undefined, undefined, tctx({ run_tests: FAIL }));
  assert.match(r.content.map(c => c.text).join("\n"), /MATCH: as you expected/);
  r = await pi.tools.step.execute("s2", { hypothesis: "line 3 subtracts", expect: "return a - b", tool: "view_file", args: { path: "calc.py" } }, undefined, undefined, tctx({ view_file: "calc.py: 3 lines\n1| def add(a, b):\n3|     return a - b" }));
  const t = r.content.map(c => c.text).join("\n");
  assert.match(t, /You expected: return a - b\. Compare it with the output above\./);
  assert.match(notebookText(pi.state), /\(confirmed\) add is broken -> tests: 1 of 1 failed/);
  assert.match(notebookText(pi.state), /\(seen\) view_file calc\.py: 3 lines/);
});

test("step takes the action in the shapes LFM writes: args as a JSON string, or one action object", async () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  const calls = [];
  await pi.tools.step.execute("s1", { hypothesis: "h", expect: "e", tool: "view_file", args: '{"path": "a.py"}' }, undefined, undefined, tctx({}, calls));
  await pi.tools.step.execute("s2", { hypothesis: "h", expect: "e", action: { name: "view_file", arguments: { path: "b.py" } } }, undefined, undefined, tctx({}, calls));
  await pi.tools.step.execute("s3", { hypothesis: "h", expect: "e", tool: "view_file", path: "c.py" }, undefined, undefined, tctx({}, calls));
  assert.deepEqual(calls, [["view_file", { path: "a.py" }], ["view_file", { path: "b.py" }], ["view_file", { path: "c.py" }]]);
});

test("step without a tool, or with step or plan as the tool, says what is missing and runs nothing", async () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  const calls = [];
  for (const p of [{ hypothesis: "h" }, { hypothesis: "h", tool: "step" }]) {
    const r = await pi.tools.step.execute("s", p, undefined, undefined, tctx({}, calls));
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /name the tool to run: view_file, run_tests/);
  }
  assert.deepEqual(calls, []);
});

test("two surprises in a row ask to step back; tests passing ask to mark the todo and finish", async () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  await pi.tools.plan.execute("p", { goal: "fix add", todo: ["fix add"] });
  for (const i of [1, 2]) await pi.tools.step.execute(`s${i}`, { hypothesis: "h", expect: "pass", tool: "run_tests" }, undefined, undefined, tctx({ run_tests: FAIL }));
  assert.match(notebookText(pi.state), /Step back/);
  const r = await pi.tools.step.execute("s3", { hypothesis: "fixed", expect: "pass", tool: "run_tests" }, undefined, undefined, tctx({ run_tests: OK }));
  assert.match(r.content.map(c => c.text).join("\n"), /\[harness check\][^\n]*The tests pass\.$/);
  assert.doesNotMatch(notebookText(pi.state), /Step back/);
});

test("step-2 run: the system prompt teaches step and lists no tools (it listed pi's inactive ls and read: LFM called them)", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  const r = pi.fire("before_agent_start", { systemPrompt: "base" }, ctx);
  assert.match(r.systemPrompt, /do every step by calling the step tool/);
  assert.doesNotMatch(r.systemPrompt, /- ls \(|- read \(/);
  assert.doesNotMatch(r.systemPrompt, /learned/);
});

test("step-2 run: ls, read and find are mapped even though pi registers inactive tools of those names", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  const r = pi.fire("message_end", { message: { role: "assistant", content: [{ type: "toolCall", id: "a", name: "ls", arguments: { path: ".", limit: 20 } }] } }, ctx);
  assert.deepEqual([r.message.content[0].name, r.message.content[0].arguments], ["bash", { command: "ls -la ." }]);
});

test("step-2 run: a flat JSON step written as text (hypothesis, expect, tool, args) becomes a step call", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  const text = '\n\n{\n  "hypothesis": "read the test",\n  "expect": "greet(\'Ada\')",\n  "tool": "bash",\n  "args": {\n    "command": "cat test_greet.py"\n  }\n}';
  const r = pi.fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] } }, ctx);
  assert.equal(r.message.content[0].name, "step");
  assert.deepEqual(r.message.content[0].arguments, { hypothesis: "read the test", expect: "greet('Ada')", tool: "bash", args: { command: "cat test_greet.py" } });
  assert.equal(r.message.stopReason, "toolUse");
});

test("step-2 run (write-greet): when a call rewrites a file, the harness shows the lines it removed", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  pi.fire("tool_result", { toolCallId: "v", toolName: "view_file", content: [{ type: "text", text: 'greet.py: 3 lines\n1| def greet(name):\n2|     """Return "Hello, <name>!"; with an empty name, return "Hello, world!"."""\n3|     raise NotImplementedError' }] }, ctx);
  const r = pi.fire("tool_result", { toolCallId: "c", toolName: "create_file", input: { path: "greet.py", content: 'def greet(name: str) -> str:\n    """Return a greeting message for the given name."""\n    return f"Hello, {name}!"\n' }, content: [{ type: "text", text: "wrote greet.py (3 lines)" }] }, ctx);
  const t = r.content.at(-1).text;
  assert.match(t, /REMOVED from greet\.py/);
  assert.match(t, /with an empty name, return "Hello, world!"/);
  assert.match(t, /requirement/);
});

test("step-6 run (slug-two-files: 51 refusals in a row, 158 plan calls): a todo of actions is accepted, never refused", async () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  const r = await pi.tools.plan.execute("p", { goal: "implement greet", todo: ["List files in the current directory", "Read the test file", "Run tests to verify they pass"] });
  assert.doesNotMatch(r.content[0].text, /not requirements/);
  assert.equal(pi.state.todo.length, 3);
});

test("step-6 run: goal given as an object (84 'goal: must be string') is taken as text", async () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  assert.equal(pi.tools.plan.parameters.properties.goal.type, undefined);
  await pi.tools.plan.execute("p", { goal: { goal: "fix slugify", steps: ["a"] }, todo: ["x"] });
  assert.match(pi.state.goal, /fix slugify/);
});

test("step-1 run (71 made-up tool names): the other tools stay declared; step hides nothing", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  assert.equal(pi.tools.step.prepareLoadout, undefined);
});

test("step-1 run: names LFM guesses become the real tools, in a direct call and inside step", async () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  const m = { role: "assistant", content: [
    { type: "toolCall", id: "a", name: "read", arguments: { path: "stats.py", limit: 50 } },
    { type: "toolCall", id: "b", name: "ls", arguments: { path: "." } },
    { type: "toolCall", id: "c", name: "find", arguments: { pattern: "*" } },
    { type: "toolCall", id: "d", name: "view_file", arguments: { path: "x.py" } }] };
  const r = pi.fire("message_end", { message: m }, ctx);
  assert.deepEqual(r.message.content.map(c => [c.name, c.arguments]), [
    ["view_file", { path: "stats.py" }], ["bash", { command: "ls -la ." }], ["bash", { command: "ls -laR ." }], ["view_file", { path: "x.py" }]]);
  const calls = [];
  await pi.tools.step.execute("s", { hypothesis: "h", expect: "e", tool: "cat", args: { path: "a.py" } }, undefined, undefined, tctx({}, calls));
  assert.deepEqual(calls, [["view_file", { path: "a.py" }]]);
});

test("step-1 run: the harness fills the card for direct calls too: tests checked against the last expectation, facts recorded", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  pi.state.card = { hypothesis: "add is fixed", expect: "all tests pass" };
  const r = pi.fire("tool_result", { toolCallId: "c1", toolName: "run_tests", content: [{ type: "text", text: FAIL }] }, ctx);
  assert.match(r.content.at(-1).text, /SURPRISE: you expected the tests to pass; 1 of 1 failed/);
  assert.match(notebookText(pi.state), /\(refuted\) add is fixed -> tests: 1 of 1 failed/);
  assert.equal(pi.state.card, null, "an expectation is checked once");
  const v = pi.fire("tool_result", { toolCallId: "c2", toolName: "view_file", content: [{ type: "text", text: "stats.py: 7 lines\n1| def" }] }, ctx);
  assert.equal(v, undefined, "a read adds no note");
  assert.match(notebookText(pi.state), /\(seen\) view_file stats\.py: 7 lines/);
});

test("results of calls step makes itself are not checked twice", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  pi.state.card = { hypothesis: "h", expect: "pass" };
  assert.equal(pi.fire("tool_result", { toolCallId: "s1/1", parentToolCallId: "s1", toolName: "run_tests", content: [{ type: "text", text: FAIL }] }, ctx), undefined);
  assert.equal(pi.fire("tool_result", { toolCallId: "s1", toolName: "step", content: [{ type: "text", text: FAIL }] }, ctx), undefined);
  assert.equal(pi.state.facts.length, 0);
});

test("a JSON reply naming a tool becomes a step call", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  const m = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: JSON.stringify({ hypothesis: "h", expect: "e", tool_call: { name: "view_file", arguments: { path: "a.py" } } }) }] };
  const r = pi.fire("message_end", { message: m }, ctx);
  const call = r.message.content[0];
  assert.equal(call.name, "step");
  assert.deepEqual(call.arguments, { hypothesis: "h", expect: "e", tool: "view_file", args: { path: "a.py" } });
});


test("step-3 run (fix-vowels): a changed code line is not reported as removed; only docstring and comment lines are", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  pi.fire("tool_result", { toolCallId: "v", toolName: "view_file", content: [{ type: "text", text: 'text.py: 3 lines\n1| def count_vowels(s):\n2|     """How many letters are vowels, in either case."""\n3|     return sum(1 for c in s if c in "aeiou")' }] }, ctx);
  const r = pi.fire("tool_result", { toolCallId: "e", toolName: "replace_lines", input: { path: "text.py", start: 3, end: 3, new_text: '    return sum(1 for c in s if c.lower() in "aeiou")' }, content: [{ type: "text", text: "replaced lines 3-3" }] }, ctx);
  assert.equal(r, undefined);
  const d = pi.fire("tool_result", { toolCallId: "e2", toolName: "replace_lines", input: { path: "text.py", start: 2, end: 2, new_text: '    """Count vowels."""' }, content: [{ type: "text", text: "replaced lines 2-2" }] }, ctx);
  assert.match(d.content.at(-1).text, /REMOVED from text\.py: """How many letters are vowels, in either case\."""/);
});

test("step-3 run (fix-vowels): once the tests pass, the notebook says finish now, not the old next step", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  pi.state.goal = "fix count_vowels"; pi.state.next = "Fix count_vowels in text.py";
  pi.fire("tool_result", { toolCallId: "t", toolName: "run_tests", content: [{ type: "text", text: OK }] }, ctx);
  const nb = notebookText(pi.state);
  assert.match(nb, /NEXT: the tests pass\. Reply now with a short summary/);
  assert.doesNotMatch(nb, /NEXT STEP: Fix count_vowels/);
});

test("step-3 run (fix-vowels): tests failing after they passed show the passing version of the changed file", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  pi.fire("tool_result", { toolCallId: "v", toolName: "view_file", content: [{ type: "text", text: 'text.py: 2 lines\n1| def f(s):\n2|     return s.lower()' }] }, ctx);
  pi.fire("tool_result", { toolCallId: "t", toolName: "run_tests", content: [{ type: "text", text: OK }] }, ctx);
  pi.fire("tool_result", { toolCallId: "c", toolName: "create_file", input: { path: "text.py", content: "def f(s):\n    return s.lower(\n" }, content: [{ type: "text", text: "wrote text.py" }] }, ctx);
  const r = pi.fire("tool_result", { toolCallId: "t2", toolName: "run_tests", content: [{ type: "text", text: FAIL }] }, ctx);
  const t = r.content.at(-1).text;
  assert.match(t, /The tests passed before your last changes/);
  assert.match(t, /text\.py when the tests passed:\n1\| def f\(s\):\n2\|     return s\.lower\(\)/);
  assert.doesNotMatch(notebookText(pi.state), /Reply now with a short summary/);
});

test("step-4 run (write-greet): args written as 'key: value' text, with a block for the last key, are read", async () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  const calls = [];
  await pi.tools.step.execute("s", { hypothesis: "h", expect: "e", tool: "create_file",
    args: 'path: greet.py\ncontent:\n\ndef greet(name):\n    if not name:\n        return "Hello, world!"\n    return f"Hello, {name}!"' }, undefined, undefined, tctx({}, calls));
  await pi.tools.step.execute("s2", { hypothesis: "h", expect: "e", tool: "view_file", args: "path: a.py\nstart: 2\nend: 4" }, undefined, undefined, tctx({}, calls));
  assert.deepEqual(calls, [["create_file", { path: "greet.py", content: 'def greet(name):\n    if not name:\n        return "Hello, world!"\n    return f"Hello, {name}!"' }],
    ["view_file", { path: "a.py", start: 2, end: 4 }]]);
});

test("step-4 run (fix-even): {\"step\": {...}} written as text becomes a step call", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  const text = JSON.stringify({ step: { hypothesis: "h", expect: "e", tool: "view_file", args: { path: "parity.py" } } }, null, 2);
  const r = pi.fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] } }, ctx);
  assert.equal(r.message.content[0].name, "step");
  assert.deepEqual(r.message.content[0].arguments, { hypothesis: "h", expect: "e", tool: "view_file", args: { path: "parity.py" } });
});

test("step-4 run (write-greet): docstrings the model reads are pinned in the notebook as SPEC; passing tests ask to check them", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  pi.fire("tool_result", { toolCallId: "v", toolName: "view_file", content: [{ type: "text", text: 'greet.py: 3 lines\n1| def greet(name):\n2|     """Return "Hello, <name>!"; with an empty name, return "Hello, world!"."""\n3|     raise NotImplementedError' }] }, ctx);
  pi.fire("tool_result", { toolCallId: "v2", toolName: "view_file", content: [{ type: "text", text: 'greet.py: 3 lines\n1| def greet(name):\n2|     """Return "Hello, <name>!"; with an empty name, return "Hello, world!"."""\n3|     raise NotImplementedError' }] }, ctx);
  const nb = notebookText(pi.state);
  assert.match(nb, /SPEC \(from the docstrings; the code must meet every part, also what no test checks\):\n- greet\.py greet: Return "Hello, <name>!"; with an empty name, return "Hello, world!"\./);
  assert.equal(nb.match(/- greet\.py greet:/g).length, 1, "once");
  const r = pi.fire("tool_result", { toolCallId: "t", toolName: "run_tests", content: [{ type: "text", text: OK }] }, ctx);
  assert.match(r.content.at(-1).text, /The tests pass\.$/, "step-9 cart-two-bugs: 'check each SPEC line, run the tests again' looped (63 run_tests): no instruction, the probe gate at the end does it");
});

const pinCart = (pi) => pi.fire("tool_result", { toolCallId: "v", toolName: "view_file", content: [{ type: "text",
  text: 'cart.py: 4 lines\n1| class Cart:\n2|     def with_coupon(self, percent):\n3|         """Total after a percent discount, rounded down to a whole cent."""\n4|         return 0' }] }, ctx);

test("step-7 run (cart-two-bugs: 'Our changes satisfy both', checked in its head): passing tests do not end the task until each SPEC is probed with a real call", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  pinCart(pi);
  pi.fire("tool_result", { toolCallId: "t", toolName: "run_tests", content: [{ type: "text", text: OK }] }, ctx);
  pi.fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Fixed. The tests pass." }] } }, ctx);
  const r = pi.fire("agent_before_settle", { outcome: "completed", entries: [] }, ctx);
  assert.equal(r?.continue, true);
  const msg = r.entries.at(-1).content;
  assert.match(msg, /with_coupon \(Total after a percent discount, rounded down to a whole cent\.\)/);
  assert.match(msg, /python3 -c/);
  assert.match(msg, /from cart import/);
  // a probe naming the function marks it checked; then the answer is accepted
  // a probe without an expectation is not a check (step-8: LFM printed the visible test's own case, expecting nothing)
  pi.fire("tool_result", { toolCallId: "b0", toolName: "bash", input: { command: "python3 -c \"from cart import Cart; c=Cart(); print(c.with_coupon(10))\"" }, content: [{ type: "text", text: "540" }] }, ctx);
  pi.fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done." }] } }, ctx);
  assert.equal(pi.fire("agent_before_settle", { outcome: "completed", entries: [] }, ctx)?.continue, true);
  pi.state.card = { hypothesis: "rounds the total down", expect: "807" };
  pi.fire("tool_result", { toolCallId: "b", toolName: "bash", input: { command: "python3 -c \"from cart import Cart; c=Cart(); print(c.with_coupon(10))\"" }, content: [{ type: "text", text: "807" }] }, ctx);
  pi.fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done." }] } }, ctx);
  assert.equal(pi.fire("agent_before_settle", { outcome: "completed", entries: [] }, ctx), undefined);
});

test("step-7 run: a probe's printed value is compared with the expectation: MATCH or DIFFERENT", async () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  let r = await pi.tools.step.execute("s", { hypothesis: "rounds the total down", expect: "897 * 90 // 100 = 807", tool: "bash", args: { command: "python3 -c 'print(1)'" } }, undefined, undefined, tctx({ bash: "808\n" }));
  assert.match(r.content.at(-1).text, /DIFFERENT: the output is 808; you expected 807/);
  assert.match(notebookText(pi.state), /\(refuted\) rounds the total down -> bash printed 808, expected 807/);
  r = await pi.tools.step.execute("s2", { hypothesis: "h", expect: "807", tool: "bash", args: { command: "x" } }, undefined, undefined, tctx({ bash: "807\n" }));
  assert.match(r.content.at(-1).text, /MATCH: as you expected/);
});

test("the probe nudge stops after three, and never fires without SPEC lines", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  pi.fire("tool_result", { toolCallId: "t", toolName: "run_tests", content: [{ type: "text", text: OK }] }, ctx);
  pi.fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done." }] } }, ctx);
  assert.equal(pi.fire("agent_before_settle", { outcome: "completed", entries: [] }, ctx), undefined);
  const q = fakePi(); installStepCards(q, options({ AGENTBOX_CARDS: "step" }));
  pinCart(q);
  q.fire("tool_result", { toolCallId: "t", toolName: "run_tests", content: [{ type: "text", text: OK }] }, ctx);
  let n = 0;
  for (let i = 0; i < 6; i++) {
    q.fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done." }] } }, ctx);
    if (q.fire("agent_before_settle", { outcome: "completed", entries: [] }, ctx)?.continue) n++;
  }
  assert.equal(n, 3);
});

test("step-8 run (slug-two-files): the probe nudge suggests awkward inputs made from the docstring's own example", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  pi.fire("tool_result", { toolCallId: "v", toolName: "view_file", content: [{ type: "text",
    text: 'util.py: 3 lines\n1| def slugify(title):\n2|     """Lowercase words joined by single hyphens: "Hello  World!" -> "hello-world"."""\n3|     return title' }] }, ctx);
  pi.fire("tool_result", { toolCallId: "t", toolName: "run_tests", content: [{ type: "text", text: OK }] }, ctx);
  pi.fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done." }] } }, ctx);
  const msg = pi.fire("agent_before_settle", { outcome: "completed", entries: [] }, ctx).entries.at(-1).content;
  assert.match(msg, /slugify\("  Hello  World!  "\)/);
  assert.match(msg, /slugify\(""\)/);
  assert.match(msg, /slugify\("H"\)/);
});

test("step-8 run (parse-duration: the spec was in the task, not a docstring): the task text is pinned, and the function it names is probed", () => {
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  const task = 'Implement `parse_duration(text)` in duration.py: it returns the number of seconds in strings like "1h30m", "45s", "2m5s", "1h".\nUnits are h, m and s, each used at most once, in that order. Anything else (empty string, unknown unit, a number with no unit) raises ValueError.\nMake `python3 -m unittest` pass.';
  pi.fire("before_agent_start", { prompt: task, systemPrompt: "base" }, ctx);
  assert.match(notebookText(pi.state), /TASK \(the spec, also what no test checks\):\nImplement `parse_duration\(text\)` in duration\.py/);
  pi.fire("tool_result", { toolCallId: "t", toolName: "run_tests", content: [{ type: "text", text: OK }] }, ctx);
  pi.fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done." }] } }, ctx);
  const msg = pi.fire("agent_before_settle", { outcome: "completed", entries: [] }, ctx).entries.at(-1).content;
  assert.match(msg, /- parse_duration \(the task\): python3 -c "from duration import \*; print\(\.\.\.\)"/);
  assert.match(msg, /parse_duration\("2m5s"\)/);
  assert.match(msg, /parse_duration\(""\)/);
});

import { mkdtempSync as mkd, writeFileSync as wf, rmSync as rmd } from "node:fs";
import { tmpdir as td } from "node:os";
import { join as pj } from "node:path";
const dirs = []; process.on("exit", () => { for (const d of dirs) try { rmd(d, { recursive: true, force: true }); } catch {} });
const taskDir = () => { const d = mkd(pj(td(), "sc-restart-")); dirs.push(d);
  wf(pj(d, "cart.py"), "class Cart:\n    def total(self):\n        return 0\n"); wf(pj(d, "test_cart.py"), "import unittest\n"); return d; };
const call = (name, args) => ({ message: { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: `c${Math.random()}`, name, arguments: args }] } });
const history = (n) => [{ role: "user", content: [{ type: "text", text: "Fix cart.py" }] },
  ...Array.from({ length: n }, (_, i) => [{ role: "assistant", content: [{ type: "toolCall", id: `h${i}`, name: "run_tests", arguments: {} }] },
    { role: "toolResult", toolCallId: `h${i}`, toolName: "run_tests", content: [{ type: "text", text: "Ran 1 test\nOK" }] }]).flat()];

test("step-9 run (cart-two-bugs: 63 run_tests after passing): the same call three times in a row restarts with a clean context", () => {
  const d = taskDir(), c = { ...ctx, cwd: d };
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  pi.fire("before_agent_start", { prompt: "Fix cart.py", systemPrompt: "base" }, c);
  pi.fire("tool_result", { toolCallId: "t", toolName: "run_tests", content: [{ type: "text", text: OK }] }, c);
  for (let i = 0; i < 3; i++) pi.fire("message_end", call("run_tests", {}), c);
  const r = pi.fire("context", { messages: history(6) }, c);
  const first = r.messages[0].content[0].text;
  assert.match(first, /^Fix cart\.py\n\nRESTART/);
  assert.match(first, /cart\.py:\n1\| class Cart:/, "the files as they are on disk");
  assert.match(first, /Ran 1 test[\s\S]*OK/, "the last test output");
  assert.match(first, /NOTEBOOK/);
  assert.equal(r.messages.filter(m => m.role === "toolResult").length, 0, "the old turns are gone");
  // later turns are kept after the restart point
  const later = [...history(6), { role: "assistant", content: [{ type: "text", text: "The tests pass." }] }];
  const r2 = pi.fire("context", { messages: later }, c);
  assert.equal(r2.messages[1].content[0].text, "The tests pass.");
});

test("step mode: 15 calls without progress restart; an edit or a new test result is progress; at most two restarts", () => {
  const d = taskDir(), c = { ...ctx, cwd: d };
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  pi.fire("before_agent_start", { prompt: "Fix cart.py", systemPrompt: "base" }, c);
  const views = (n) => { for (let i = 0; i < n; i++) pi.fire("message_end", call("view_file", { path: `f${i}.py` }), c); };
  views(10);
  pi.fire("tool_result", { toolCallId: "e", toolName: "replace_lines", input: { path: "cart.py", start: 3, end: 3, new_text: "        return 1" }, content: [{ type: "text", text: "replaced lines 3-3" }] }, c);
  views(10);
  assert.doesNotMatch(pi.fire("context", { messages: history(2) }, c).messages[0].content[0].text, /RESTART/);
  views(5);
  assert.match(pi.fire("context", { messages: history(3) }, c).messages[0].content[0].text, /RESTART/);
  for (const n of [4, 5]) { views(15); pi.fire("context", { messages: history(n + 1) }, c); }
  assert.equal(pi.state.restarts, 2);
});

test("step10 rung 2: plan rewritten again and again (up to 20 plan calls a task) restarts after 4 plans without progress", () => {
  const d = taskDir(), c = { ...ctx, cwd: d };
  const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
  pi.fire("before_agent_start", { prompt: "Fix cart.py", systemPrompt: "base" }, c);
  for (let i = 0; i < 3; i++) pi.fire("message_end", call("plan", { goal: `goal ${i}`, todo: [`t${i}`] }), c);
  assert.doesNotMatch(pi.fire("context", { messages: history(2) }, c).messages[0].content[0].text, /RESTART/);
  pi.fire("tool_result", { toolCallId: "e", toolName: "replace_lines", input: { path: "cart.py", start: 3, end: 3, new_text: "        return 1" }, content: [{ type: "text", text: "replaced lines 3-3" }] }, c);
  for (let i = 0; i < 3; i++) pi.fire("message_end", call("plan", { goal: `again ${i}` }), c);
  assert.doesNotMatch(pi.fire("context", { messages: history(3) }, c).messages[0].content[0].text, /RESTART/, "an edit resets the count");
  pi.fire("message_end", call("plan", { goal: "once more" }), c);
  assert.match(pi.fire("context", { messages: history(4) }, c).messages[0].content[0].text, /RESTART/);
});

test("step10 rung 2: each restart is written to the trace (it was not visible in the saved runs)", async () => {
  const { TRACE_KEY } = await import("../../../../lib/trace.mjs");
  const seen = [];
  globalThis[TRACE_KEY] = { record: (event, meta) => seen.push({ event, ...meta }) };
  try {
    const d = taskDir(), c = { ...ctx, cwd: d };
    const pi = fakePi(); installStepCards(pi, options({ AGENTBOX_CARDS: "step" }));
    pi.fire("before_agent_start", { prompt: "Fix cart.py", systemPrompt: "base" }, c);
    for (let i = 0; i < 3; i++) pi.fire("message_end", call("run_tests", {}), c);
    pi.fire("context", { messages: history(6) }, c);
    const r = seen.find(x => x.event === "harness_decision" && x.component === "step-cards");
    assert.ok(r, "a harness_decision event");
    assert.equal(r.decision, "clean_restart");
    assert.equal(r.counts.restart, 1);
    assert.equal(r.counts.cut_messages, 13);
  } finally { delete globalThis[TRACE_KEY]; }
});
