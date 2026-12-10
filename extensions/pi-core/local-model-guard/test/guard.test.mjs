import { rmSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { installLocalModelGuard, options, listFolder, profileFor } from "../guard.mjs";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// temp folders removed when the tests exit (they piled up in /tmp: agentbox test/temp-dir.mjs)
const tmpMade = [];
process.on("exit", () => { for (const d of tmpMade) try { rmSync(d, { recursive: true, force: true }); } catch {} });
const tempDir = (prefix) => { const d = mkdtempSync(join(tmpdir(), prefix)); tmpMade.push(d); return d; };

function fakePi({ tools = ["bash", "read", "edit", "write"], thinking = "off" } = {}) {
  const handlers = {}, sent = [], entries = [];
  const pi = {
    on: (name, fn) => { (handlers[name] ||= []).push(fn); },
    getActiveTools: () => tools,
    getThinkingLevel: () => thinking,
    sendUserMessage: text => sent.push(text),
    appendEntry: (type, data) => entries.push({ type, data }),
    registerCommand: () => {},
  };
  const emit = async (name, event = {}, ctx = {}) => {
    let out;
    for (const fn of handlers[name] || []) out = (await fn({ type: name, ...event }, ctx)) ?? out;
    return out;
  };
  return { pi, emit, sent, entries };
}
const ctx = { model: { provider: "ollama", id: "gemma4:26b-mlx" }, thinkingLevel: "off", abort() { this.aborted = true; } };
const assistant = (content, stopReason = "stop") => ({ role: "assistant", content, stopReason });
const settle = (emit, extra = {}) => emit("agent_before_settle", { outcome: "completed", continue: false, entries: [], ...extra }, ctx);
const opts = { ...options({}), idleMs: 0 };

test("gemma4 on Ollama with thinking off gets reasoning_effort none; other models are untouched", async () => {
  const { pi, emit } = fakePi();
  installLocalModelGuard(pi, opts);
  assert.deepEqual(await emit("before_provider_request", { payload: { model: "gemma4:26b-mlx", stream: true } }, ctx),
    { model: "gemma4:26b-mlx", stream: true, reasoning_effort: "none" });
  assert.equal(await emit("before_provider_request", { payload: { model: "q" } }, { ...ctx, model: { provider: "ollama", id: "qwen3.8:27b-mlx" } }), undefined);
});

test("a tool call written as text (gemma's bank-transfer run) becomes a real tool call", async () => {
  const { pi, emit } = fakePi();
  installLocalModelGuard(pi, opts);
  const out = await emit("message_end", { message: assistant([
    { type: "thinking", thinking: "plan" },
    { type: "text", text: 'I will begin by listing the files.\n<tool> bash {   command: "ls -R" } </tool>' },
  ]) }, ctx);
  assert.equal(out.message.stopReason, "toolUse");
  assert.deepEqual(out.message.content.map(c => c.type), ["thinking", "text", "toolCall"]);
  assert.deepEqual(out.message.content[2].arguments, { command: "ls -R" });
  assert.equal(await settle(emit), undefined, "a repaired turn needs no nudge");
});

test("thinking-only turns (gemma's feature-todo run) are nudged, at most maxNudges times per request", async () => {
  const { pi, emit } = fakePi();
  installLocalModelGuard(pi, { ...opts, maxNudges: 2 });
  await emit("before_agent_start");
  for (const expected of [true, true, false]) {
    await emit("message_end", { message: assistant([{ type: "thinking", thinking: "I should edit todo.py" }]) }, ctx);
    const out = await settle(emit);
    assert.equal(Boolean(out?.continue), expected);
    if (expected) assert.match(out.entries.at(-1).content, /no tool call and no answer/);
  }
  await emit("before_agent_start"); // the person's next request gets a fresh budget
  await emit("message_end", { message: assistant([]) }, ctx);
  assert.equal((await settle(emit)).continue, true);
});

test("answers, real tool calls, aborted runs and runs already continuing are left alone", async () => {
  const { pi, emit } = fakePi();
  installLocalModelGuard(pi, opts);
  await emit("message_end", { message: assistant([{ type: "text", text: "All tests pass." }]) }, ctx);
  assert.equal(await settle(emit), undefined);
  await emit("message_end", { message: assistant([{ type: "toolCall", id: "1", name: "bash", arguments: {} }], "toolUse") }, ctx);
  assert.equal(await settle(emit), undefined);
  await emit("message_end", { message: assistant([{ type: "thinking", thinking: "x" }]) }, ctx);
  assert.equal(await settle(emit, { outcome: "aborted" }), undefined);
  assert.equal(await settle(emit, { continue: true }), undefined);
});

test("a stalled request is aborted and asked to continue once", async () => {
  let t = 0; const pending = [];
  const timers = { setTimeout: (fn, ms) => { pending.push({ fn, at: t + ms }); return pending.length; }, clearTimeout: id => { pending[id - 1] = null; } };
  const { pi, emit, sent } = fakePi();
  installLocalModelGuard(pi, { ...opts, idleMs: 60_000, totalMs: 600_000 }, { now: () => t, timers });
  const c = { ...ctx };
  await emit("message_start", { message: { role: "assistant" } }, c);
  t = 30_000; await emit("message_update", {}, c);
  const run = () => { const due = pending.filter(Boolean).filter(p => p.at <= t); due.forEach(p => { pending[pending.indexOf(p)] = null; p.fn(); }); };
  t = 60_000; run(); assert.equal(c.aborted, undefined, "activity at 30s kept it alive");
  t = 95_000; run(); run();
  assert.equal(c.aborted, true);
  await emit("agent_settled", { aborted: true }, c);
  assert.equal(sent.length, 1);
  await emit("before_agent_start", {}, c); // the guard's own follow-up keeps the nudge count
  await emit("agent_settled", { aborted: true }, c);
  assert.equal(sent.length, 1, "no resend without a new stall");
});

test("PI_GUARD=off disables everything", async () => {
  const { pi, emit } = fakePi();
  installLocalModelGuard(pi, options({ PI_GUARD: "off" }));
  assert.equal(await emit("before_provider_request", { payload: {} }, ctx), undefined);
});

test("leaked template tokens are removed from the answer", async () => {
  const { pi, emit } = fakePi();
  installLocalModelGuard(pi, opts);
  const out = await emit("message_end", { message: assistant([{ type: "text", text: "<|channel|>Done.<channel|>" }]) }, ctx);
  assert.equal(out.message.content[0].text, "Done.");
  assert.equal(await emit("message_end", { message: assistant([{ type: "text", text: "a <b> c" }]) }, ctx), undefined);
});

test("a reasoning loop is stopped and the model is asked to act, within the nudge budget", async () => {
  const { pi, emit, sent } = fakePi();
  installLocalModelGuard(pi, opts);
  const c = { ...ctx };
  await emit("before_agent_start", {}, c);
  await emit("agent_start", {}, c);
  const think = delta => emit("message_update", { assistantMessageEvent: { type: "thinking_delta", delta } }, c);
  await think("The test fails.\nI should read app.py.\nThen fix the import.\n");
  assert.equal(c.aborted, undefined);
  await think("Wait.\nThe test fails.\nI should read app.py.\nThen fix the import.\n");
  assert.equal(c.aborted, true);
  await emit("agent_settled", { aborted: true }, c);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /repeated the same lines/);
});

