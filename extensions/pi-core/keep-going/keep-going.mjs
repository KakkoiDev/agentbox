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

export const LENGTH_NUDGE = "Your last turn ran out of output space before you acted, so nothing from it reached the files. " +
  "Do not start planning again. Take the next concrete step now with a tool: write the code you have in mind into the file " +
  "(a rough draft is fine), run the tests, then fix what fails.";

export const RULES = {
  budget: "## Thinking budget\nThink at most about 300 words before each action. Long thinking is wasted: you lose it " +
    "when the turn ends. If a question needs more than that, write code or a quick script that answers it instead.",
  ship: "## Ship, then improve\nYou are an experienced engineer who ships. An imperfect draft that runs beats a perfect " +
    "plan: write the draft, run the tests, fix what fails. Doubt is answered by running code, not by thinking longer.",
};

export const PROFILES = [
  { id: "inkling", match: model => /^inkling(?::|-|$)/i.test(model ?? ""), rules: ["budget", "ship"] },
];

export function options(env = process.env) {
  const n = Number(env.PI_KEEP_GOING_MAX_NUDGES);
  return {
    maxNudges: Number.isFinite(n) && n >= 0 ? n : 3,
    rules: (env.PI_KEEP_GOING_RULES ?? "auto").trim(),   // auto (by model) | off | a comma list of rule names
  };
}

export function rulesFor(model, opts = options()) {
  if (opts.rules === "off") return [];
  if (opts.rules !== "auto") return opts.rules.split(",").map(s => s.trim()).filter(r => RULES[r]);
  return PROFILES.find(p => p.match(model))?.rules ?? [];
}

const modelId = ctx => ctx?.model?.id ?? ctx?.model?.name ?? "";

export function installKeepGoing(pi, opts = options()) {
  let lastStop = null, nudges = 0;
  pi.on("agent_start", () => { lastStop = null; });
  pi.on("before_agent_start", (event, ctx) => {
    nudges = 0;
    const rules = rulesFor(modelId(ctx), opts);
    if (!rules.length || typeof event?.systemPrompt !== "string") return undefined;
    return { systemPrompt: `${event.systemPrompt}\n\n${rules.map(r => RULES[r]).join("\n\n")}` };
  });
  pi.on("message_end", event => {
    if (event?.message?.role === "assistant") lastStop = event.message.stopReason ?? null;
  });
  pi.on("agent_before_settle", event => {
    if (event?.continue || event?.outcome !== "completed" || lastStop !== "length" || nudges >= opts.maxNudges) return undefined;
    nudges++; lastStop = null;
    return { entries: [...(event.entries || []), { type: "custom_message", customType: "keep-going", content: LENGTH_NUDGE, display: true }], continue: true };
  });
}
