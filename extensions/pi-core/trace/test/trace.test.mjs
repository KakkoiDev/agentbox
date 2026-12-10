import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, rmSync, symlinkSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTrace, sanitize, TRACE_KEY } from "../../../../lib/trace.mjs";
import { installTrace } from "../trace.mjs";
import { summarizeRun, compareModels } from "../../../../lib/trace-cli.mjs";
// temp folders removed when the tests exit (they piled up in /tmp: agentbox test/temp-dir.mjs)
const tmpMade = [];
process.on("exit", () => { for (const d of tmpMade) try { rmSync(d, { recursive: true, force: true }); } catch {} });
const tempDir = (prefix) => { const d = mkdtempSync(join(tmpdir(), prefix)); tmpMade.push(d); return d; };

function temp(t) {
  const root = tempDir("agentbox-trace-");
  t.after(() => { delete globalThis[TRACE_KEY]; rmSync(root, { recursive: true, force: true }); });
  return root;
}
const rows = trace => readFileSync(trace.path, "utf8").trim().split("\n").map(JSON.parse);
test("private append-only trace with monotonic ordering and redaction", t => {
  const root = temp(t); let clock = 0;
  const trace = createTrace({ root, clock: () => clock });
  trace.record("start", {}, { authorization: "Bearer secret", text: "API_KEY=secret123" }, true);
  clock = 5;
  trace.record("end", {}, "hello", true);
  trace.close();
  const data = rows(trace);
  assert.deepEqual(data.map(e => e.seq), [1, 2]);
  assert.equal(data[1].elapsed_ms, 5);
  assert.equal(data[0].content.authorization, "[REDACTED]");
  assert.ok(!JSON.stringify(data).includes("secret123"));
  assert.equal(statSync(trace.dir).mode & 0o777, 0o700);
  assert.equal(statSync(trace.path).mode & 0o777, 0o600);
});
test("metadata and off never write content to new trace files", t => {
  const root = temp(t);
  assert.equal(createTrace({ root, mode: "off" }), null);
  const trace = createTrace({ root, mode: "metadata" });
  trace.record("tool_result", { tool: "read" }, "private-content", true); trace.close();
  assert.ok(!readFileSync(trace.path, "utf8").includes("private-content"));
});
test("reject symlinked trace directory", t => {
  const root = temp(t), outside = join(root,"outside"), link = join(root,"link");
  mkdirSync(outside); symlinkSync(outside, link);
  assert.throws(() => createTrace({ root: link }), /unsafe trace directory/);
});
test("sanitizer preserves usage and hashes binary data", () => {
  const got = sanitize({ output_tokens: 10, image: { type: "image", data: "abc" }, cookie: "private" });
  assert.equal(got.output_tokens, 10);
  assert.equal(got.image.data.omitted_binary, true);
  assert.equal(got.cookie, "[REDACTED]");
});
test("Pi event chronology, thoughts, tools, usage, and summary", async t => {
  const root = temp(t), handlers = {};
  let clock = 0;
  const ctx = { model: { provider: "ollama", id: "test" }, sessionManager: { getSessionId: () => "session1" } };
  const trace = installTrace({ on(name, fn) { handlers[name] = fn; } }, { env: { AGENTBOX_TRACE_ROOT: root, AGENTBOX_TRACE: "full" }, now: () => clock });
  const emit = (name, event = {}) => handlers[name](event, ctx);
  emit("session_start");
  emit("before_agent_start", { prompt: "hello" });
  emit("provider_request".replace("provider_request","before_provider_request"), { payload: { messages: [{ role: "user", content: "hello" }] } });
  clock = 12;
  emit("message_update", { assistantMessageEvent: { type: "thinking_delta", delta: "think" } });
  clock = 22;
  emit("message_update", { assistantMessageEvent: { type: "text_delta", delta: "answer" } });
  emit("message_end", { message: { role: "assistant", content: [{ type: "text", text: "answer" }], usage: { input: 10, output: 5, reasoningTokens: 2 } } });
  emit("tool_call", { toolName: "read", toolCallId: "t1", input: { path: "a" } });
  emit("tool_execution_start", { toolName: "read", toolCallId: "t1", args: { path: "a" } });
  clock = 32;
  emit("tool_execution_end", { toolName: "read", toolCallId: "t1", result: { content: [{ text: "file" }] } });
  emit("session_shutdown");
  const events = rows(trace);
  assert.ok(events.some(e => e.content?.delta === "think"));
  assert.ok(events.some(e => e.event === "tool_execution_end" && e.metadata.duration_ms === 10));
  const summary = await summarizeRun(trace.dir);
  assert.equal(summary.model, "ollama/test");
  assert.equal(summary.first_text_ms, 22);
  assert.equal(summary.first_reasoning_ms, 12);
  assert.equal(summary.reasoning_tokens, 2);
  assert.equal(summary.tool_calls, 1);
  assert.equal(summary.complete, true);
});

test("model comparisons do not treat missing usage as zero or claim quality", async t => {
  const root = temp(t);
  const trace = createTrace({ root, mode: "metadata" });
  trace.record("message_end", { model: "test", role: "assistant", reasoning_chars_complete: 30 }, undefined, true);
  trace.close();
  const summary = await summarizeRun(trace.dir);
  assert.equal(summary.output_tokens, null);
  assert.equal(summary.reasoning_chars, 30);
  assert.equal(summary.complete, false);
  const [group] = compareModels([summary]);
  assert.equal(group.metrics.output_tokens.n, 0);
  assert.equal(group.metrics.output_tokens.p50, null);
  assert.equal(group.runs, 1);
});
