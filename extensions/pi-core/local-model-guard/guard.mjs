import { traceDecision } from "../../../lib/trace.mjs";
// local-model-guard: keeps local models on track in pi, using AI Core's turn policies.
//
// 1. Request fixes  (before_provider_request): e.g. Gemma 4 on Ollama ignores "thinking off"
//    unless the request carries reasoning_effort "none".
// 2. Tool-call repair (message_end): a tool call written as text becomes a real tool call that
//    pi runs through its normal tool path.
// 3. Nudges (agent_before_settle): a turn that ends with thinking only, nothing, a stated intent
//    without a call, or a cut-off answer gets one short follow-up, a bounded number of times per
//    request.
// 4. Stall watch (message_start/update/end): a request with no stream activity at all for too
//    long is aborted and asked to continue, instead of hanging until an outer timeout.
// 5. Reasoning-loop watch (message_update): the same three thinking lines seen twice stops the
//    turn and asks the model to act instead of re-deriving (pi-local-harness, lesson L-007).
// 6. Template tokens (message_end): chat-template tokens leaked into the answer (`<|...|>`,
//    `<channel|>`) are removed, so later turns do not imitate them (pi-local-harness).
// 7. Broken tool JSON (agent_before_settle): when the server could not parse the model's tool
//    call, the model is asked once for a short valid call, unless a tool already changed something
//    in this request, so no write is replayed (pi-local-harness task 370).
// 8. Early compaction (agent_end): after a turn that passes a share of the context window, the
//    session is compacted once, keeping the open work (pi-local-harness task 116).
// 10. Deadline (tool_result, 2026-12-01): when the runner sets AGENTBOX_DEADLINE (Unix seconds), the first tool result
//    says how long the task has, and at 75% and 90% of it a note says how much is left: stop adding, make the
//    deliverable complete and correct now. Inkling 2 polished a passing design until the cap twice (penpot-v2) and was cut
//    mid-change with texts overlapping.
// 9. Model profiles, switched on by model id (see PROFILES). gpt-oss: an opt-in reasoning effort when pi's
//    thinking is off (PI_GUARD_GPT_OSS_EFFORT; pi sends none, so Ollama uses medium), the working folder's files in the system
//    prompt (it opened every agentic-v1 task by reading "" as a file), and a hint when read is given
//    a folder.
import { budgetStopped } from "../execution-budget/budget.mjs";
import { appendFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { classifyTurn, turnRecovery, parseTextToolCalls, createStallWatch, createReasoningWatch, requestAdjustments } from "@kakkoidev/ai-core";

const STALL_NUDGE = "Your last response stopped producing output and was cancelled. Continue the task: call a tool to make progress, or reply with your final answer.";
const LOOP_NUDGE = "Your reasoning repeated the same lines and was stopped. Do not work it out again: take the next concrete step now with a tool call, another way if the last one failed, or reply with your final answer.";
const THINK_NUDGE = "You have been thinking for a long time without acting, so that turn was stopped. Stop planning: write your current draft to the file now, run the tests, and fix from their output.";
const TOOL_JSON_NUDGE = "The server returned incomplete tool JSON or another JSON syntax error; that call did not run. Submit a short valid tool call. Read files for facts you need; keep large content out of a single call.";
const COMPACT_NOTE = "Keep the open work: what the person asked for, decisions made, files touched, and what is left to do. Drop finished detail.";
const TEMPLATE_TOKENS = /<channel\|>|<\|[^<>\n]*\|>/g;
const BROKEN_TOOL_JSON = /error parsing tool call:[\s\S]*(?:unexpected end of JSON input|invalid character\b|invalid escape\b|invalid unicode\b)/i;
const READS = new Set(["read", "grep", "find", "ls"]);
const ENTRY = "local-model-guard";

/** Settings switched on by model id. `effort`: reasoning_effort sent when pi's thinking is off and the request has none. */
export const PROFILES = [
  {
    id: "gpt-oss",
    match: model => /^gpt-oss(?::|-|$)/i.test(model ?? ""),
    why: "gpt-oss on Ollama (agentic-v1, 2026-11-14): thinks at Ollama's default medium effort when pi's thinking is off; first call of every task was read on a folder; about twice qwen's tool calls.",
    // No effort by default: "low" made agentic-v1 2.4x faster with the same solved count, but lost on the held-out
    // agentic-v2 (9/10 -> 5/10 solved) and coding-v2 (12/12 at medium -> 8/12). Set PI_GUARD_GPT_OSS_EFFORT to opt in.
    effort: null,
    listFiles: true,
    folderHint: true,
  },
  {
    id: "inkling",
    match: model => /^inkling(?::|-|$)/i.test(model ?? ""),
    why: "Inkling 2 Mini on agentic-v4 (2026-11-26): single thinking turns of 62k-103k characters (10-15 min) that wrote and rewrote whole programs before acting; ics-recurrence timed out mid-thought. Qwen 3.8 and DeepSeek peaked at 15-20k.",
    thinkBudget: 40000,
  },
];
export const profileFor = (model, opts = {}) => opts.profiles === false ? null : PROFILES.find(p => p.match(model)) || null;

const SKIP = new Set([".git", "node_modules", "__pycache__", ".venv", "venv", ".mypy_cache", ".pytest_cache", ".idea", ".vscode", "dist", "build"]);
/** The folder's files as an indented list (hidden and build folders skipped), at most `max` lines. */
export function listFolder(dir, { max = 60, depth = 3 } = {}) {
  const lines = [];
  let more = 0;
  const walk = (path, level) => {
    let entries;
    try { entries = readdirSync(path, { withFileTypes: true }); } catch { return; }
    entries = entries.filter(e => !e.name.startsWith(".") && !SKIP.has(e.name)).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (lines.length >= max) { more++; continue; }
      lines.push("  ".repeat(level) + e.name + (e.isDirectory() ? "/" : ""));
      if (e.isDirectory() && level + 1 < depth) walk(join(path, e.name), level + 1);
    }
  };
  walk(dir, 0);
  return lines.length ? lines.join("\n") + (more ? `\n… and ${more} more` : "") : "";
}
export const folderSection = listing => `## Working folder\n\nFiles at the start of this request:\n${listing}\n\nread takes a file path, not a folder; use bash (ls, find, grep) to look further.`;

