import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { createTrace, traceMode, TRACE_KEY, sanitize } from "../../../lib/trace.mjs";

const modelMeta = ctx => ({ provider: ctx?.model?.provider, model: ctx?.model?.id, api: ctx?.model?.api, thinking: ctx?.thinkingLevel });
const chars = value => typeof value === "string" ? value.length : 0;
const usage = msg => {
  const u = msg?.usage ?? {};
  return { input_tokens: u.input, output_tokens: u.output, cache_read_tokens: u.cacheRead, cache_write_tokens: u.cacheWrite,
    total_tokens: u.totalTokens, reasoning_tokens: u.reasoningTokens ?? u.outputTokenDetails?.reasoning, cost: u.cost?.total };
};
const hash = value => createHash("sha256").update(JSON.stringify(sanitize(value ?? {}))).digest("hex");

export function installTrace(pi, { env = process.env, now = () => performance.now(), warn = console.error } = {}) {
  if (globalThis[TRACE_KEY]) return globalThis[TRACE_KEY];
  let trace;
  try {
    const mode = traceMode(env.AGENTBOX_TRACE ?? "full");
    if (mode === "off") return null;
    trace = createTrace({ root: env.AGENTBOX_TRACE_ROOT ?? join(env.AGENTBOX_HOME ?? join(homedir(), ".local/share/agentbox"), "traces"),
      runId: env.AGENTBOX_TRACE_RUN_ID || randomUUID(), source: "pi", mode, warn });
  } catch (e) { warn("agentbox: unable to open local trace: " + e.message); return null; }
  globalThis[TRACE_KEY] = trace;
  const calls = new Map(), requests = new Map();
  let turn = 0, request = 0, message = 0, generation = 0, lastSession, agent = 0;
  let reasoningChars = 0, textChars = 0, firstReason = false, firstText = false, streamedChars = 0, firstAt;
  const session = ctx => {
    try { return ctx?.sessionManager?.getSessionId?.() ?? ctx?.sessionManager?.getSessionFile?.(); } catch { return undefined; }
  };
  function write(event, ctx, meta = {}, content, durable = false) {
    const sid = session(ctx);
    if (sid && sid !== lastSession) { lastSession = sid; trace.record("session_link", { session_id: sid }, undefined, true); }
    trace.record(event, { session_id: lastSession, agent, turn, request, generation, message, ...modelMeta(ctx), ...meta }, content, durable);
  }
  function on(event, fn) {
    // Recording must never change an agent's decisions or crash an otherwise healthy run.
    pi.on(event, (e, ctx) => { try { fn(e ?? {}, ctx); } catch { warn("agentbox: could not record " + event); } });
  }
  write("trace_start", null, { mode: trace.mode, parent_run_id: env.AGENTBOX_TRACE_PARENT, build_phase: env.AGENTBOX_TRACE_PHASE,
    build_todo: env.AGENTBOX_TRACE_TODO, assignment_id: env.AGENTBOX_TRACE_ASSIGNMENT }, undefined, true);
  on("session_start", (e, ctx) => write("session_start", ctx, { reason: e.reason }, undefined, true));
  on("session_switch", (e, ctx) => write("session_switch", ctx, { reason: e.reason }, e, true));
  on("session_fork", (e, ctx) => write("session_fork", ctx, {}, e, true));
  on("session_tree", (e, ctx) => write("session_tree", ctx, {}, e, true));
  on("session_compact", (e, ctx) => write("session_compact", ctx, {}, e, true));
  on("model_select", (e, ctx) => write("model_select", ctx, { source: e.source, previous: e.previousModel?.id }, undefined, true));
  on("input", (e, ctx) => write("input", ctx, { source: e.source, chars: chars(e.text) }, { text: e.text, images: e.images }, true));
  on("before_agent_start", (e, ctx) => {
    agent++;
    write("before_agent_start", ctx, { prompt_chars: chars(e.prompt), system_chars: chars(e.systemPrompt) },
      { prompt: e.prompt, systemPrompt: e.systemPrompt, images: e.images }, true);
  });
  on("agent_start", (e, ctx) => write("agent_start", ctx, {}, undefined, true));
  on("turn_start", (e, ctx) => { turn++; write("turn_start", ctx, { turn_index: e.turnIndex }); });
  on("turn_end", (e, ctx) => write("turn_end", ctx, { turn_index: e.turnIndex }, undefined, true));
  on("before_provider_request", (e, ctx) => {
    request++; generation++;
    reasoningChars = textChars = streamedChars = 0; firstReason = firstText = false; firstAt = undefined;
    requests.set(request, now());
    const payload = e.payload;
    write("provider_request", ctx, { max_tokens: payload?.max_tokens ?? payload?.max_completion_tokens ?? payload?.options?.num_predict,
      reasoning_effort: payload?.reasoning_effort, think: payload?.think, message_count: payload?.messages?.length }, payload, true);
  });
  on("provider_stream_event", (e, ctx) => write("provider_stream_event", ctx, { stream_type: e.type, chunk_type: e.event?.type ?? e.chunk?.type }));
  on("message_start", (e, ctx) => {
    message++;
    write("message_start", ctx, { role: e.message?.role }, e.message?.role === "user" ? e.message : undefined);
  });
  on("message_update", (e, ctx) => {
    const d = e.assistantMessageEvent ?? {};
    const delta = d.delta;
    const thinking = d.type === "thinking_delta", text = d.type === "text_delta";
    if (thinking) reasoningChars += chars(delta);
    if (text) textChars += chars(delta);
    if (chars(delta)) { streamedChars += chars(delta); if (firstAt === undefined) firstAt = now(); }
    let first;
    if (thinking && !firstReason) { firstReason = true; first = "reasoning"; }
    if (text && !firstText) { firstText = true; first = "text"; }
    write("message_delta", ctx, { delta_type: d.type, content_index: d.contentIndex, chars: chars(delta), first,
      since_request_ms: requests.has(request) ? Math.round(now() - requests.get(request)) : undefined },
      { delta, toolCall: d.toolCall, error: d.error?.message }, false);
  });
  // 2026-12-11 (owner: "capture insight on tok/sec"): per request, time to the first streamed token (prompt reading,
  // with queueing and network) and the writing time after it; speeds only from tokens the provider reported
  const speed = (m, end) => {
    if (m.role !== "assistant" || !requests.has(request) || firstAt === undefined) return {};
    const start = requests.get(request), first = firstAt - start, writeMs = end - firstAt, u = m.usage ?? {};
    // pi's input already leaves out cache reads: the tokens actually read this request. Under 128 the time to the first
    // token is overhead, not reading (4 tokens in 102 ms read as "39 tok/s"), so no reading speed is recorded
    const fresh = u.input >= 128 ? u.input : undefined;
    const rate = (n, ms) => Number.isFinite(n) && ms > 0 ? Math.round(n / (ms / 1000) * 10) / 10 : undefined;
    return { first_token_ms: Math.round(first), write_ms: Math.round(writeMs), prefill_tok_s: rate(fresh, first),
      output_tok_s: rate(u.output, writeMs), chars_per_s: rate(streamedChars, writeMs), streamed_chars: streamedChars };
  };
  on("message_end", (e, ctx) => {
    const m = e.message ?? {};
    write("message_end", ctx, { role: m.role, ...usage(m), ...speed(m, now()), stop_reason: m.stopReason,
      reasoning_chars_streamed: reasoningChars, text_chars_streamed: textChars,
      reasoning_chars_complete: m.role === "assistant" && Array.isArray(m.content)
        ? m.content.filter(p => p?.type === "thinking").reduce((n,p) => n + chars(p.thinking), 0) : undefined,
      generation_ms: m.role === "assistant" && requests.has(request) ? Math.round(now() - requests.get(request)) : undefined }, m, true);
    if (m.role === "assistant") requests.delete(request);
  });
  on("tool_call", (e, ctx) => write("tool_call", ctx, { tool: e.toolName, call_id: e.toolCallId,
    input_hash: hash(e.input) }, e.input, true));
  on("tool_execution_start", (e, ctx) => {
    calls.set(e.toolCallId, now());
    write("tool_execution_start", ctx, { tool: e.toolName, call_id: e.toolCallId, input_hash: hash(e.args ?? e.input) }, e.args ?? e.input, true);
  });
  on("tool_execution_update", (e, ctx) => write("tool_execution_update", ctx, { tool: e.toolName, call_id: e.toolCallId }, e.partialResult));
  on("tool_execution_end", (e, ctx) => {
    const start = calls.get(e.toolCallId); calls.delete(e.toolCallId);
    write("tool_execution_end", ctx, { tool: e.toolName, call_id: e.toolCallId, error: Boolean(e.isError),
      duration_ms: start === undefined ? undefined : Math.round(now() - start) }, e.result, true);
  });
  on("tool_result", (e, ctx) => write("tool_result", ctx, { tool: e.toolName, call_id: e.toolCallId,
    error: Boolean(e.isError) }, { content: e.content, details: e.details }, true));
  on("auto_retry_start", (e, ctx) => write("auto_retry_start", ctx, { attempt: e.attempt, max_attempts: e.maxAttempts, delay_ms: e.delayMs }, { error: e.errorMessage }, true));
  on("auto_retry_end", (e, ctx) => write("auto_retry_end", ctx, { success: e.success, attempt: e.attempt }, undefined, true));
  on("agent_before_settle", (e, ctx) => write("agent_before_settle", ctx, { outcome: e.outcome, continuing: e.continue }, undefined, true));
  on("agent_settled", (e, ctx) => write("agent_settled", ctx, { outcome: e.outcome, aborted: e.aborted }, undefined, true));
  on("agent_end", (e, ctx) => write("agent_end", ctx, { message_count: e.messages?.length }, undefined, true));
  on("session_shutdown", (e, ctx) => {
    write("session_shutdown", ctx, {}, undefined, true);
    trace.close();
    if (globalThis[TRACE_KEY] === trace) delete globalThis[TRACE_KEY];
  });
  process.once("exit", () => trace.close());
  return trace;
}