test("PI_GUARD_LOOP_WATCH=off leaves repeated reasoning alone", async () => {
  const { pi, emit } = fakePi();
  installLocalModelGuard(pi, { ...opts, loopWatch: false });
  const c = { ...ctx };
  await emit("agent_start", {}, c);
  const lines = "a\nb\nc\n";
  await emit("message_update", { assistantMessageEvent: { type: "thinking_delta", delta: lines + "x\n" + lines } }, c);
  assert.equal(c.aborted, undefined);
});

test("broken tool JSON is retried once, but not after a tool changed something", async () => {
  const broken = { role: "assistant", content: [], stopReason: "error", errorMessage: "error parsing tool call: raw='{\"path\":' err=unexpected end of JSON input" };
  const { pi, emit } = fakePi();
  installLocalModelGuard(pi, opts);
  await emit("before_agent_start");
  await emit("agent_start");
  await emit("message_end", { message: broken }, ctx);
  const out = await settle(emit, { outcome: "error" });
  assert.equal(out.continue, true);
  assert.match(out.entries.at(-1).content, /incomplete tool JSON/);

  await emit("before_agent_start");
  await emit("agent_start");
  await emit("tool_execution_start", { toolName: "write" }, ctx);
  await emit("message_end", { message: broken }, ctx);
  assert.equal(await settle(emit, { outcome: "error" }), undefined, "a write may already have run: do not replay");
});

