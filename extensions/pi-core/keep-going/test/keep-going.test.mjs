import test from "node:test";
import assert from "node:assert/strict";
import { installKeepGoing, options, rulesFor, LENGTH_NUDGE, RULES } from "../keep-going.mjs";

function fakePi() {
  const handlers = {};
  return { on: (name, fn) => { (handlers[name] ??= []).push(fn); }, fire: (name, ev, ctx) => handlers[name]?.map(fn => fn(ev, ctx)).find(r => r !== undefined) };
}
const ctx = id => ({ model: { provider: "ollama", id } });
const turn = (pi, stopReason) => pi.fire("message_end", { message: { role: "assistant", stopReason } });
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
