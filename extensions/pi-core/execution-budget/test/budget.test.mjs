import { test } from "node:test";
import assert from "node:assert/strict";
import { installExecutionBudget, options, readOnly, budgetStopped } from "../budget.mjs";

const KEY = Symbol.for("agentbox.execution-budget.v1");
function setup(extra = {}) {
  delete globalThis[KEY];
  let clock = 0;
  const handlers = {}, entries = [];
  const pi = { on(name, fn) { (handlers[name] ??= []).push(fn); }, appendEntry(name, data) { entries.push(data); } };
  const ctx = { model: { provider: "ollama", api: "openai-completions", id: "gemma4:26b" }, abort() { this.aborted = true; } };
  const controller = installExecutionBudget(pi, { enabled: true, deadline: 100000, tools: 5, chars: 100, maxTokens: 4096, finalizeMs: 15000, ...extra }, { now: () => clock });
  const emit = (name, event = {}, c = ctx) => handlers[name]?.reduce((out, fn) => fn(event, c) ?? out, undefined);
  return { emit, ctx, entries, ...controller, setTime: t => { clock = t; } };
}
test("disabled unless supervisor opts in", () => {
  assert.equal(options({ AGENTBOX_DEADLINE: "100" }).enabled, false);
  assert.equal(options({ AGENTBOX_DEADLINE: "100", PI_EXEC_BUDGET: "1" }).enabled, true);
});
test("tool allowance is enforced before execution", () => {
  const g = setup({ tools: 1 });
  assert.equal(g.emit("tool_call", { toolName: "write", input: { path: "x" } }), undefined);
  assert.equal(g.emit("tool_call", { toolName: "write", input: { path: "y" } }).block, true);
  assert.equal(g.stats.allowed, 1);
});
test("two failed identical calls block the third, but not an alternative", () => {
  const g = setup();
  for (let i = 0; i < 2; i++) {
    const call = { toolName: "bash", toolCallId: String(i), input: { command: "false" } };
    assert.equal(g.emit("tool_call", call), undefined);
    g.emit("tool_result", { ...call, isError: true, content: [] });
  }
  assert.equal(g.emit("tool_call", { toolName: "bash", input: { command: "false" } }).block, true);
  assert.equal(g.emit("tool_call", { toolName: "bash", input: { command: "true" } }), undefined);
});
test("unchanged reads blocked before third call; writes invalidate read history", () => {
  const g = setup({ tools: 10 });
  const read = { toolName: "read", toolCallId: "r", input: { path: "a" } };
  for (let i = 0; i < 2; i++) {
    assert.equal(g.emit("tool_call", read), undefined);
    g.emit("tool_result", { ...read, content: [{ type: "text", text: "same" }] });
  }
  assert.equal(g.emit("tool_call", read).block, true);
  const edit = { toolName: "edit", toolCallId: "e", input: {} };
  g.emit("tool_call", edit); g.emit("tool_result", edit);
  assert.equal(g.emit("tool_call", read), undefined);
});
test("finalization blocks tools and lowers recognized local generation budgets", () => {
  const g = setup(); g.setTime(90000);
  assert.equal(g.emit("tool_call", { toolName: "bash", input: {} }).block, true);
  const payload = g.emit("before_provider_request", { payload: { max_tokens: 2000, reasoning_effort: "high" } });
  assert.equal(payload.max_tokens, 768); assert.equal(payload.reasoning_effort, "none");
  assert.equal(g.emit("before_provider_request", { payload: {} }, { model: { provider: "other" } }), undefined);
});
test("reasoning abort is terminal; usage is counted when reported", () => {
  const g = setup({ chars: 5 });
  g.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", delta: "123456" } });
  assert.equal(g.ctx.aborted, true); assert.equal(budgetStopped(), true);
  g.emit("message_end", { message: { role: "assistant", content: [], usage: { output: 10, reasoningTokens: 6 } } });
  assert.equal(g.stats.outputTokens, 10); assert.equal(g.stats.reasoningTokens, 6);
});
test("reported total token budget constrains the next generation", () => {
  const g = setup({ totalTokens: 100 });
  g.emit("message_end", { message: { role: "assistant", content: [], usage: { output: 90 } } });
  assert.equal(g.emit("before_provider_request", { payload: {} }).max_tokens, 10);
  g.emit("message_end", { message: { role: "assistant", content: [], usage: { output: 10 } } });
  g.emit("before_provider_request", { payload: {} });
  assert.equal(g.ctx.aborted, true);
});
test("shell read recognition rejects mutations", () => {
  assert.equal(readOnly("bash", { command: "rg x ." }), true);
  assert.equal(readOnly("bash", { command: "find . -delete" }), false);
  assert.equal(readOnly("bash", { command: "cat a > b" }), false);
});