test("a turn past the compaction share compacts once with the open work kept", async () => {
  const later = [];
  const timers = { setTimeout: fn => later.push(fn), clearTimeout() {} };
  const { pi, emit } = fakePi();
  installLocalModelGuard(pi, { ...opts, compactAt: 0.6 }, { timers });
  const compacts = [];
  const c = { ...ctx, getContextUsage: () => ({ tokens: 20_000, contextWindow: 32_768 }), compact: o => compacts.push(o) };
  await emit("agent_start", {}, c);
  await emit("agent_end", {}, c);
  await emit("agent_end", {}, c);
  later.splice(0).forEach(fn => fn());
  assert.equal(compacts.length, 1);
  assert.match(compacts[0].customInstructions, /Keep the open work/);
  const small = { ...c, getContextUsage: () => ({ tokens: 10_000, contextWindow: 32_768 }) };
  await emit("agent_start", {}, small);
  await emit("agent_end", {}, small);
  later.splice(0).forEach(fn => fn());
  assert.equal(compacts.length, 1);
});

// --- gpt-oss profile -----------------------------------------------------------------------------------------------

const gpt = { ...ctx, model: { provider: "ollama", id: "gpt-oss:20b" } };

test("gpt-oss: no reasoning_effort by default; PI_GUARD_GPT_OSS_EFFORT opts in when thinking is off; a set effort is kept", async () => {
  const run = async (o, payload, c = gpt) => { const { pi, emit } = fakePi(); installLocalModelGuard(pi, o); return emit("before_provider_request", { payload }, c); };
  assert.equal(await run(opts, { model: "gpt-oss:20b" }), undefined);
  assert.deepEqual(await run({ ...opts, gptOssEffort: "low" }, { model: "gpt-oss:20b" }), { model: "gpt-oss:20b", reasoning_effort: "low" });
  assert.equal(await run({ ...opts, gptOssEffort: "default" }, { model: "gpt-oss:20b" }), undefined);
  assert.equal(await run({ ...opts, gptOssEffort: "low" }, { model: "gpt-oss:20b", reasoning_effort: "high" }), undefined, "pi already chose an effort");
  assert.equal(await run({ ...opts, gptOssEffort: "low" }, { model: "gpt-oss:20b" }, { ...gpt, thinkingLevel: "medium" }), undefined, "thinking on: pi decides");
  assert.equal(await run({ ...options({ PI_GUARD_PROFILE: "off" }), gptOssEffort: "low" }, { model: "gpt-oss:20b" }), undefined);
  assert.equal(await run({ ...opts, gptOssEffort: "low" }, { model: "q" }, { ...ctx, model: { provider: "ollama", id: "qwen3.8:27b-mlx" } }), undefined, "other models untouched");
  assert.equal(options({ PI_GUARD_GPT_OSS_EFFORT: "high" }).gptOssEffort, "high");
});

test("listFolder lists files with folders indented, skipping hidden and build folders, within a limit", () => {
  const dir = tempDir("guard-ls-");
  mkdirSync(join(dir, "bank")); mkdirSync(join(dir, ".git")); mkdirSync(join(dir, "__pycache__"));
  writeFileSync(join(dir, "bank", "ledger.py"), ""); writeFileSync(join(dir, "test_bank.py"), ""); writeFileSync(join(dir, ".env"), "");
  assert.equal(listFolder(dir), "bank/\n  ledger.py\ntest_bank.py");
  assert.equal(listFolder(dir, { max: 1 }), "bank/\n… and 2 more");
});

