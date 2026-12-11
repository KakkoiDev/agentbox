// Local reader: summaries never print conversation or tool content.
import { existsSync, readdirSync, createReadStream, lstatSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

export async function summarizeRun(dir) {
  const result = { run_id: dir.split("/").pop(), model: null, thinking: null, events: 0, malformed: 0,
    tool_calls: 0, tool_errors: 0, retries: 0, blocked: 0, reasoning_chars: 0, input_tokens: 0, output_tokens: 0,
    reasoning_tokens: null, provider_requests: 0, first_reasoning_ms: null, first_text_ms: null,
    elapsed_ms: null, tool_ms: 0, model_ms: 0, generations_timed: 0, output_tok_s_p50: null, prefill_tok_s_p50: null,
    first_token_ms_p50: null, exit_code: null, signal: null, complete: false, mode: null,
    parent_run_id: null, build_phase: null, type: "agent", usage_messages: 0, assistant_messages: 0, models: [] };
  let started = Infinity, ended = -Infinity, reasoningSeen = false, exitSeen = false;
  const speeds = { output: [], prefill: [], first: [] };
  const files = readdirSync(dir).filter(f => f.endsWith(".jsonl") && lstatSync(join(dir, f)).isFile());
  for (const file of files) {
    const lines = createInterface({ input: createReadStream(join(dir, file)), crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line.trim()) continue;
      let e;
      try { e = JSON.parse(line); if (e.schema !== 1 || !e.event) throw Error("schema"); }
      catch { result.malformed++; continue; }
      result.events++;
      const m = e.metadata ?? {}, ts = Date.parse(e.timestamp);
      if (Number.isFinite(ts)) { started = Math.min(started, ts); ended = Math.max(ended, ts); }
      if (m.model) {
        const model = m.provider ? m.provider + "/" + m.model : m.model;
        result.model = model;
        if (!result.models.includes(model)) result.models.push(model);
      }
      if (m.parent_run_id) result.parent_run_id = m.parent_run_id;
      if (m.build_phase) result.build_phase = m.build_phase;
      if (e.event === "build_start") { result.type = "build"; result.mode = m.mode ?? result.mode; }
      if (e.event === "build_end") result.complete = m.phase === "done" && m.done === m.total;
      if (m.thinking) result.thinking = m.thinking;
      if (e.event === "trace_start" || e.event === "launcher_start") result.mode = m.mode ?? result.mode;
      if (e.event === "provider_request") result.provider_requests++;
      if (e.event === "tool_execution_start") result.tool_calls++;
      if (e.event === "tool_execution_end") {
        result.tool_errors += m.error ? 1 : 0;
        result.tool_ms += Number(m.duration_ms) || 0;
      }
      if (e.event === "auto_retry_start") result.retries++;
      if (e.event === "harness_decision" && m.decision === "blocked") result.blocked++;
      if (e.event === "message_delta") {
        if (m.delta_type === "thinking_delta") result.reasoning_chars += Number(m.chars) || 0;
        if (m.first === "reasoning" && result.first_reasoning_ms === null) result.first_reasoning_ms = m.since_request_ms ?? null;
        if (m.first === "text" && result.first_text_ms === null) result.first_text_ms = m.since_request_ms ?? null;
      }
      if (e.event === "message_end" && m.role === "assistant") {
        result.assistant_messages++;
        if (Number.isFinite(m.input_tokens) || Number.isFinite(m.output_tokens)) result.usage_messages++;
        result.reasoning_chars += Math.max(0, (Number(m.reasoning_chars_complete) || 0) - (Number(m.reasoning_chars_streamed) || 0));
        result.input_tokens += Number(m.input_tokens) || 0; result.output_tokens += Number(m.output_tokens) || 0;
        result.model_ms += Number(m.generation_ms) || 0;
        if (Number.isFinite(m.first_token_ms)) {
          result.generations_timed++;
          speeds.first.push(m.first_token_ms); speeds.output.push(m.output_tok_s); speeds.prefill.push(m.prefill_tok_s);
        }
        if (Number.isFinite(m.reasoning_tokens)) { reasoningSeen = true; result.reasoning_tokens = (result.reasoning_tokens ?? 0) + m.reasoning_tokens; }
      }
      if (e.event === "launcher_exit") { exitSeen = true; result.exit_code = m.code; result.signal = m.signal; }
      if (e.event === "session_shutdown") result.complete = true;
    }
  }
  if (exitSeen) result.complete = result.exit_code === 0 && !result.signal && result.complete;
  if (result.malformed) result.complete = false;
  if (Number.isFinite(started) && Number.isFinite(ended)) result.elapsed_ms = ended - started;
  if (!reasoningSeen) result.reasoning_tokens = null;
  result.output_tok_s_p50 = percentile(speeds.output, .5);
  result.prefill_tok_s_p50 = percentile(speeds.prefill, .5);
  result.first_token_ms_p50 = percentile(speeds.first, .5);
  if (!result.usage_messages) { result.input_tokens = null; result.output_tokens = null; }
  return result;
}
// one row per model request, in order: does writing slow down as the conversation grows? (trace metadata only)
export async function speedRows(dir) {
  const out = [];
  const files = readdirSync(dir).filter(f => f.endsWith(".jsonl") && lstatSync(join(dir, f)).isFile());
  for (const file of files) {
    for await (const line of createInterface({ input: createReadStream(join(dir, file)), crlfDelay: Infinity })) {
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      const m = e?.metadata ?? {};
      if (e?.event !== "message_end" || m.role !== "assistant" || !Number.isFinite(m.first_token_ms)) continue;
      const n = v => Number.isFinite(v) ? v : null;
      out.push({ request: m.request ?? out.length + 1, input_tokens: n(m.input_tokens), cached_tokens: n(m.cache_read_tokens),
        output_tokens: n(m.output_tokens), first_token_ms: m.first_token_ms, write_ms: n(m.write_ms),
        prefill_tok_s: n(m.prefill_tok_s), output_tok_s: n(m.output_tok_s), chars_per_s: n(m.chars_per_s) });
    }
  }
  return out;
}
const percentile = (values, fraction) => {
  const sorted = values.filter(Number.isFinite).sort((a,b) => a-b);
  return sorted.length ? sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)] : null;
};
export function compareModels(rows) {
  const groups = new Map();
  for (const r of rows) {
    if (r.type === "build") continue;
    const key = JSON.stringify([r.models?.length > 1 ? "mixed models" : r.model ?? "unknown", r.thinking ?? "unknown"]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return [...groups].map(([key, list]) => {
    const [model, thinking] = JSON.parse(key);
    const fields = ["elapsed_ms", "first_text_ms", "first_reasoning_ms", "tool_calls", "tool_ms", "reasoning_chars", "output_tokens", "reasoning_tokens",
      "model_ms", "output_tok_s_p50", "prefill_tok_s_p50", "first_token_ms_p50"];
    return { model, thinking, runs: list.length, cleanly_closed: list.filter(r => r.complete).length,
      usage_messages: list.reduce((n,r) => n + r.usage_messages, 0), assistant_messages: list.reduce((n,r) => n + r.assistant_messages, 0),
      tool_errors: list.reduce((n,r) => n + r.tool_errors, 0), retries: list.reduce((n,r) => n + r.retries, 0),
      metrics: Object.fromEntries(fields.map(f => [f, { n: list.filter(r => Number.isFinite(r[f])).length,
        p50: percentile(list.map(r => r[f]), .5), p95: percentile(list.map(r => r[f]), .95) }])) };
  });
}
export async function traceCmd(args, root) {
  const sub = args[0] ?? "list";
  if (!["list", "summary", "compare", "path", "speed"].includes(sub)) throw Error("usage: agentbox trace list | summary [RUN_ID] | compare | speed [RUN_ID] | path RUN_ID");
  const ids = existsSync(root) ? readdirSync(root).filter(id => /^[a-f0-9-]{36}$/i.test(id) && lstatSync(join(root,id)).isDirectory()) : [];
  if (args[1] && !ids.includes(args[1])) throw Error("unknown trace run");
  if (sub === "speed") {   // newest run when none is named
    const id = args[1] ?? ids.map(i => [i, lstatSync(join(root, i)).mtimeMs]).sort((a, b) => b[1] - a[1])[0]?.[0];
    if (!id) { console.log("No traces yet."); return; }
    const rows = await speedRows(join(root, id)), f = v => v == null ? "-" : String(v);
    console.log(`run ${id}: ${rows.length} timed requests`);
    console.log(["req", "input", "cached", "output", "first ms", "read tok/s", "write tok/s", "chars/s"].join("\t"));
    for (const r of rows) console.log([r.request, r.input_tokens, r.cached_tokens, r.output_tokens, r.first_token_ms, r.prefill_tok_s, r.output_tok_s, r.chars_per_s].map(f).join("\t"));
    return;
  }
  if (sub === "path") {
    if (!args[1]) throw Error("supply a run id");
    console.log(join(root, args[1])); return;
  }
  const rows = [];
  for (const id of args[1] ? [args[1]] : ids) rows.push(await summarizeRun(join(root,id)));
  if (sub === "summary") { console.log(JSON.stringify(rows, null, 2)); return; }
  if (sub === "compare") { console.log(JSON.stringify(compareModels(rows), null, 2)); return; }
  for (const r of rows) console.log([r.run_id, r.model ?? "unknown model", r.complete ? "complete" : "incomplete",
    r.elapsed_ms == null ? "?" : (r.elapsed_ms/1000).toFixed(1) + "s", r.tool_calls + " tools", (r.output_tokens ?? "?") + " reported output tokens",
    r.output_tok_s_p50 == null ? "? tok/s" : r.output_tok_s_p50 + " tok/s writing (median)"].join("\t"));
  if (!rows.length) console.log("No traces yet.");
}
