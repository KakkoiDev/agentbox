// keep-going: a turn that hits the output limit is not the end of the task, and the models that overthink get the
// rules that stopped it (agentbox 0.3.0, 2026-12-03).
//
// - Every model. pi ends a task when the model's turn stops without a tool call, including a turn cut by the output
//   limit (stopReason "length"): the model thought until the limit, never acted, and the task was graded on files it had
//   barely touched. Inkling 2 Mini 3-bit, agentic-v4 ics-recurrence and agentic-v6 regex-engine (2026-12-03): two tool
//   calls, then a third turn of ~28k output tokens that ended at the limit with no answer; 1/11 and 1/32 hidden tests.
//   Now such a turn is followed by a note to act on what it has (up to maxNudges times per task).
// - Models with a measured gain get two rules at the end of the system prompt (overthink bench, 2026-11-27..29, Inkling
//   2 Mini on 3 tasks that overthinking lost; base 2/3 and 24/34 hidden tests in two runs):
//     "Thinking budget": 3/3 and 34/34 in three runs; all 5 hard tasks 80% -> 98%; agentic-v1 same score with 0.49x the
//       tokens; home benches unchanged.
//     "Ship, then improve" (doubt is answered by running code): 3/3 and 34/34 in two runs.
//   Rules that did worse are not here: "trust your first approach" 2/3, tests-first 2/3, one point at a time 2/3.
// - 0.3.1 (2026-12-03): the note carries the end of the cut turn's thinking. Inkling 2 Mini 3-bit on agentic-v6 with
//   0.3.0: after each note it read the same files again and thought the same ~100k characters over (regex-engine three
//   times, cron-dst twice), because a turn cut at the limit leaves nothing behind. With its own notes it picks up from
//   there. Only the end (CARRY characters): the model's conclusions come last. (The guard's 40k-character thinking cap,
//   with or without carried thinking or a summary, did worse in the overthink bench: 0-1/3 solved against 3/3; not used.)

export const LENGTH_NUDGE = "Your last turn ran out of output space before you acted, so nothing from it reached the files. " +
  "Do not start planning again. Take the next concrete step now with a tool: write the code you have in mind into the file " +
  "(a rough draft is fine), run the tests, then fix what fails.";

export const CARRY = 4000;   // characters of the cut turn's thinking that go back with the note (0 = none)

export function lengthNote(thinking, carry = CARRY, lead = LENGTH_NUDGE) {
  const tail = carry > 0 ? String(thinking || "").trim().slice(-carry).trim() : "";
  return tail ? `${lead}\n\nWhere your thinking had got to when it was cut (its last part):\n<thinking-so-far>\n${tail}\n</thinking-so-far>\nPick up from there and act: do not read the files again unless you must.` : lead;
}

// 2026-12-04 (bench failure review): Inkling 3-bit on agentic-v6 regex-engine probed Python's re module for 4 hours, 41
// bash calls, and never wrote the file it was asked to make (cron-dst and the 0.3.0 runs the same: no write or edit at all).
// After DRAFT_AFTER tool calls with nothing written, the tool's result carries a note to write a first version now (twice
// per task at most: at DRAFT_AFTER and at twice that).
export const DRAFT_AFTER = 20;
export const draftNote = n => `[keep-going] ${n} tool calls so far and nothing written yet. If this task asks for code or files, ` +
  "write a first version into the file now (a rough draft is fine), run the tests, then improve it. Probing more will not " +
  "settle what a running draft shows you.";

// 2026-12-05 (auto-harness a0 review): Inkling 2 Mini 3-bit on MLX (~9 tokens/s) spent 1855-1875 s of a 2400 s task in
// ONE thinking turn (16k tokens, cut at the output limit) on two agentic-v4 tasks; the length note above came with ~9
// minutes left, and both timed out at 1/11 and 1/13 hidden tests with nothing written. On a slow model the output limit
// is a time sink, so a turn that has only thought (no tool call, no answer text) for TURN_SECONDS is stopped and gets
// the same note with the end of its thinking. Counted with the length notes (maxNudges). Fast models reach the output
// limit long before this, so it only changes slow ones.
export const TURN_SECONDS = 600;
export const TIME_NUDGE = "Your last turn thought for a long time without acting, so it was stopped and nothing from it " +
  "reached the files. Do not start planning again. Take the next concrete step now with a tool: write the code you have in " +
  "mind into the file (a rough draft is fine), run the tests, then fix what fails.";