test("gpt-oss gets the working folder in the system prompt; other models only with PI_GUARD_LIST_FILES=on", async () => {
  const dir = tempDir("guard-sp-");
  writeFileSync(join(dir, "words.py"), "");
  const run = async (o, model) => { const { pi, emit } = fakePi(); installLocalModelGuard(pi, o);
    return emit("before_agent_start", { prompt: "x", systemPrompt: "BASE" }, { ...ctx, cwd: dir, model: { provider: "ollama", id: model } }); };
  const out = await run(opts, "gpt-oss:20b");
  assert.match(out.systemPrompt, /^BASE\n\n## Working folder\n[\s\S]*words\.py[\s\S]*read takes a file path, not a folder/);
  assert.equal(await run(opts, "qwen3.8:27b-mlx"), undefined);
  assert.match((await run({ ...opts, listFiles: "on" }, "qwen3.8:27b-mlx")).systemPrompt, /words\.py/);
  assert.equal(await run({ ...opts, listFiles: "off" }, "gpt-oss:20b"), undefined);
});

test("gpt-oss: read on a folder gets a hint to list it with bash", async () => {
  const { pi, emit } = fakePi();
  installLocalModelGuard(pi, opts);
  const ev = { toolName: "read", input: { path: "" }, content: [{ type: "text", text: "EISDIR: illegal operation on a directory, read" }], isError: true };
  const out = await emit("tool_result", ev, gpt);
  assert.match(out.content.at(-1).text, /is a folder\. List it with bash \(ls\)/);
  assert.equal(await emit("tool_result", ev, ctx), undefined, "not for other models");
  assert.equal(await emit("tool_result", { ...ev, isError: false }, gpt), undefined);
  assert.equal(profileFor("gpt-oss:20b").id, "gpt-oss");
});

test("Inkling: a turn that thinks past its budget is stopped and told to write its draft; other models are untouched", async () => {
  const run = async (id, extra = {}) => {
    const { pi, emit, sent } = fakePi();
    installLocalModelGuard(pi, { ...opts, loopWatch: false, ...extra });
    const c = { ...ctx, model: { provider: "ollama", id } };
    await emit("before_agent_start", {}, c);
    await emit("agent_start", {}, c);
    await emit("message_start", { message: { role: "assistant" } }, c);
    for (let i = 0; i < 45; i++) await emit("message_update", { assistantMessageEvent: { type: "thinking_delta", delta: "x".repeat(1000) } }, c);
    await emit("agent_settled", { aborted: Boolean(c.aborted) }, c);
    return { aborted: c.aborted, sent };
  };
  const ink = await run("inkling-2-mini:26b-a5b-nvfp4");
  assert.equal(ink.aborted, true);
  assert.match(ink.sent[0], /write your current draft to the file now/);
  assert.equal((await run("qwen3.8:27b-mlx")).aborted, undefined);
  assert.equal((await run("qwen3.8:27b-mlx", { thinkBudget: 30000 })).aborted, true);   // PI_GUARD_THINK_BUDGET for any model
  assert.equal((await run("inkling-2-mini:26b-a5b-nvfp4", { thinkBudget: 0 })).aborted, undefined);   // 0 turns it off
  assert.equal(options({ PI_GUARD_THINK_BUDGET: "0" }).thinkBudget, 0);
  assert.equal(options({}).thinkBudget, null);
});

test("the thinking budget counts per message and stops at most maxBudgetStops times per request", async () => {
  const { pi, emit, sent } = fakePi();
  installLocalModelGuard(pi, { ...opts, loopWatch: false, maxBudgetStops: 2 });
  const c = { ...ctx, model: { provider: "ollama", id: "inkling-2-mini:26b-a5b-iq4_NL" } };
  await emit("before_agent_start", {}, c);
  await emit("agent_start", {}, c);
  for (let round = 0; round < 3; round++) {
    c.aborted = undefined;
    await emit("message_start", { message: { role: "assistant" } }, c);
    await emit("message_update", { assistantMessageEvent: { type: "thinking_delta", delta: "y".repeat(30000) } }, c);
    await emit("message_start", { message: { role: "assistant" } }, c);   // a new message starts from zero
    await emit("message_update", { assistantMessageEvent: { type: "thinking_delta", delta: "y".repeat(30000) } }, c);
    assert.equal(c.aborted, undefined);
    await emit("message_update", { assistantMessageEvent: { type: "thinking_delta", delta: "y".repeat(15000) } }, c);
    await emit("agent_settled", { aborted: Boolean(c.aborted) }, c);
    await emit("before_agent_start", {}, c);   // the guard's own follow-up: same request
  }
  assert.equal(sent.length, 2);
});

test("after a thinking-budget stop: a lower thinking level until the next request, and the stopped thinking's tail with the nudge", async () => {
  const { pi, emit, sent } = fakePi({ thinking: "high" });
  let level = "high";
  pi.getThinkingLevel = () => level;
  pi.setThinkingLevel = l => { level = l; };
  installLocalModelGuard(pi, { ...opts, loopWatch: false, afterStopThinking: "low", carryThought: 20 });
  const c = { ...ctx, model: { provider: "ollama", id: "inkling-2-mini:26b-a5b-nvfp4" } };
  await emit("before_agent_start", {}, c);
  await emit("agent_start", {}, c);
  await emit("message_start", { message: { role: "assistant" } }, c);
  await emit("message_update", { assistantMessageEvent: { type: "thinking_delta", delta: "z".repeat(40000) } }, c);
  await emit("message_update", { assistantMessageEvent: { type: "thinking_delta", delta: "so the plan is: X" } }, c);
  await emit("agent_settled", { aborted: Boolean(c.aborted) }, c);
  assert.equal(level, "low");
  assert.match(sent[0], /write your current draft/);
  assert.match(sent[0], /<thinking-so-far>\nzzzso the plan is: X\n<\/thinking-so-far>/);
  await emit("before_agent_start", {}, c);   // the guard's follow-up keeps the low level
  assert.equal(level, "low");
  await emit("before_agent_start", {}, c);   // a new request from the person: their level again
  assert.equal(level, "high");
  const o = options({ PI_GUARD_AFTER_STOP_THINKING: "minimal", PI_GUARD_CARRY_THOUGHT: "3000", PI_GUARD_THINK_NUDGE: "Act now." });
  assert.deepEqual([o.afterStopThinking, o.carryThought, o.thinkNudge], ["minimal", 3000, "Act now."]);
  assert.deepEqual([options({}).afterStopThinking, options({}).carryThought], ["", 0]);
});

test("after a thinking-budget stop, summarizeThought sends the model's own summary of its stopped thinking", async () => {
  const { pi, emit, sent, entries } = fakePi({ thinking: "high" });
  let asked;
  const fetchImpl = async (url, init) => { asked = { url, body: JSON.parse(init.body) }; return { json: async () => ({ choices: [{ message: { content: "1. use a dict\n2. next: write parse()" } }] }) }; };
  installLocalModelGuard(pi, { ...opts, loopWatch: false, summarizeThought: true, carryThought: 10 }, { fetchImpl });
  const c = { ...ctx, model: { provider: "ollama", id: "inkling-2-mini:26b-a5b-nvfp4", baseUrl: "http://127.0.0.1:11434/v1/" } };
  await emit("before_agent_start", {}, c);
  await emit("agent_start", {}, c);
  await emit("message_start", { message: { role: "assistant" } }, c);
  await emit("message_update", { assistantMessageEvent: { type: "thinking_delta", delta: "a".repeat(40001) } }, c);
  await emit("agent_settled", { aborted: Boolean(c.aborted) }, c);
  assert.equal(asked.url, "http://127.0.0.1:11434/v1/chat/completions");
  assert.equal(asked.body.model, "inkling-2-mini:26b-a5b-nvfp4");
  assert.match(asked.body.messages[0].content, /<reasoning>\na{40001}\n<\/reasoning>/);
  assert.match(sent[0], /<plan-so-far>\n1\. use a dict\n2\. next: write parse\(\)\n<\/plan-so-far>/);
  assert.ok(entries.some(e => e.data.event === "summarized"));
  // a failed call falls back to the tail
  const f = fakePi();
  installLocalModelGuard(f.pi, { ...opts, loopWatch: false, summarizeThought: true, carryThought: 5 }, { fetchImpl: async () => { throw new Error("down"); } });
  const c2 = { ...c, aborted: undefined };
  await f.emit("before_agent_start", {}, c2);
  await f.emit("message_start", { message: { role: "assistant" } }, c2);
  await f.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", delta: "b".repeat(40001) } }, c2);
  await f.emit("agent_settled", { aborted: Boolean(c2.aborted) }, c2);
  assert.match(f.sent[0], /<thinking-so-far>\nbbbbb\n<\/thinking-so-far>/);
  assert.equal(options({ PI_GUARD_SUMMARIZE_THOUGHT: "on" }).summarizeThought, true);
});

test("deadline: the first tool result gives the time budget, then notes at 75% and 90% (AGENTBOX_DEADLINE)", async () => {
  const realNow = Date.now;
  let now = 1_000_000_000_000;   // ms
  Date.now = () => now;
  try {
    const { pi, emit } = fakePi();
    installLocalModelGuard(pi, { ...opts, deadline: now / 1000 + 3600 });
    const ev = { toolName: "bash", isError: false, content: [{ type: "text", text: "ok" }] };
    const text = out => (out?.content || []).map(c => c.text).join("");
    assert.match(text(await emit("tool_result", ev, ctx)), /about 60 minutes in all/);
    now += 10 * 60_000;
    assert.equal(await emit("tool_result", ev, ctx), undefined, "nothing at 17%");
    now += 36 * 60_000;   // 46 min used: 77%
    assert.match(text(await emit("tool_result", ev, ctx)), /About 14 minutes left\. Stop adding new things/);
    assert.equal(await emit("tool_result", ev, ctx), undefined, "said once");
    now += 9 * 60_000;    // 55 min used: 92%
    assert.match(text(await emit("tool_result", ev, ctx)), /About 5 minutes left\. Do not start any big change/);
    assert.equal(await emit("tool_result", ev, ctx), undefined);
    const { pi: pi2, emit: emit2 } = fakePi();
    installLocalModelGuard(pi2, opts);   // no deadline set: silent
    assert.equal(await emit2("tool_result", ev, ctx), undefined);
  } finally {
    Date.now = realNow;
  }
});