export function options(env = process.env) {
  const num = (name, fallback) => {
    const value = Number(env[name]);
    return Number.isFinite(value) && value >= 0 ? value : fallback;
  };
  return {
    enabled: env.PI_GUARD !== "off",
    maxNudges: num("PI_GUARD_MAX_NUDGES", 2),
    idleMs: num("PI_GUARD_IDLE_SECONDS", 120) * 1000,
    totalMs: num("PI_GUARD_TOTAL_SECONDS", 1200) * 1000,
    log: env.PI_GUARD_LOG || "",
    loopWatch: env.PI_GUARD_LOOP_WATCH !== "off",
    stripTokens: env.PI_GUARD_STRIP_TOKENS !== "off",
    toolJsonRetry: env.PI_GUARD_TOOL_JSON_RETRY !== "off",
    compactAt: Math.min(num("PI_GUARD_COMPACT_AT", 0.6), 1),
    profiles: env.PI_GUARD_PROFILE !== "off",
    deadline: Number(env.AGENTBOX_DEADLINE) > 0 ? Number(env.AGENTBOX_DEADLINE) : 0,
    // reasoning_effort for gpt-oss when pi's thinking is off: low, medium, high, or "default" to send none
    gptOssEffort: env.PI_GUARD_GPT_OSS_EFFORT || "",
    // the working folder's files in the system prompt: "auto" (the model's profile decides), "on" or "off"
    listFiles: ["on", "off"].includes(env.PI_GUARD_LIST_FILES) ? env.PI_GUARD_LIST_FILES : "auto",
    // thinking characters per turn before the turn is stopped and the model told to act: a number, 0 = off, unset = profile
    thinkBudget: env.PI_GUARD_THINK_BUDGET !== undefined && env.PI_GUARD_THINK_BUDGET !== "" ? num("PI_GUARD_THINK_BUDGET", 0) : null,
    maxBudgetStops: num("PI_GUARD_MAX_BUDGET_STOPS", 4),
    // after a thinking-budget stop: the thinking level for the rest of that request ("" = keep), and how many characters
    // of the stopped turn's thinking go back to the model with the nudge (an aborted turn's thinking is otherwise lost,
    // so the model starts its reasoning over; 0 = none)
    afterStopThinking: env.PI_GUARD_AFTER_STOP_THINKING || "",
    carryThought: num("PI_GUARD_CARRY_THOUGHT", 0),
    thinkNudge: env.PI_GUARD_THINK_NUDGE || "",
    // after a thinking-budget stop, ask the same model (low effort) to sum the stopped thinking up as a short plan and
    // send that back with the nudge (falls back to carryThought's tail when the call fails)
    summarizeThought: env.PI_GUARD_SUMMARIZE_THOUGHT === "on",
  };
}