// 2026-12-05 (auto-harness a1 review): the note alone did not make Inkling 3-bit on MLX act. On agentic-v2 and agentic-v4
// it was cut at TURN_SECONDS once or three times in a row, and after each note it thought for another full TURN_SECONDS
// and wrote nothing until the task timed out (thinking level "high"). A shorter second cut did worse (a2, reverted). Now a
// time cut also lowers pi's thinking level to CUT_THINKING until the model's next tool result, then the level it had
// comes back; a new request from the person also brings it back.
export const CUT_THINKING = "low";

export const RULES = {
  budget: "## Thinking budget\nThink at most about 300 words before each action. Long thinking is wasted: you lose it " +
    "when the turn ends. If a question needs more than that, write code or a quick script that answers it instead.",
  terse: "## Be terse\nKeep your reasoning short: decide and act with a tool call instead of deliberating. Answers and " +
    "summaries in one or two lines; code without commentary around it.",
  ship: "## Ship, then improve\nYou are an experienced engineer who ships. An imperfect draft that runs beats a perfect " +
    "plan: write the draft, run the tests, fix what fails. Doubt is answered by running code, not by thinking longer.",
};

export const PROFILES = [
  { id: "inkling", match: model => /^inkling(?::|-|$)/i.test(model ?? ""), rules: ["budget", "ship"] },
  // 2026-12-07 (owner: "Flint 1.1 seems like the superior choice ... make its answers terse, like we did for other models";
  // "run smoke tests with all the improvements that we found out for the inklings 2 model"): Inkling's two rules plus terse
  // (agentbench's TERSE style); Flint's quick check wrote 396 tokens an answer against Inkling's ~165
  { id: "flint", match: model => /^flint(?::|-|$)/i.test(model ?? ""), rules: ["terse", "budget", "ship"] },
];

export function options(env = process.env) {
  const n = Number(env.PI_KEEP_GOING_MAX_NUDGES);
  return {
    maxNudges: Number.isFinite(n) && n >= 0 ? n : 3,
    carry: Number.isFinite(Number(env.PI_KEEP_GOING_CARRY)) && env.PI_KEEP_GOING_CARRY !== undefined && env.PI_KEEP_GOING_CARRY !== "" ? Number(env.PI_KEEP_GOING_CARRY) : CARRY,
    rules: (env.PI_KEEP_GOING_RULES ?? "auto").trim(),   // auto (by model) | off | a comma list of rule names
    draftAfter: Number.isFinite(Number(env.PI_KEEP_GOING_DRAFT_AFTER)) && env.PI_KEEP_GOING_DRAFT_AFTER ? Number(env.PI_KEEP_GOING_DRAFT_AFTER) : DRAFT_AFTER,   // 0 = off
    // seconds a turn may only think before it is stopped and told to act (0 = off)
    turnMs: (env.PI_KEEP_GOING_TURN_SECONDS !== undefined && env.PI_KEEP_GOING_TURN_SECONDS !== "" && Number(env.PI_KEEP_GOING_TURN_SECONDS) >= 0
      ? Number(env.PI_KEEP_GOING_TURN_SECONDS) : TURN_SECONDS) * 1000,
    // thinking level after a turn-time cut, until the next tool result ("keep" or "" = leave the level alone)
    cutThinking: env.PI_KEEP_GOING_CUT_THINKING === undefined ? CUT_THINKING
      : ["", "keep"].includes(env.PI_KEEP_GOING_CUT_THINKING.trim()) ? "" : env.PI_KEEP_GOING_CUT_THINKING.trim(),
  };
}

