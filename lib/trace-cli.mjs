// Local reader: summaries never print conversation or tool content.
import { existsSync, readdirSync, createReadStream, lstatSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

export async function summarizeRun(dir) {
  const result = { run_id: dir.split("/").pop(), model: null, thinking: null, events: 0, malformed: 0,
    tool_calls: 0, tool_errors: 0, retries: 0, blocked: 0, reasoning_chars: 0, input_tokens: 0, output_tokens: 0,
    reasoning_tokens: null, provider_requests: 0, first_reasoning_ms: null, first_text_ms: null,
    elapsed_ms: null, tool_ms: 0, exit_code: null, signal: null, complete: false, mode: null };
  let started = Infinity, ended = -Infinity, reasoningSeen = false, exitSeen = false;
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
      if (m.model) result.model = m.provider ? m.provider + "/" + m.model : m.model;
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
        result.input_tokens += Number(m.input_tokens) || 0; result.output_tokens += Number(m.output_tokens) || 0;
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
  return result;
}
export async function traceCmd(args, root) {
  const sub = args[0] ?? "list";
  if (!["list", "summary", "path"].includes(sub)) throw Error("usage: agentbox trace list | summary [RUN_ID] | path RUN_ID");
  const ids = existsSync(root) ? readdirSync(root).filter(id => /^[a-f0-9-]{36}$/i.test(id) && lstatSync(join(root,id)).isDirectory()) : [];
  if (args[1] && !ids.includes(args[1])) throw Error("unknown trace run");
  if (sub === "path") {
    if (!args[1]) throw Error("supply a run id");
    console.log(join(root, args[1])); return;
  }
  const rows = [];
  for (const id of args[1] ? [args[1]] : ids) rows.push(await summarizeRun(join(root,id)));
  if (sub === "summary") { console.log(JSON.stringify(rows, null, 2)); return; }
  for (const r of rows) console.log([r.run_id, r.model ?? "unknown model", r.complete ? "complete" : "incomplete",
    r.elapsed_ms == null ? "?" : (r.elapsed_ms/1000).toFixed(1) + "s", r.tool_calls + " tools", r.output_tokens + " reported output tokens"].join("\t"));
  if (!rows.length) console.log("No traces yet.");
}
