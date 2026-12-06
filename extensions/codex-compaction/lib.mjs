// The testable part of codex-compaction: Codex's texts, the request, and the summary put together.
// PROMPT and PREFIX: github.com/openai/codex codex-rs/prompts/templates/compact/{prompt,summary_prefix}.md (Apache-2.0).
export const PROMPT = `You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.

Include:
- Current progress and key decisions made
- Important context, constraints, or user preferences
- What remains to be done (clear next steps)
- Any critical data, examples, or references needed to continue

Be concise, structured, and focused on helping the next LLM seamlessly continue the work.`;

export const PREFIX = `Another language model started to solve this problem and produced a summary of its thinking process. You also have access to the state of the tools that were used by that language model. Use this to build on the work that has already been done and avoid duplicating work. Here is the summary produced by the other language model, use the information in this summary to assist with your own analysis:`;

export const USER_BUDGET = 20000;   // characters of the person's own messages kept word for word

export function buildRequest(conversation, previousSummary) {
  return `${PROMPT}${previousSummary ? `\n\nThe summary of the part before this one:\n${previousSummary}` : ""}\n\n<conversation>\n${conversation}\n</conversation>`;
}

/** Drop a thinking block a local model may put in its answer. */
export function clean(text) {
  return String(text || "").replace(/<think>[\s\S]*?<\/think>/g, "").replace(/^[\s\S]*<\/think>/, "").trim();
}

/** The summary pi keeps: Codex's prefix, the model's hand-off, then the person's messages (newest kept first). */
export function assemble(text, userMessages, budget = USER_BUDGET) {
  const body = clean(text);
  if (!body) return "";
  const kept = [];
  let left = budget;
  for (const m of [...userMessages].reverse()) {
    const s = String(m || "").trim();
    if (!s) continue;
    if (s.length > left) { if (left > 200) kept.push(s.slice(0, left) + " […]"); break; }
    kept.push(s);
    left -= s.length;
  }
  const users = kept.reverse().map((s, i) => `${i + 1}. ${s}`).join("\n\n");
  return `${PREFIX}\n\n${body}${users ? `\n\nWhat the person asked, in their own words (oldest first):\n\n${users}` : ""}`;
}
