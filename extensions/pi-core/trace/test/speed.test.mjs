// 2026-12-11 (owner: "improve observability in agentbox to capture insight on tok/sec"): each model request records how
// long the model took to start (prompt reading) and how fast it wrote; summaries and `agentbox trace speed` read them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TRACE_KEY } from "../../../../lib/trace.mjs";
import { installTrace } from "../trace.mjs";
import { summarizeRun, compareModels, speedRows } from "../../../../lib/trace-cli.mjs";
const made = [];
process.on("exit", () => { for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch {} });

function run(t, requests) {
  const root = mkdtempSync(join(tmpdir(), "agentbox-speed-")); made.push(root);
  t.after(() => { delete globalThis[TRACE_KEY]; });
  const handlers = {}; let clock = 0;
  const ctx = { model: { provider: "ollama", id: "lfm" }, sessionManager: { getSessionId: () => "s" } };
  const trace = installTrace({ on(n, fn) { handlers[n] = fn; } }, { env: { AGENTBOX_TRACE_ROOT: root, AGENTBOX_TRACE: "metadata" }, now: () => clock });
  const emit = (n, e = {}) => handlers[n](e, ctx);
  emit("session_start");
  for (const r of requests) {
    emit("before_provider_request", { payload: { messages: [] } });
    clock += r.first;
    emit("message_update", { assistantMessageEvent: { type: "thinking_delta", delta: "x".repeat(r.chars) } });
    clock += r.write;
    emit("message_end", { message: { role: "assistant", content: [], usage: r.usage } });
    clock += r.tool ?? 0;
  }
  emit("session_shutdown");
  return trace;
}

test("each request records time to first token, prompt reading and writing speed", async t => {
  // 2,000 new prompt tokens read in 1 s, 500 more from the cache, then 100 tokens written in 2 s. pi's usage.input
  // already leaves out the cached tokens (a real LFM run: input 126, cacheRead 1823 on the second request)
  const trace = run(t, [{ first: 1000, write: 2000, chars: 400, usage: { input: 2000, cacheRead: 500, output: 100 } }]);
  const [r] = await speedRows(trace.dir);
  assert.equal(r.first_token_ms, 1000);
  assert.equal(r.write_ms, 2000);
  assert.equal(r.prefill_tok_s, 2000);
  assert.equal(r.output_tok_s, 50);
  assert.equal(r.chars_per_s, 200);
  assert.equal(r.input_tokens, 2000);
  assert.equal(r.cached_tokens, 500);
});

test("without reported tokens: no made-up tokens/s, characters per second still recorded", async t => {
  const trace = run(t, [{ first: 500, write: 1000, chars: 300, usage: {} }]);
  const [r] = await speedRows(trace.dir);
  assert.equal(r.output_tok_s, null);
  assert.equal(r.prefill_tok_s, null);
  assert.equal(r.chars_per_s, 300);
});

test("summary and compare carry medians, model time and tool time", async t => {
  const trace = run(t, [
    { first: 1000, write: 1000, chars: 100, usage: { input: 1000, output: 40 }, tool: 3000 },
    { first: 2000, write: 1000, chars: 100, usage: { input: 4000, output: 60 } },
    { first: 3000, write: 2000, chars: 100, usage: { input: 9000, output: 50 } },
  ]);
  const s = await summarizeRun(trace.dir);
  assert.equal(s.generations_timed, 3);
  assert.equal(s.output_tok_s_p50, 40);        // 40, 60, 25 tok/s
  assert.equal(s.prefill_tok_s_p50, 2000);     // 1000, 2000, 3000
  assert.equal(s.first_token_ms_p50, 2000);
  assert.equal(s.model_ms, 10000);
  const [g] = compareModels([s]);
  assert.equal(g.metrics.output_tok_s_p50.p50, 40);
  assert.equal(g.metrics.model_ms.p50, 10000);
});

test("prompt reading speed only when enough new tokens were read to measure it", async t => {
  // a real LFM run: 4 new tokens (the rest cached) in 102 ms gave "39 tok/s", which is overhead, not reading speed
  const trace = run(t, [{ first: 100, write: 1000, chars: 100, usage: { input: 4, cacheRead: 1823, output: 90 } }]);
  const [r] = await speedRows(trace.dir);
  assert.equal(r.prefill_tok_s, null);
  assert.equal(r.output_tok_s, 90);
  assert.equal(r.first_token_ms, 100);
});
