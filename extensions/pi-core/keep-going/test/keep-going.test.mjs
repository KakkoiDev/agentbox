import test from "node:test";
import assert from "node:assert/strict";
import { installKeepGoing, options, rulesFor, lengthNote, LENGTH_NUDGE, RULES, CARRY, DRAFT_AFTER, TURN_SECONDS, TIME_NUDGE, CUT_THINKING, tuned, BASH_WRITE } from "../keep-going.mjs";

function fakePi() {
  const handlers = {};
  return { on: (name, fn) => { (handlers[name] ??= []).push(fn); }, fire: (name, ev, ctx) => handlers[name]?.map(fn => fn(ev, ctx)).find(r => r !== undefined) };
}
const ctx = id => ({ model: { provider: "ollama", id } });
const turn = (pi, stopReason, thinking) => pi.fire("message_end", { message: { role: "assistant", stopReason, content: thinking ? [{ type: "thinking", thinking }] : [] } });
const settle = pi => pi.fire("agent_before_settle", { outcome: "completed", entries: [] });

test("a turn cut by the output limit is followed by an act-now note instead of ending the task", () => {
  const pi = fakePi(); installKeepGoing(pi, options({}));
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("qwen3.8:27b-mlx"));
  turn(pi, "length");
  const r = settle(pi);
  assert.equal(r.continue, true);
  assert.equal(r.entries.at(-1).content, LENGTH_NUDGE);
});

test("a turn that ended normally ends the task", () => {
  const pi = fakePi(); installKeepGoing(pi, options({}));
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("gpt-oss:20b"));
  turn(pi, "stop");
  assert.equal(settle(pi), undefined);
});

test("at most maxNudges notes per task, counted again for the next task", () => {
  const pi = fakePi(); installKeepGoing(pi, options({ PI_KEEP_GOING_MAX_NUDGES: "2" }));
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("m"));
  for (let i = 0; i < 2; i++) { turn(pi, "length"); assert.equal(settle(pi).continue, true); }
  turn(pi, "length"); assert.equal(settle(pi), undefined);
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("m"));
  turn(pi, "length"); assert.equal(settle(pi).continue, true);
});

test("Inkling builds get the thinking-budget and ship rules; other models do not", () => {
  for (const id of ["inkling-2-mini:26b-a5b-nvfp4", "inkling-2-mini:26b-a5b-iq3"]) {
    const pi = fakePi(); installKeepGoing(pi, options({}));
    const r = pi.fire("before_agent_start", { systemPrompt: "base" }, ctx(id));
    assert.match(r.systemPrompt, /Thinking budget/); assert.match(r.systemPrompt, /Ship, then improve/);
  }
  const pi = fakePi(); installKeepGoing(pi, options({}));
  assert.equal(pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("qwen3.8:27b-mlx")), undefined);
});

test("the rules can be switched off or chosen", () => {
  assert.deepEqual(rulesFor("inkling-2-mini:26b-a5b-nvfp4", options({ PI_KEEP_GOING_RULES: "off" })), []);
  assert.deepEqual(rulesFor("gpt-oss:20b", options({ PI_KEEP_GOING_RULES: "ship" })), ["ship"]);
  assert.ok(RULES.budget && RULES.ship);
});

test("the note carries the end of the cut turn's thinking, so the model does not start over", () => {
  const pi = fakePi(); installKeepGoing(pi, options({}));
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("inkling-2-mini:26b-a5b-iq3"));
  const thinking = "x".repeat(10000) + " PLAN: write a backtracking matcher, then run pytest.";
  turn(pi, "length", thinking);
  const note = settle(pi).entries.at(-1).content;
  assert.ok(note.startsWith(LENGTH_NUDGE));
  assert.match(note, /<thinking-so-far>[\s\S]*PLAN: write a backtracking matcher, then run pytest\.\n<\/thinking-so-far>/);
  assert.ok(note.length < LENGTH_NUDGE.length + CARRY + 400, "only the end of the thinking");
});

test("no thinking, or carrying switched off: the plain note", () => {
  assert.equal(lengthNote(""), LENGTH_NUDGE);
  assert.equal(lengthNote("some thoughts", 0), LENGTH_NUDGE);
  const pi = fakePi(); installKeepGoing(pi, options({ PI_KEEP_GOING_CARRY: "0" }));
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("m"));
  turn(pi, "length", "thoughts");
  assert.equal(settle(pi).entries.at(-1).content, LENGTH_NUDGE);
});

test("after DRAFT_AFTER tool calls with nothing written, a tool result asks for a first draft (twice at most)", () => {
  const pi = fakePi(); installKeepGoing(pi, options({}));
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("inkling-2-mini:26b-a5b-iq3"));
  const call = () => pi.fire("tool_result", { toolName: "bash", content: [{ type: "text", text: "ok" }] });
  const notes = [];
  for (let i = 1; i <= DRAFT_AFTER * 3; i++) { const r = call(); if (r) notes.push([i, r.content.at(-1).text]); }
  assert.deepEqual(notes.map(n => n[0]), [DRAFT_AFTER, DRAFT_AFTER * 2]);
  assert.match(notes[0][1], /write a first version/);
});

