// Opt-in, per-process execution budget. A supervisor supplies the absolute deadline and
// remaining allowances. No model calls, external dependencies or tool-result content in telemetry.
import { createHash } from "node:crypto";
import { traceDecision } from "../../../lib/trace.mjs";

const KEY = Symbol.for("agentbox.execution-budget.v1");
const RULES = "Finish the requested work as soon as it is verified. Avoid repeated searches, planning and failed calls. Use exact computation for arithmetic. When the budget is low, verify the result and answer; report any incomplete work honestly.";

const integer = (v, fallback) => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isSafeInteger(n) && n >= 0 ? n : fallback;
};
export function options(env = process.env) {
  const deadline = integer(env.AGENTBOX_DEADLINE, 0) * 1000;
  const tools = integer(env.PI_EXEC_MAX_TOOLS, 0);
  return {
    enabled: env.PI_EXEC_BUDGET === "1" && deadline > 0,
    deadline, tools,
    chars: integer(env.PI_EXEC_MAX_REASONING_CHARS, 12000),
    maxTokens: integer(env.PI_EXEC_MAX_OUTPUT_TOKENS, 4096),
    totalTokens: integer(env.PI_EXEC_MAX_TOTAL_OUTPUT_TOKENS, 32768),
    telemetry: env.PI_EXEC_TELEMETRY === "1",
    finalizeMs: integer(env.PI_EXEC_FINALIZE_SECONDS, 15) * 1000,
  };
}

// Recovery extensions must not start new work after a terminal budget stop.
export function budgetStopped() {
  return Boolean(globalThis[KEY]?.terminal);
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])]));
  return value;
}
const digest = value => createHash("sha256").update(JSON.stringify(stable(value))).digest("hex");
const callKey = (name, input) => {
  const args = { ...(input ?? {}) };
  if (name === "bash") delete args.timeout; // the harness can shorten it
  return digest([name, args]);
};

export function readOnly(name, input = {}) {
  if (["read", "ls", "find", "grep"].includes(name)) return true;
  if (name !== "bash") return false;
  const cmd = String(input.command ?? "").trim();
  return /^(cat|ls|find|grep|rg|head|tail|wc)(\s|$)/.test(cmd)
    && !/[;&|<>$\x60\n\r()]|(?:^|\s)-(?:delete|exec\w*|ok\w*|fprint\w*|fls)(?:\s|$)/.test(cmd);
}

