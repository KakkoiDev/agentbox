import test from "node:test";
import assert from "node:assert/strict";
import { installKeepGoing, options, rulesFor, lengthNote, LENGTH_NUDGE, RULES, CARRY, DRAFT_AFTER } from "../keep-going.mjs";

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

test("no draft note once something was written, or when turned off", () => {
  const pi = fakePi(); installKeepGoing(pi, options({}));
  pi.fire("before_agent_start", { systemPrompt: "base" }, ctx("m"));
  pi.fire("tool_result", { toolName: "write", content: [] });
  for (let i = 0; i < DRAFT_AFTER * 2; i++) assert.equal(pi.fire("tool_result", { toolName: "bash", content: [] }), undefined);
  const off = fakePi(); installKeepGoing(off, options({ PI_KEEP_GOING_DRAFT_AFTER: "0" }));
  off.fire("before_agent_start", { systemPrompt: "base" }, ctx("m"));
  for (let i = 0; i < DRAFT_AFTER * 2; i++) assert.equal(off.fire("tool_result", { toolName: "bash", content: [] }), undefined);
});