test("a turn that only thinks for TURN_SECONDS is stopped and told to act, with the end of its thinking", () => {
  let t = 0; const sent = [];
  const pi = fakePi(); pi.sendUserMessage = text => sent.push(text);
  installKeepGoing(pi, options({}), { now: () => t });
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("inkling-2-mini-mlx-3bit"));
  for (let i = 1; i < DRAFT_AFTER; i++) pi.fire("tool_result", { toolName: "bash", content: [] });
  const c = { abort() { this.aborted = true; } };
  const think = delta => pi.fire("message_update", { assistantMessageEvent: { type: "thinking_delta", delta } }, c);
  pi.fire("message_start", { message: { role: "assistant" } });
  think("PLAN: a recursive-descent parser. "); t = (TURN_SECONDS - 1) * 1000; think("still thinking");
  assert.equal(c.aborted, undefined, "not before the limit");
  t = TURN_SECONDS * 1000 + 1; think(" NEXT: write it.");
  assert.equal(c.aborted, true);
  pi.fire("message_end", { message: { role: "assistant", stopReason: "aborted", content: [] } });
  assert.equal(pi.fire("agent_before_settle", { outcome: "aborted", entries: [] }), undefined, "no second note");
  pi.fire("agent_settled", { aborted: true });
  assert.equal(sent.length, 1);
  assert.ok(sent[0].startsWith(TIME_NUDGE));
  assert.match(sent[0], /NEXT: write it\.\n<\/thinking-so-far>/);
  // the follow-up is the same task: the tool-call count goes on (the next call is number DRAFT_AFTER)
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("inkling-2-mini-mlx-3bit"));
  assert.match(pi.fire("tool_result", { toolName: "bash", content: [] }).content.at(-1).text, /write a first version/);
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("inkling-2-mini-mlx-3bit"));   // a new task resets it
  assert.equal(pi.fire("tool_result", { toolName: "bash", content: [] }), undefined);
});

test("the turn-time cut leaves turns that act, turns under the limit, and the off switch alone", () => {
  for (const [env, events] of [
    [{}, [{ type: "thinking_delta", delta: "a" }, { type: "toolcall_start" }]],
    [{}, [{ type: "text_delta", delta: "answer" }]],
    [{ PI_KEEP_GOING_TURN_SECONDS: "0" }, [{ type: "thinking_delta", delta: "a" }]],
  ]) {
    let t = 0; const pi = fakePi(); pi.sendUserMessage = () => assert.fail("no note");
    installKeepGoing(pi, options(env), { now: () => t });
    pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("m"));
    const c = { abort() { this.aborted = true; } };
    pi.fire("message_start", { message: { role: "assistant" } });
    for (const e of events) pi.fire("message_update", { assistantMessageEvent: e }, c);
    t = TURN_SECONDS * 5000; pi.fire("message_update", { assistantMessageEvent: { type: "thinking_delta", delta: "more" } }, c);
    assert.equal(c.aborted, undefined);
    pi.fire("agent_settled", { aborted: false });
  }
  assert.equal(options({ PI_KEEP_GOING_TURN_SECONDS: "300" }).turnMs, 300000);
});

test("a turn-time cut lowers the thinking level until the next tool result; a new request also restores it", () => {
  const cutOnce = (pi, c, t) => {
    pi.fire("message_start", { message: { role: "assistant" } });
    t.v += TURN_SECONDS * 1000 + 1;
    pi.fire("message_update", { assistantMessageEvent: { type: "thinking_delta", delta: "hmm" } }, c);
    pi.fire("agent_settled", { aborted: true });
  };
  const setup = (env = {}, start = "high") => {
    const t = { v: 0 }, pi = fakePi(), levels = [];
    let level = start;
    pi.getThinkingLevel = () => level; pi.setThinkingLevel = l => { level = l; levels.push(l); }; pi.sendUserMessage = () => {};
    installKeepGoing(pi, options(env), { now: () => t.v });
    pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("inkling-2-mini-mlx-3bit"));
    return { pi, t, levels, level: () => level, c: { abort() {} } };
  };
  const s = setup();
  cutOnce(s.pi, s.c, s.t);
  assert.equal(s.level(), CUT_THINKING);
  s.pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("inkling-2-mini-mlx-3bit"));   // the note's own turn
  assert.equal(s.level(), CUT_THINKING, "kept for the follow-up turn");
  cutOnce(s.pi, s.c, s.t);   // cut again: still low, the saved level is the first one
  s.pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("inkling-2-mini-mlx-3bit"));
  s.pi.fire("tool_result", { toolName: "write", content: [] });
  assert.equal(s.level(), "high", "back once it acts");
  assert.deepEqual(s.levels, [CUT_THINKING, "high"]);

  const n = setup();
  cutOnce(n.pi, n.c, n.t);
  n.pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("inkling-2-mini-mlx-3bit"));
  n.pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("inkling-2-mini-mlx-3bit"));   // a new request
  assert.equal(n.level(), "high");

  for (const [env, start] of [[{ PI_KEEP_GOING_CUT_THINKING: "keep" }, "high"], [{}, "off"], [{}, CUT_THINKING]]) {
    const k = setup(env, start);
    cutOnce(k.pi, k.c, k.t);
    assert.deepEqual(k.levels, [], `left alone: ${JSON.stringify(env)} ${start}`);
  }
  assert.equal(options({ PI_KEEP_GOING_CUT_THINKING: "minimal" }).cutThinking, "minimal");
});