const textOf = message => (message.content || []).filter(c => c?.type === "text").map(c => c.text).join("\n");
const thinkingOf = message => (message.content || []).filter(c => c?.type === "thinking").map(c => c.thinking || "").join("\n");
const callsOf = message => (message.content || []).filter(c => c?.type === "toolCall");

const SUMMARY_ASK = "Below is your own unfinished reasoning about the task, cut off because it ran too long. Sum it up as a short working plan, at most 12 lines: the decisions already made (a few words of why each), what is still open, and the next concrete step. No code.";

/** The model's own summary of its stopped thinking, through the provider's OpenAI-style endpoint; "" when that fails. */
export async function summarizeThinking(model, text, fetchImpl = globalThis.fetch) {
  const base = model?.baseUrl || "";
  if (!base || !fetchImpl || !text) return "";
  try {
    const res = await fetchImpl(`${base.replace(/\/$/, "")}/chat/completions`, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer local" },
      body: JSON.stringify({ model: model.id, stream: false, max_tokens: 3000, reasoning_effort: "low",
                             messages: [{ role: "user", content: `${SUMMARY_ASK}\n\n<reasoning>\n${text}\n</reasoning>` }] }),
      signal: AbortSignal.timeout?.(180000),
    });
    const j = await res.json();
    return String(j?.choices?.[0]?.message?.content || "").trim();
  } catch { return ""; }
}