export function rulesFor(model, opts = options()) {
  if (opts.rules === "off") return [];
  if (opts.rules !== "auto") return opts.rules.split(",").map(s => s.trim()).filter(r => RULES[r]);
  return PROFILES.find(p => p.match(model))?.rules ?? [];
}

const modelId = ctx => ctx?.model?.id ?? ctx?.model?.name ?? "";

export function installKeepGoing(pi, opts = options(), { now = () => Date.now() } = {}) {
  let lastStop = null, lastThinking = "", nudges = 0, calls = 0, wrote = false, drafts = 0;
  let turnStart = null, acting = false, streamed = "", cut = false, resending = false, savedLevel = null;
  const restoreLevel = () => {
    if (savedLevel === null) return;
    try { pi.setThinkingLevel?.(savedLevel); } catch {}
    savedLevel = null;
  };
  pi.on("agent_start", () => { lastStop = null; });
  pi.on("before_agent_start", (event, ctx) => {
    if (resending) resending = false;   // keep-going's own follow-up: the same task, same counts
    else { nudges = 0; calls = 0; wrote = false; drafts = 0; restoreLevel(); }
    const rules = rulesFor(modelId(ctx), opts);
    if (!rules.length || typeof event?.systemPrompt !== "string") return undefined;
    return { systemPrompt: `${event.systemPrompt}\n\n${rules.map(r => RULES[r]).join("\n\n")}` };
  });
  // The turn-time cut: a turn that has streamed only thinking for opts.turnMs is aborted (agent_settled sends the note).
  pi.on("message_start", event => {
    if (event?.message?.role !== "assistant") return;
    turnStart = now(); acting = false; streamed = "";
  });
  pi.on("message_update", (event, ctx) => {
    const s = event?.assistantMessageEvent;
    if (!s || cut || turnStart === null) return;
    if (s.type === "thinking_delta" && typeof s.delta === "string") {
      if (opts.carry > 0) streamed = (streamed + s.delta).slice(-opts.carry);
    } else if (/^(toolcall|text)_/.test(s.type || "")) acting = true;
    if (acting || !opts.turnMs || nudges >= opts.maxNudges || now() - turnStart < opts.turnMs) return;
    cut = true;
    try { ctx?.abort?.(); } catch {}
  });
  pi.on("agent_settled", event => {
    if (!cut) return;
    cut = false; turnStart = null;
    if (!event?.aborted) return;
    nudges++; lastStop = null; resending = true;
    if (opts.cutThinking && savedLevel === null) {
      try {
        const level = pi.getThinkingLevel?.();
        if (level && level !== "off" && level !== opts.cutThinking) { savedLevel = level; pi.setThinkingLevel?.(opts.cutThinking); }
      } catch {}
    }
    const content = lengthNote(streamed, opts.carry, TIME_NUDGE); streamed = ""; lastThinking = "";
    pi.sendUserMessage?.(content);
  });
  pi.on("message_end", event => {
    if (event?.message?.role !== "assistant") return;
    lastStop = event.message.stopReason ?? null;
    lastThinking = (event.message.content || []).filter(c => c?.type === "thinking").map(c => c.thinking || "").join("\n");
  });
  pi.on("tool_result", event => {
    calls++;
    restoreLevel();   // it acted: the thinking level it had before a turn-time cut
    if ((event?.toolName === "write" || event?.toolName === "edit") && !event.isError) wrote = true;
    if (wrote || !opts.draftAfter || drafts >= 2 || calls < opts.draftAfter * (drafts + 1)) return undefined;
    drafts++;
    return { content: [...(event.content || []), { type: "text", text: `\n${draftNote(calls)}` }] };
  });
  pi.on("agent_before_settle", event => {
    if (event?.continue || event?.outcome !== "completed" || lastStop !== "length" || nudges >= opts.maxNudges) return undefined;
    nudges++; lastStop = null;
    const content = lengthNote(lastThinking, opts.carry); lastThinking = "";
    return { entries: [...(event.entries || []), { type: "custom_message", customType: "keep-going", content, display: true }], continue: true };
  });
}