test("no draft note once something was written, or when turned off", () => {
  const pi = fakePi(); installKeepGoing(pi, options({}));
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("m"));
  pi.fire("tool_result", { toolName: "write", content: [] });
  for (let i = 0; i < DRAFT_AFTER * 2; i++) assert.equal(pi.fire("tool_result", { toolName: "bash", content: [] }), undefined);
  const off = fakePi(); installKeepGoing(off, options({ PI_KEEP_GOING_DRAFT_AFTER: "0" }));
  off.fire("before_agent_start", { systemPrompt: "base" }, ctx("m"));
  for (let i = 0; i < DRAFT_AFTER * 2; i++) assert.equal(off.fire("tool_result", { toolName: "bash", content: [] }), undefined);
});

test("flint gets terse, budget and ship (2026-12-07); other models none", () => {
  assert.deepEqual(rulesFor("flint-1.1:40b-ud-q3_k_xl", options({})), ["terse", "budget", "ship", "local", "spec"]);
  assert.deepEqual(rulesFor("qwen3.8:27b-mlx", options({})), []);
  assert.match(RULES.terse, /terse/i);
});

test("Flint's profile: 300 s turn cut and draft note after 6 calls, unless the environment chose", () => {
  const t = tuned("flint-1.1:40b-ud-q3_k_xl", options({}));
  assert.equal(t.turnMs, 300000);
  assert.equal(t.draftAfter, 6);
  const e = tuned("flint-1.1:40b-ud-q3_k_xl", options({ PI_KEEP_GOING_TURN_SECONDS: "900", PI_KEEP_GOING_DRAFT_AFTER: "15" }));
  assert.equal(e.turnMs, 900000);
  assert.equal(e.draftAfter, 15);
  const o = tuned("qwen3.8:27b", options({}));
  assert.equal(o.turnMs, TURN_SECONDS * 1000);
  assert.equal(o.draftAfter, DRAFT_AFTER);
});

test("bash commands that write files count as writing", () => {
  for (const c of ["cat > calc.py <<'EOF'\nx\nEOF", "echo hi >> notes.md", "tee out.txt < a", "sed -i '' 's/a/b/' f.py",
    "python3 -c \"open('f.py','w').write('x')\"", "cp a b", "mkdir src"]) assert.ok(BASH_WRITE.test(c), c);
  for (const c of ["python3 -m pytest -q 2>&1 | tail", "ls -la", "cat calc.py", "grep -n foo f.py >/dev/null", "node t.js 2>&1",
    "test $a -gt 1"]) assert.ok(!BASH_WRITE.test(c), c);
});

// 2026-12-09 (LFM2.5-8B-A1B): under pi's coding prompt it wrote its tool calls as JSON text ({"commands": [{"keystrokes": ...}]},
// {"analysis": ...}, {"edit": {...}}) and pi ended the task on it: 0 of 20 agent tasks.
import { compactPrompt, textCall, parsePythonicCalls, TEXT_CALL_NUDGE } from "../keep-going.mjs";

const PI_PROMPT = "You are an expert coding assistant operating inside pi, a coding agent harness. You help users.\n\n<tools>\n- read: Read\n</tools>\n\n<rules>\n- Use bash\n</rules>\n\n<docs>\nPi documentation\n</docs>\n\n<cwd>\n/w/task one\n</cwd>\n\nmini's rules: answer in the asker's language.";

test("LFM gets the compact prompt: pi's generic preamble goes, everything after it stays", () => {
  const pi = fakePi(); installKeepGoing(pi, options({}));
  const r = pi.fire("before_agent_start", { systemPrompt: PI_PROMPT }, ctx("lfm2.5:8b-a1b"));
  assert.ok(r.systemPrompt.startsWith("You are a coding agent. Current folder: /w/task one\n"), r.systemPrompt);
  for (const gone of ["expert coding assistant", "<tools>", "<rules>", "<docs>"]) assert.ok(!r.systemPrompt.includes(gone), gone);
  assert.ok(r.systemPrompt.includes("<cwd>\n/w/task one\n</cwd>"));
  assert.ok(r.systemPrompt.endsWith("mini's rules: answer in the asker's language."));
  for (const id of ["lfm2.5-8b-a1b-t02", "LFM2.5-8B-A1B"]) assert.equal(compactPrompt(id, PI_PROMPT), r.systemPrompt);
});