export function installLocalModelGuard(pi, opts = options(), { now = () => Date.now(), timers = globalThis, fetchImpl = globalThis.fetch } = {}) {
  const stats = { adjusted: 0, repaired: 0, nudged: 0, stalls: 0, loops: 0, stripped: 0, compacted: 0, stopped: 0, listed: 0, hinted: 0 };
  let nudges = 0, lastKind = null, resending = false, stalled = null, watch = null, timer = null, seq = 0;
  let thoughts = createReasoningWatch(), brokenJson = false, mutated = false, compacted = false, thought = 0, budgetStops = 0;
  let tail = "", carried = "", savedLevel = null, full = "", stoppedThought = "";
  const budgetFor = model => opts.thinkBudget ?? profileFor(model, opts)?.thinkBudget ?? 0;

  const record = (event, ctx, data = {}) => {
    const entry = { event, at: new Date(now()).toISOString(), model: ctx?.model?.id, ...data };
    try { pi.appendEntry?.(ENTRY, entry); } catch {}
    traceDecision("local-model-guard", event, data);
    if (opts.log) try { appendFileSync(opts.log, JSON.stringify(entry) + "\n"); } catch {}
    if (ctx?.hasUI && event !== "adjusted") ctx.ui?.notify?.(`Local model guard: ${data.reason || event}`, "info");
  };
  const clearTimer = () => { if (timer) timers.clearTimeout(timer); timer = null; };

  if (!opts.enabled) return { stats };

  // A new request from the person resets the nudge budget; the guard's own follow-ups do not.
  pi.on("before_agent_start", () => {
    if (resending) resending = false;
    else {
      nudges = 0; mutated = false; budgetStops = 0;
      if (savedLevel) { try { pi.setThinkingLevel?.(savedLevel); } catch {} savedLevel = null; }   // a new request: the person's level again
    }
    lastKind = null;
  });
  pi.on("agent_start", () => { thoughts = createReasoningWatch(); brokenJson = false; compacted = false; });
  pi.on("tool_execution_start", event => { if (!READS.has(event?.toolName)) mutated = true; });

  pi.on("before_provider_request", (event, ctx) => {
    if (!event?.payload || typeof event.payload !== "object" || Array.isArray(event.payload)) return undefined;
    const thinking = ctx?.thinkingLevel ?? pi.getThinkingLevel?.();
    const fix = requestAdjustments({ provider: ctx?.model?.provider, model: ctx?.model?.id, thinking }) || { patch: {}, rules: [] };
    const profile = profileFor(ctx?.model?.id, opts);
    const effort = profile && (opts.gptOssEffort || profile.effort);
    if (effort && effort !== "default" && (thinking === "off" || thinking === false) && event.payload.reasoning_effort === undefined
        && fix.patch.reasoning_effort === undefined) {
      fix.patch = { ...fix.patch, reasoning_effort: effort };
      fix.rules = [...fix.rules, `${profile.id}-effort-${effort}`];
    }
    if (!fix.rules.length) return undefined;
    stats.adjusted++;
    record("adjusted", ctx, { rules: fix.rules });
    return { ...event.payload, ...fix.patch };
  });

  pi.on("before_agent_start", (event, ctx) => {
    const profile = profileFor(ctx?.model?.id, opts);
    if (opts.listFiles === "off" || (opts.listFiles === "auto" && !profile?.listFiles) || typeof event?.systemPrompt !== "string") return undefined;
    const listing = listFolder(ctx?.cwd || process.cwd());
    if (!listing) return undefined;
    stats.listed++;
    record("listed", ctx, { lines: listing.split("\n").length });
    return { systemPrompt: `${event.systemPrompt}\n\n${folderSection(listing)}` };
  });

  // 10. Deadline notes, added to a tool result (no extra turn).
  let deadlineStart = 0, deadlineSaid = 0;
  const deadlineNote = () => {
    if (!opts.deadline) return "";
    const now = Date.now() / 1000;
    if (!deadlineStart) deadlineStart = now;
    const total = Math.max(60, opts.deadline - deadlineStart), left = Math.max(0, opts.deadline - now), used = 1 - left / total;
    const mins = Math.max(1, Math.round(left / 60));
    if (deadlineSaid === 0) {
      deadlineSaid = 1;
      return `\n[time] This task has about ${Math.round(total / 60)} minutes in all. Get a complete, correct result early, then improve it.`;
    }
    if (deadlineSaid === 1 && used >= 0.75) {
      deadlineSaid = 2;
      return `\n[time] About ${mins} minutes left. Stop adding new things. Make sure what you deliver fully meets the brief now: check it, fix what is broken, and leave it in a complete state.`;
    }
    if (deadlineSaid === 2 && used >= 0.9) {
      deadlineSaid = 3;
      return `\n[time] About ${mins} minutes left. Do not start any big change you cannot finish: make sure the result is complete and correct, then give your final answer.`;
    }
    return "";
  };

  pi.on("tool_result", (event, ctx) => {
    const note = deadlineNote();
    if (note) {
      stats.hinted++;
      record("deadline", ctx, { note: note.trim().slice(0, 60) });
      return { content: [...(event.content || []), { type: "text", text: note }] };
    }
    if (!profileFor(ctx?.model?.id, opts)?.folderHint || event?.toolName !== "read" || !event.isError) return undefined;
    const text = (event.content || []).filter(c => c?.type === "text").map(c => c.text || "").join("\n");
    if (!/EISDIR|is a directory/i.test(text)) return undefined;
    const path = String(event.input?.path ?? "") || ".";
    stats.hinted++;
    record("hinted", ctx, { reason: "read on a folder", path });
    return { content: [...(event.content || []), { type: "text", text: `\n[local-model-guard] ${path} is a folder. List it with bash (ls ${path === "." ? "" : path}), then read a file in it.`.replace("(ls )", "(ls)") }] };
  });

  pi.on("message_start", (event, ctx) => {
    if (event?.message?.role === "assistant") { thought = 0; tail = ""; full = ""; }
    if (event?.message?.role !== "assistant" || !opts.idleMs) return;
    clearTimer();
    stalled = null;
    watch = createStallWatch({ now, idleMs: opts.idleMs, totalMs: opts.totalMs || 1e15 });
    const check = () => {
      const reason = watch?.reason();
      if (!reason) { timer = timers.setTimeout(check, Math.max(1000, watch.remainingMs())); return; }
      timer = null; stalled = "stalled"; stats.stalls++;
      record("stall", ctx, { reason });
      try { ctx?.abort?.(); } catch {}
    };
    timer = timers.setTimeout(check, Math.max(1000, watch.remainingMs()));
  });
  pi.on("message_update", (event, ctx) => {
    watch?.observe();
    const stream = event?.assistantMessageEvent;
    if (stalled || stream?.type !== "thinking_delta" || typeof stream.delta !== "string") return;
    thought += stream.delta.length;
    if (opts.carryThought) tail = (tail + stream.delta).slice(-opts.carryThought);
    if (opts.summarizeThought) full += stream.delta;
    const budget = budgetFor(ctx?.model?.id);
    if (budget && thought > budget && budgetStops < opts.maxBudgetStops) {
      clearTimer(); watch = null;
      stalled = "thinking-budget"; budgetStops++; stats.budgetStops = (stats.budgetStops || 0) + 1;
      record("thinking-budget", ctx, { reason: "thinking-budget", chars: thought });
      carried = tail; stoppedThought = full;
      try { ctx?.abort?.(); } catch {}
      return;
    }
    if (!opts.loopWatch || !thoughts(stream.delta)) return;
    clearTimer(); watch = null;
    stalled = "reasoning-loop"; stats.loops++;
    record("reasoning-loop", ctx, { reason: "reasoning-loop" });
    try { ctx?.abort?.(); } catch {}
  });
  pi.on("provider_stream_event", () => { watch?.observe(); });

  pi.on("message_end", (event, ctx) => {
    let message = event?.message, cleaned;
    if (message?.role !== "assistant") return undefined;
    clearTimer(); watch = null;
    brokenJson = message.stopReason === "error" && BROKEN_TOOL_JSON.test(String(message.errorMessage || ""));
    if (opts.stripTokens) {
      let count = 0;
      const content = (message.content || []).map(c => c?.type === "text" && typeof c.text === "string"
        ? { ...c, text: c.text.replace(TEMPLATE_TOKENS, () => { count++; return ""; }) } : c);
      if (count) { stats.stripped += count; record("stripped", ctx, { reason: "template tokens", count }); message = cleaned = { ...message, content }; }
    }
    const tools = pi.getActiveTools?.();
    const kind = classifyTurn({ text: textOf(message), thinking: thinkingOf(message), toolCalls: callsOf(message), stopReason: message.stopReason, tools });
    lastKind = kind;
    if (turnRecovery({ kind }).action !== "repair") return cleaned ? { message: cleaned } : undefined;
    const { calls, text } = parseTextToolCalls(textOf(message), { tools });
    const content = [
      ...(message.content || []).filter(c => c?.type === "thinking"),
      ...(text ? [{ type: "text", text }] : []),
      ...calls.map(call => ({ type: "toolCall", id: `guard_${now().toString(36)}_${seq++}`, name: call.name, arguments: call.arguments })),
    ];
    stats.repaired += calls.length;
    lastKind = "tool-call";
    record("repaired", ctx, { tools: calls.map(c => c.name) });
    return { message: { ...message, content, stopReason: "toolUse" } };
  });

  pi.on("agent_before_settle", (event, ctx) => {
    if (budgetStopped() || event?.continue) return undefined;
    if (event?.outcome === "error" && brokenJson && opts.toolJsonRetry) {
      brokenJson = false;
      if (mutated) { record("not-retried", ctx, { reason: "broken tool JSON after a change" }); return undefined; }
      if (nudges >= opts.maxNudges) { stats.stopped++; record("out-of-nudges", ctx, { reason: "broken tool JSON" }); return undefined; }
      nudges++; stats.nudged++;
      record("nudged", ctx, { reason: "broken tool JSON", nudge: nudges });
      return { entries: [...(event.entries || []), { type: "custom_message", customType: ENTRY, content: TOOL_JSON_NUDGE, display: true }], continue: true };
    }
    if (event?.outcome !== "completed") return undefined;
    const decision = turnRecovery({ kind: lastKind, nudges, maxNudges: opts.maxNudges, canRepair: false });
    if (decision.action === "stop") { stats.stopped++; record("out-of-nudges", ctx, { reason: decision.reason }); return undefined; }
    if (decision.action !== "nudge") return undefined;
    nudges++; stats.nudged++;
    record("nudged", ctx, { reason: decision.reason, nudge: nudges });
    lastKind = null;
    const entries = [...(event.entries || []), { type: "custom_message", customType: ENTRY, content: decision.message, display: true }];
    return { entries, continue: true };
  });

  pi.on("agent_end", (_event, ctx) => {
    if (budgetStopped() || !opts.compactAt || compacted || stalled) return;
    let usage;
    try { usage = ctx?.getContextUsage?.(); } catch {}
    if (!usage?.tokens || !usage.contextWindow || usage.tokens <= opts.compactAt * usage.contextWindow) return;
    compacted = true; stats.compacted++;
    record("compacted", ctx, { reason: "context " + Math.round(100 * usage.tokens / usage.contextWindow) + "% full" });
    timers.setTimeout(() => {
      try { ctx.compact?.({ customInstructions: COMPACT_NOTE, onError: error => record("compact-failed", ctx, { reason: error?.message }) }); } catch {}
    }, 0);
  });

  pi.on("agent_settled", (event, ctx) => {
    clearTimer();
    const reason = stalled;
    if (budgetStopped() || !reason || !event?.aborted) return;
    stalled = null;
    if (reason === "thinking-budget") {   // its own allowance (maxBudgetStops), counted where it stopped the turn
      stats.nudged++;
      record("nudged", ctx, { reason, budgetStop: budgetStops });
      if (opts.afterStopThinking) {
        try { savedLevel ??= pi.getThinkingLevel?.() ?? null; pi.setThinkingLevel?.(opts.afterStopThinking); } catch {}
      }
      const tailNote = carried ? `\n\nWhere your stopped thinking had got to (its last part):\n<thinking-so-far>\n${carried}\n</thinking-so-far>\nPick up from there and act.` : "";
      const text = stoppedThought, model = ctx?.model;
      carried = ""; stoppedThought = "";
      resending = true;
      if (!opts.summarizeThought) { pi.sendUserMessage((opts.thinkNudge || THINK_NUDGE) + tailNote); return; }
      return summarizeThinking(model, text, fetchImpl).then(summary => {
        record("summarized", ctx, { chars: text.length, summaryChars: summary.length });
        const note = summary ? `\n\nYour stopped thinking, summed up:\n<plan-so-far>\n${summary}\n</plan-so-far>\nThose decisions are made; do not reconsider them. Act on the next step.` : tailNote;
        pi.sendUserMessage((opts.thinkNudge || THINK_NUDGE) + note);
      });
    }
    if (nudges >= opts.maxNudges) { stats.stopped++; record("out-of-nudges", ctx, { reason }); return; }
    nudges++; stats.nudged++;
    record("nudged", ctx, { reason, nudge: nudges });
    resending = true;
    pi.sendUserMessage(reason === "reasoning-loop" ? LOOP_NUDGE : STALL_NUDGE);
  });

  pi.on("session_shutdown", () => clearTimer());

  pi.registerCommand?.("guard", {
    description: "Show what the local model guard did in this session",
    handler: async (_args, ctx) => ctx.ui.notify(`Local model guard: ${JSON.stringify(stats)}`, "info"),
  });
  return { stats };
}