export function installExecutionBudget(pi, opts = options(), { now = Date.now } = {}) {
  const stats = { allowed: 0, blocked: 0, repeats: 0, failures: 0, reasoningChars: 0, providerRequests: 0, outputTokens: 0, reasoningTokens: 0 };
  if (!opts.enabled) return { stats };
  if (globalThis[KEY]?.installed) return globalThis[KEY].controller;
  const state = { installed: true, terminal: false, controller: null };
  globalThis[KEY] = state;
  const start = now(), duration = Math.max(1, opts.deadline - start);
  const reserve = Math.min(opts.finalizeMs, duration * .2);
  const reads = new Map(), failures = new Map(), active = new Map();
  let reasoningRun = 0, finishNotice = false, blockedInRow = 0;
  let streamThinking = false, terminalReason = "";
  const remaining = () => Math.max(0, opts.deadline - now());
  const finishing = () => remaining() <= reserve;
  const record = (event, data = {}) => {
    try { pi.appendEntry?.("execution-budget", { event, ...data }); } catch {}
    traceDecision("execution-budget", event, data);
    if (opts.telemetry && (event === "stop" || event === "summary"))
      console.error("MINI_EXECUTION_BUDGET " + JSON.stringify({ event, ...data }));
  };
  const stop = (ctx, reason) => {
    if (!state.terminal) {
      state.terminal = true; terminalReason = reason;
      record("stop", { reason, ...stats });
    }
    try { ctx?.abort?.(); } catch {}
  };
  const deny = (ctx, reason) => {
    stats.blocked++; blockedInRow++;
    record("blocked", { reason });
    if (blockedInRow >= 3 || remaining() === 0) stop(ctx, reason);
    return { block: true, reason: "[execution budget] " + reason + ". Finish from available evidence or report incomplete work; do not repeat this call." };
  };

  pi.on("before_agent_start", event => {
    if (typeof event?.systemPrompt !== "string") return undefined;
    return { systemPrompt: event.systemPrompt + "\n\n## Execution budget\n" + RULES };
  });

  // Pi's tool_call event can veto a call before it is executed, unlike stdout events.
  pi.on("tool_call", (event, ctx) => {
    if (state.terminal || finishing()) return deny(ctx, "tool time allowance exhausted");
    if (stats.allowed >= opts.tools) return deny(ctx, "tool count allowance exhausted");
    const name = event.toolName, input = event.input ?? {};
    const key = callKey(name, input);
    if ((failures.get(key) ?? 0) >= 2) return deny(ctx, "identical call already failed twice");
    if (readOnly(name, input) && (reads.get(key)?.count ?? 0) >= 2) {
      stats.repeats++;
      return deny(ctx, "identical read already returned unchanged results twice; use the previous result");
    }
    if (name === "bash") {
      const seconds = Math.max(1, Math.floor((remaining() - reserve) / 1000));
      const asked = Number(input.timeout);
      input.timeout = Math.min(Number.isFinite(asked) && asked > 0 ? asked : 120, seconds, 600);
    }
    active.set(event.toolCallId ?? key, { key, read: readOnly(name, input) });
    stats.allowed++; blockedInRow = 0;
    return undefined;
  });

  pi.on("tool_result", (event, ctx) => {
    const id = event.toolCallId ?? callKey(event.toolName, event.input);
    const call = active.get(id);
    if (call) {
      active.delete(id);
      reasoningRun = 0;
      if (event.isError) {
        stats.failures++;
        failures.set(call.key, (failures.get(call.key) ?? 0) + 1);
      } else {
        failures.delete(call.key);
        if (call.read) {
          // Hash the result; retain no tool output in the guard.
          const hash = digest(event.content ?? []);
          const previous = reads.get(call.key);
          reads.set(call.key, { hash, count: previous?.hash === hash ? previous.count + 1 : 1 });
        } else {
          reads.clear();
        }
      }
    }
    if (!finishNotice && (finishing() || stats.allowed >= opts.tools || remaining() <= duration * .25)) {
      finishNotice = true;
      return { content: [...(event.content ?? []), { type: "text", text: "\n[execution budget] Time or tools are running low. Verify only what is necessary and finish; do not expand the task." }] };
    }
    return undefined;
  });

  // Modify only a recognized local OpenAI-compatible request. Do not send unsupported
  // thinking fields to other providers; never increase an existing token limit.
  pi.on("before_provider_request", (event, ctx) => {
    if (state.terminal || remaining() === 0) {
      stop(ctx, terminalReason || "execution deadline exhausted");
      return undefined;
    }
    const left = opts.totalTokens > 0 ? opts.totalTokens - stats.outputTokens : Infinity;
    if (left <= 0) {
      stop(ctx, "reported output token allowance exhausted");
      return undefined;
    }
    stats.providerRequests++;
    const model = ctx?.model;
    if (model?.provider !== "ollama" || model?.api !== "openai-completions"
        || !event.payload || typeof event.payload !== "object" || Array.isArray(event.payload)) return undefined;
    const payload = { ...event.payload };
    const cap = Math.max(1, Math.min(left, opts.maxTokens || 4096, finishing() ? 768 : remaining() <= duration * .25 ? 2048 : 8192));
    const key = Object.hasOwn(payload, "max_completion_tokens") ? "max_completion_tokens" : "max_tokens";
    payload[key] = Math.min(Number(payload[key]) > 0 ? Number(payload[key]) : cap, cap);
    if (remaining() <= duration * .25 && ["medium", "high", "xhigh"].includes(payload.reasoning_effort))
      payload.reasoning_effort = "low";
    if ((finishing() || ctx?.thinkingLevel === "off") && /^(gemma4|gemma-4)(?:[:.-]|$)/i.test(model.id ?? ""))
      payload.reasoning_effort = "none";
    return payload;
  });

  const countThinking = (size, ctx) => {
    stats.reasoningChars += size; reasoningRun += size;
    if (opts.chars > 0 && reasoningRun > opts.chars) stop(ctx, "reasoning allowance exhausted without tool progress");
  };
  pi.on("message_start", event => {
    if (event?.message?.role === "assistant") streamThinking = false;
  });
  pi.on("message_update", (event, ctx) => {
    if (state.terminal) return;
    if (remaining() === 0) { stop(ctx, "execution deadline exhausted"); return; }
    const delta = event?.assistantMessageEvent;
    if (delta?.type === "thinking_delta" && typeof delta.delta === "string") {
      streamThinking = true;
      countThinking(delta.delta.length, ctx);
    }
  });
  pi.on("message_end", (event, ctx) => {
    const msg = event?.message;
    if (msg?.role !== "assistant") return;
    if (!streamThinking) countThinking((msg.content ?? []).filter(p => p?.type === "thinking").reduce((n,p) => n + String(p.thinking ?? "").length, 0), ctx);
    const usage = msg.usage;
    if (Number.isFinite(usage?.output)) stats.outputTokens += usage.output;
    const reasoning = usage?.reasoningTokens ?? usage?.outputTokenDetails?.reasoning;
    if (Number.isFinite(reasoning)) stats.reasoningTokens += reasoning;
  });
  pi.on("agent_end", () => record("summary", { ...stats, terminalReason }));
  state.controller = { stats, state };
  return state.controller;
}