test("other models keep pi's prompt", () => {
  for (const id of ["flint-1.1:40b-ud-q3_k_xl", "gemma4:e4b-mlx", "gpt-oss:20b"]) assert.equal(compactPrompt(id, PI_PROMPT), null);
});

test("tool calls and plans written as text are recognised; real answers are not", () => {
  for (const t of ['\n\n{\n  "commands": [{"keystrokes": "ls -la\\n"}]\n}', '{"analysis": "first list files"}', '{"read": {"path": "a.py"}}',
                   "{\"edit\": {\"path\": \"s.py\", \"oldText\": 'def f():', \"newText\": 'x'}}", '```json\n{"bash": {"command": "ls"}}\n```', "", "  \n"]) {
    assert.equal(textCall(t), true, JSON.stringify(t));
  }
  for (const t of ["All 4 tests pass: fixed low_stock.", '{"port": 8080}', "Here is the config:\n```json\n{\"port\": 1}\n```"]) {
    assert.equal(textCall(t), false, t);
  }
});

test("a turn that ends with a call written as text is asked again, within PI_KEEP_GOING_TEXT_RETRIES", () => {
  const pi = fakePi(); installKeepGoing(pi, options({ PI_KEEP_GOING_TEXT_RETRIES: "1" }));
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("lfm2.5:8b-a1b"));
  // (a command list it can run now becomes a call: see callsFromJson; a plan with nothing to run is asked again)
  pi.fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: '{"analysis": "a", "plan": "fix it"}' }] } });
  const r = settle(pi);
  assert.equal(r.continue, true);
  assert.equal(r.entries.at(-1).content, TEXT_CALL_NUDGE);
  pi.fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "" }] } });
  assert.equal(settle(pi), undefined);   // limit reached
});

test("an empty reply is a call by mistake only for LFM", () => {
  for (const [id, want] of [["lfm2.5:8b-a1b", true], ["gpt-oss:20b", undefined]]) {
    const pi = fakePi(); installKeepGoing(pi, options({}));
    pi.fire("before_agent_start", { systemPrompt: "base" }, ctx(id));
    pi.fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "" }] } });
    assert.equal(settle(pi)?.continue, want, id);
  }
});

test("a real final answer still ends the task", () => {
  const pi = fakePi(); installKeepGoing(pi, options({}));
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("lfm2.5:8b-a1b"));
  pi.fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done: transfer() added, tests pass." }] } });
  assert.equal(settle(pi), undefined);
});

// 2026-12-09: a note after the JSON reply rescued 0 of 12 (LFM copies its own JSON once it is in the conversation, with
// pi's prompt or the compact one). The model now never sees those replies or their notes: the turn is asked again clean.
test("replies that were calls written as text, and their notes, are hidden from the model's next request", () => {
  const pi = fakePi(); installKeepGoing(pi, options({}));
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("lfm2.5:8b-a1b"));
  const task = { role: "user", content: [{ type: "text", text: "fix it" }] };
  const read = { role: "assistant", content: [{ type: "toolCall", id: "1", name: "read", arguments: { path: "a.py" } }] };
  const result = { role: "toolResult", toolCallId: "1", content: [{ type: "text", text: "x = 1" }] };
  const json = { role: "assistant", content: [{ type: "text", text: '{"commands": [{"keystrokes": "ls"}]}' }] };
  const empty = { role: "assistant", content: [{ type: "thinking", thinking: "hm" }] };
  const note = { role: "custom", customType: "keep-going", content: TEXT_CALL_NUDGE };
  const final = { role: "assistant", content: [{ type: "text", text: "Done: tests pass." }] };
  const r = pi.fire("context", { messages: [task, read, result, json, note, empty, note] });
  assert.deepEqual(r.messages, [task, read, result]);
  assert.equal(pi.fire("context", { messages: [task, read, result, final] }), undefined);   // nothing to hide: unchanged
});

test("other models: an empty reply stays in the context; a JSON call written as text is hidden", () => {
  const pi = fakePi(); installKeepGoing(pi, options({}));
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("gpt-oss:20b"));
  const task = { role: "user", content: "x" };
  const empty = { role: "assistant", content: [] };
  const json = { role: "assistant", content: [{ type: "text", text: '{"read": {"path": "a"}}' }] };
  assert.deepEqual(pi.fire("context", { messages: [task, empty, json] }).messages, [task, empty]);
});

// 2026-12-09 #95 (LFM on Ollama with the compact prompt): refactor-dates ended on {"edit": {...}, "bash": {...}} (two calls
// in one object) and perf-top-words on a bare ```diff of the change it meant to make; neither was asked again.
test("several calls in one JSON object, and (for LFM) a bare diff, are calls written as text", () => {
  assert.equal(textCall('{"edit": {"path": "report.py", "edits": []}, "bash": {"command": "python3 -m unittest"}}'), true);
  const diff = "\n\n```diff\n--- a/words.py\n+++ b/words.py\n@@ -13,3 +13,2 @@\n-old\n+new\n```";
  assert.equal(textCall(diff, true), true);
  assert.equal(textCall(diff, false), false);   // other models: a diff can be the answer the person asked for
  assert.equal(textCall('{"summary": "done", "changes_made": ["x"]}'), false);   // a final summary in JSON is an answer
  assert.equal(textCall("I changed words.py:\n```diff\n-a\n+b\n```\nTests pass."), false);
});

// 2026-12-09 #95: 9 of LFM's "empty" replies on Ollama were native calls Ollama left in the thinking field
// (" <|tool_call_start|>[read(path='.../inventory.py')]<|tool_call_end|>"), so pi saw no call and the retries got the
// same. The model made the call correctly; the engine misplaced it. keep-going moves it back into a tool call.
test("parsePythonicCalls reads LFM's native call list", () => {
  assert.deepEqual(parsePythonicCalls("[read(path='/w/a.py', limit=10, offset=1)]"),
    [{ name: "read", arguments: { path: "/w/a.py", limit: 10, offset: 1 } }]);
  assert.deepEqual(parsePythonicCalls(`[bash(command="python3 -m pytest -q"), edit(path='a.py', edits=[{'oldText': 'x\\n', 'newText': "it's"}])]`),
    [{ name: "bash", arguments: { command: "python3 -m pytest -q" } },
     { name: "edit", arguments: { path: "a.py", edits: [{ oldText: "x\n", newText: "it's" }] } }]);
  assert.deepEqual(parsePythonicCalls("[write(path='a', content='''two\nlines''', force=True, n=None, f=-1.5)]"),
    [{ name: "write", arguments: { path: "a", content: "two\nlines", force: true, n: null, f: -1.5 } }]);
  assert.equal(parsePythonicCalls("[read(path='a'"), null);           // cut off
  assert.equal(parsePythonicCalls("[read('a')]"), null);              // positional: not a valid call
  assert.equal(parsePythonicCalls("not a call"), null);
});

test("LFM: a native call left in the thinking field becomes a real tool call", () => {
  const pi = fakePi(); installKeepGoing(pi, options({}));
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("lfm2.5:8b-a1b"));
  const msg = { role: "assistant", stopReason: "stop", content: [
    { type: "thinking", thinking: "Let me read it. <|tool_call_start|>[read(path='/w/inventory.py')]<|tool_call_end|>" },
    { type: "text", text: "" }] };
  const r = pi.fire("message_end", { message: msg });
  assert.equal(r.message.stopReason, "toolUse");
  const calls = r.message.content.filter(c => c.type === "toolCall");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "read"); assert.deepEqual(calls[0].arguments, { path: "/w/inventory.py" });
  assert.ok(calls[0].id);
  assert.equal(r.message.content.find(c => c.type === "thinking").thinking, "Let me read it.");
  // it counts as a call: nothing to retry
  assert.equal(pi.fire("agent_before_settle", { outcome: "completed" }), undefined);
});

test("left alone: a call in thinking when the reply has text or a call, unknown tools, other models, malformed calls", () => {
  const think = { type: "thinking", thinking: "<|tool_call_start|>[read(path='a')]<|tool_call_end|>" };
  const lfm = () => { const pi = fakePi(); installKeepGoing(pi, options({})); pi.fire("before_agent_start", { systemPrompt: "b" }, ctx("lfm2.5:8b-a1b")); return pi; };
  assert.equal(lfm().fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [think, { type: "text", text: "Done." }] } }), undefined);
  assert.equal(lfm().fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [
    { type: "thinking", thinking: "<|tool_call_start|>[rm_rf(path='/')]<|tool_call_end|>" }] } }), undefined);
  assert.equal(lfm().fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [
    { type: "thinking", thinking: "<|tool_call_start|>[read(path='a'<|tool_call_end|>" }] } }), undefined);
  const pi = fakePi(); installKeepGoing(pi, options({})); pi.fire("before_agent_start", { systemPrompt: "b" }, ctx("gpt-oss:20b"));
  assert.equal(pi.fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [think] } }), undefined);
});

// #95 endings the detector still missed: a diff wrapped in JSON, and broken JSON that opens with a tool name.
test("JSON {diff: ...} and broken JSON opening with a tool name are calls written as text", () => {
  assert.equal(textCall('{\n  "diff": "--- a/s.py\\n+++ b/s.py\\n@@ -1 +1 @@\\n-a\\n+b"\n}', true), true);
  assert.equal(textCall('{"diff": "--- a/s.py\\n+++ b/s.py", "summary": "Optimized sessionize."}', true), true);
  assert.equal(textCall('{"diff": "--- a/s.py", "summary": "x"}', false), false);   // other models: may be the asked-for answer
  assert.equal(textCall('{\n  "edit",\n  "path": "o.py",\n  "oldText=\'x\'"}'), true);
  assert.equal(textCall('{\n  "edit": [\n    {\n      "newText": "a\\q"'), true);
});

// #96 endings still missed: {"read": "<path>", "limit": 50} (a tool name first, then its arguments) and a native call
// mangled into JSON ({"read(path='...')]<|tool_call_end|>). A JSON summary after a leaked <think> stays an answer.
test("a JSON object that starts with a tool name, and any reply with LFM's call markers, are calls written as text", () => {
  assert.equal(textCall('{\n  "read": "/w/patch.py",\n  "limit": 50\n}'), true);
  assert.equal(textCall(`{\n  "read(path='/w/todo.py')]<|tool_call_end|>`), true);
  assert.equal(textCall("I will call <|tool_call_start|>[read(path='a')]", true), true);
  assert.equal(textCall('{"summary": "done", "read": "the docs"}'), false);   // first key is not a tool
  assert.equal(textCall('<think>\nok\n</think>\n{"summary": "Multi-currency support added."}'), false);
});

// 2026-12-09 #97: 3 of 20 LFM tasks ended on an Ollama 500 after the model wrote a broken tool call ("invalid tool call
// arguments ... unexpected end of JSON input", "does not match the expected peg-native format"). pi retried the same
// request 3 times and gave up, so the task was graded on half-done files. Such an error is the model's output, not the
// server: the task goes on with a note, the broken attempt is left out of later requests.
test("a broken tool call reported by the engine is followed by a note instead of ending the task", async () => {
  const { BROKEN_CALL_NUDGE } = await import("../keep-going.mjs");
  const pi = fakePi(); installKeepGoing(pi, options({}));
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("lfm2.5:8b-a1b"));
  const broken = { role: "assistant", stopReason: "error", content: [],
    errorMessage: '500: {"message":"llama-server returned invalid tool call arguments for \\"edit\\": unexpected end of JSON input"}' };
  pi.fire("message_end", { message: broken });
  const r = pi.fire("agent_before_settle", { outcome: "error", entries: [] });
  assert.equal(r.continue, true);
  assert.equal(r.entries.at(-1).content, BROKEN_CALL_NUDGE);
  // the broken reply is not sent again
  const kept = pi.fire("context", { messages: [{ role: "user", content: "task" }, broken] });
  assert.deepEqual(kept.messages, [{ role: "user", content: "task" }]);
  // a format error counts too; at most 3 per task
  const fmt = { ...broken, errorMessage: "llama-server chat error: map[code:500 message:The model produced output that does not match the expected peg-native format]" };
  for (let i = 0; i < 2; i++) { pi.fire("message_end", { message: fmt }); assert.equal(pi.fire("agent_before_settle", { outcome: "error", entries: [] }).continue, true); }
  pi.fire("message_end", { message: fmt });
  assert.equal(pi.fire("agent_before_settle", { outcome: "error", entries: [] }), undefined);
});

test("other engine errors still end the task", () => {
  const pi = fakePi(); installKeepGoing(pi, options({}));
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("lfm2.5:8b-a1b"));
  pi.fire("message_end", { message: { role: "assistant", stopReason: "error", content: [], errorMessage: "connect ECONNREFUSED 127.0.0.1:11434" } });
  assert.equal(pi.fire("agent_before_settle", { outcome: "error", entries: [] }), undefined);
});

// 2026-12-10 #98: 65 LFM replies were JSON in a terminal-agent format instead of tool calls
// ({"analysis", "plan", "commands": [{"keystrokes": "cat events.py\n"}]}); retry notes did not change that (ics-recurrence:
// 8 notes, 1 tool call). The commands say exactly what to run, so they run.
test("callsFromJson reads the terminal-agent command list LFM writes as text", async () => {
  const { callsFromJson } = await import("../keep-going.mjs");
  const tools = new Set(["bash", "view_file", "run_tests"]);
  assert.deepEqual(callsFromJson('{"analysis": "a", "plan": "p", "commands": [{"keystrokes": "cd /w\\n", "end": 0}, {"keystrokes": "python3 -m unittest -v\\n", "end": 5}]}', tools),
    [{ name: "bash", arguments: { command: "cd /w\npython3 -m unittest -v" } }]);
  assert.deepEqual(callsFromJson('{"commands": [{"tool_name": "view_file", "arguments": {"path": "events.py"}}]}', tools),
    [{ name: "view_file", arguments: { path: "events.py" } }]);
  assert.deepEqual(callsFromJson('```json\n{"tool_calls": [{"name": "bash", "arguments": "ls"}, {"name": "run_tests", "arguments": {}}]}\n```', tools),
    [{ name: "bash", arguments: { command: "ls" } }, { name: "run_tests", arguments: {} }]);
  assert.deepEqual(callsFromJson('{"commands": [{"command": "pwd\\n", "duration": 0.1}, {"tool": "run_tests", "args": {}}, {"command": "ls"}]}', tools),
    [{ name: "bash", arguments: { command: "pwd" } }, { name: "run_tests", arguments: {} }, { name: "bash", arguments: { command: "ls" } }]);
  // anything unclear: no call (the retry note handles it)
  for (const t of ['{"commands": [{"tool": "touch", "path": "a"}]}', '{"commands": [{"text": "cat a"}]}', '{"commands": []}',
                   '{"summary": "done"}', '{"tool_call": "view_file"}', '{"commands": [{"tool_name": "edit", "arguments": {"path": "a"}}]}', 'Done.'])
    assert.equal(callsFromJson(t, tools), null, t);
});

test("LFM: a command list written as text runs as tool calls", () => {
  const pi = fakePi(); pi.getActiveTools = () => ["view_file", "bash"];
  installKeepGoing(pi, options({}));
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("lfm2.5:8b-a1b"));
  const r = pi.fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [
    { type: "thinking", thinking: "look" }, { type: "text", text: '{"analysis": "x", "commands": [{"keystrokes": "cat events.py\\n"}]}' }] } });
  assert.equal(r.message.stopReason, "toolUse");
  assert.deepEqual(r.message.content.filter(c => c.type === "toolCall").map(c => [c.name, c.arguments]), [["bash", { command: "cat events.py" }]]);
  assert.equal(r.message.content.some(c => c.type === "text"), false);
  // other models keep their text
  const other = fakePi(); installKeepGoing(other, options({}));
  other.fire("before_agent_start", { systemPrompt: "base" }, ctx("gpt-oss:20b"));
  assert.equal(other.fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: '{"commands": [{"keystrokes": "ls\\n"}]}' }] } }), undefined);
});

test("the text-call note names the tools the model has", () => {
  const pi = fakePi(); pi.getActiveTools = () => ["view_file", "replace_lines", "bash"];
  installKeepGoing(pi, options({}));
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("lfm2.5:8b-a1b"));
  pi.fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: '{"plan": "x"}' }] } });
  const note = settle(pi).entries.at(-1);
  assert.match(note.content, /view_file, replace_lines or bash/);
  assert.doesNotMatch(note.content, /\bedit\b/);
  // and it is left out of later requests like the fixed note
  const kept = pi.fire("context", { messages: [{ role: "user", content: "t" }, { role: "custom", customType: "keep-going", content: note.content }] });
  assert.equal(kept.messages.length, 1);
});

// #99: 25 LFM calls named tools it does not have (edit_lines 16, read_file, edit_file, fix_lines, find_lines, grep,
// find); each came back "tool not found". A name that plainly means one of its tools is sent to that tool.
test("LFM: a made-up tool name that means one of its tools is sent to that tool", () => {
  const pi = fakePi(); pi.getActiveTools = () => ["view_file", "replace_lines", "find_text", "bash"];
  installKeepGoing(pi, options({}));
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("lfm2.5:8b-a1b"));
  const call = (name, id = "c1") => ({ type: "toolCall", id, name, arguments: { path: "a.py" } });
  const r = pi.fire("message_end", { message: { role: "assistant", stopReason: "toolUse", content: [call("edit_lines"), call("read_file", "c2"), call("grep", "c3"), call("view_file", "c4")] } });
  assert.deepEqual(r.message.content.map(c => c.name), ["replace_lines", "view_file", "find_text", "view_file"]);
  assert.deepEqual(r.message.content.map(c => c.id), ["c1", "c2", "c3", "c4"]);
  // known names or names with no clear meaning: unchanged
  assert.equal(pi.fire("message_end", { message: { role: "assistant", stopReason: "toolUse", content: [call("view_file"), call("summary", "c2")] } }), undefined);
});

// 2026-12-10 #100: 14 of 20 LFM tasks ended with no passing test run after the last change (thread-safe-metrics: one
// write, then "now thread-safe", visible tests failing). LFM gets a note to run the tests before it finishes (3 at most).
test("LFM: finishing with changes no passing test run has checked gets a run-the-tests note", async () => {
  const { VERIFY_NUDGE } = await import("../keep-going.mjs");
  const lfm = () => { const pi = fakePi(); pi.getActiveTools = () => ["view_file", "replace_lines", "run_tests", "bash"];
    installKeepGoing(pi, options({})); pi.fire("before_agent_start", { systemPrompt: "b" }, ctx("lfm2.5:8b-a1b")); return pi; };
  const done = pi => { pi.fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done." }] } }); return settle(pi); };
  let pi = lfm();
  pi.fire("tool_result", { toolName: "replace_lines", isError: false, input: {} });
  let r = done(pi);
  assert.equal(r.continue, true); assert.match(r.entries.at(-1).content, /run_tests/);
  assert.ok(r.entries.at(-1).content.startsWith(VERIFY_NUDGE.slice(0, 30)));
  // a passing run after the change: it may finish
  pi.fire("tool_result", { toolName: "run_tests", isError: false, input: {} });
  assert.equal(done(pi), undefined);
  // a bash test run counts too; a failing one does not
  pi = lfm();
  pi.fire("tool_result", { toolName: "create_file", isError: false, input: {} });
  pi.fire("tool_result", { toolName: "bash", isError: true, input: { command: "python3 -m unittest -v" } });
  assert.equal(done(pi).continue, true);
  pi.fire("tool_result", { toolName: "bash", isError: false, input: { command: "cd /w && python3 -m pytest -q" } });
  assert.equal(done(pi), undefined);
  // nothing changed: nothing to check; at most 3 notes
  assert.equal(done(lfm()), undefined);
  pi = lfm(); pi.fire("tool_result", { toolName: "replace_lines", isError: false, input: {} });
  for (let i = 0; i < 3; i++) assert.equal(done(pi).continue, true);
  assert.equal(done(pi), undefined);
  // other models: unchanged
  const other = fakePi(); installKeepGoing(other, options({})); other.fire("before_agent_start", { systemPrompt: "b" }, ctx("gpt-oss:20b"));
  other.fire("tool_result", { toolName: "write", isError: false, input: {} });
  assert.equal(done(other), undefined);
});

// #101: LFM ended parse-config on {"path": "config.py", 'start': 1, 'end': 100} and calc-evaluator on
// {"cwd": ..., "files": [...]}: calls written as text with argument keys only. For LFM a reply that is only a JSON object
// of tool-argument keys is a call; any other key ({"port": 8080}, {"result": ...}) can be a real answer. Other models: unchanged.
test("LFM: a bare JSON object with no answer in it is a call written as text", () => {
  assert.equal(textCall(`{\n  "path": "config.py",\n  'start': 1,\n  'end': 100\n}`, true), true);
  assert.equal(textCall('{"cwd": "/w", "files": ["calc.py"]}', true), true);
  assert.equal(textCall('{"start": 0, "end": 400}', true), true);
  assert.equal(textCall('{"summary": "done", "changes_made": ["x"]}', true), false);
  assert.equal(textCall('{"result": "All 5 tests pass."}', true), false);
  assert.equal(textCall('{"path": "a.py", "port": 8080}', true), false);
  assert.equal(textCall('{"cwd": "/w", "files": ["calc.py"]}', false), false);
});

// #101: bugfix-inventory ran the tests, saw 2 fail, explained why in prose and stopped without a change.
test("LFM: finishing right after a failing test run gets the run-the-tests note too", () => {
  const pi = fakePi(); pi.getActiveTools = () => ["view_file", "run_tests", "bash"];
  installKeepGoing(pi, options({})); pi.fire("before_agent_start", { systemPrompt: "b" }, ctx("lfm2.5:8b-a1b"));
  pi.fire("tool_result", { toolName: "run_tests", isError: true, input: {} });
  pi.fire("message_end", { message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Two tests fail because remove raises." }] } });
  assert.equal(settle(pi).continue, true);
});

// 2026-12-10 ladder-1m write-greet: LFM began a JSON plan as its reply and never closed it (22,675 characters in 60 s,
// "plan" and "analysis" again and again, then the task's time ran out). Such a reply is stopped once it repeats a plan key
// (or passes 6,000 characters) and the turn is asked again with the text-call note.
test("LFM: a JSON plan written as the reply that runs on is stopped and asked again", () => {
  const sent = [];
  const pi = fakePi(); pi.sendUserMessage = text => sent.push(text); pi.getActiveTools = () => ["view_file", "bash"];
  installKeepGoing(pi, options({}));
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("lfm2.5:8b-a1b"));
  const c = { abort() { this.aborted = true; } };
  const text = delta => pi.fire("message_update", { assistantMessageEvent: { type: "text_delta", delta } }, c);
  pi.fire("message_start", { message: { role: "assistant" } });
  text('\n\n{\n  "plan": "First, list the files.",\n  "analysis": "We need greet.py.",\n');
  assert.equal(c.aborted, undefined, "one plan is not a runaway");
  text('  "plan": "We will run the tests."');
  assert.equal(c.aborted, true);
  pi.fire("message_end", { message: { role: "assistant", stopReason: "aborted", content: [{ type: "text", text: "{..." }] } });
  pi.fire("agent_settled", { aborted: true });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^Your last reply was a tool call or a plan written as text/);
  assert.match(sent[0], /view_file or bash/);
  // a long reply that is prose, and other models: left alone
  const c2 = { abort() { this.aborted = true; } };
  pi.fire("message_start", { message: { role: "assistant" } });
  pi.fire("message_update", { assistantMessageEvent: { type: "text_delta", delta: "Done. " + "plan: x. ".repeat(1000) } }, c2);
  assert.equal(c2.aborted, undefined);
  const other = fakePi(); installKeepGoing(other, options({})); other.fire("before_agent_start", { systemPrompt: "b" }, ctx("gpt-oss:20b"));
  const c3 = { abort() { this.aborted = true; } };
  other.fire("message_start", { message: { role: "assistant" } });
  other.fire("message_update", { assistantMessageEvent: { type: "text_delta", delta: '{"plan": "a", "plan": "b"}' } }, c3);
  assert.equal(c3.aborted, undefined);
});

test("LFM: a JSON reply past 6,000 characters is stopped", () => {
  const pi = fakePi(); installKeepGoing(pi, options({}));
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("lfm2.5:8b-a1b"));
  const c = { abort() { this.aborted = true; } };
  pi.fire("message_start", { message: { role: "assistant" } });
  pi.fire("message_update", { assistantMessageEvent: { type: "text_delta", delta: '{"analysis": "' + "x".repeat(6100) } }, c);
  assert.equal(c.aborted, true);
});
