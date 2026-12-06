/**
 * codex-compaction: pi's compaction done the way OpenAI's Codex CLI does it, with the session's own (local) model.
 *
 * Asked for on 2026-12-06 ("use codex compression, pi has a plugin already"). The pi packages named "codex compaction"
 * all send the conversation to OpenAI (Responses API compaction, ChatGPT login), and agentbox stays local, so this
 * ports the open parts of Codex (github.com/openai/codex, codex-rs/prompts/templates/compact, Apache-2.0):
 *   - its hand-off prompt (PROMPT) and the note put before the summary for the next model (PREFIX);
 *   - the person's own messages kept word for word (newest first, up to USER_BUDGET characters), as Codex keeps
 *     user messages next to the summary: what was asked is never paraphrased away.
 * The summary comes from the model the session runs on (no other model, no network but the model's own server).
 * pi keeps its recent tail (firstKeptEntryId), as with its own compaction. Any failure: pi's own compaction runs.
 */
import { uuidv7 } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { convertToLlm, serializeConversation } from "@earendil-works/pi-coding-agent";
import { buildRequest, assemble } from "./lib.mjs";

export default function (pi: ExtensionAPI) {
	pi.on("session_before_compact", async (event, ctx) => {
		const { preparation, signal } = event;
		const { messagesToSummarize, turnPrefixMessages, tokensBefore, firstKeptEntryId, previousSummary } = preparation;
		const model = ctx.model;
		if (!model) return;
		const all = [...messagesToSummarize, ...turnPrefixMessages];
		const users = all.filter((m: any) => m.role === "user").map((m: any) =>
			typeof m.content === "string" ? m.content : (m.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n"));
		try {
			const response = await ctx.modelRegistry.complete(model,
				{ messages: [{ role: "user" as const, content: [{ type: "text" as const, text: buildRequest(serializeConversation(convertToLlm(all)), previousSummary) }], timestamp: Date.now() }] },
				{ maxTokens: 8192, signal, cacheRetention: "none", sessionId: uuidv7() });
			const text = response.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");
			const summary = assemble(text, users);
			if (!summary) return;
			if (process.env.PI_CODING_LOG) {
				const { appendFileSync } = await import("node:fs");
				appendFileSync(process.env.PI_CODING_LOG, JSON.stringify({ t: Date.now(), event: "codex-compaction", tokensBefore, chars: summary.length }) + "\n");
			}
			return { compaction: { summary, firstKeptEntryId, tokensBefore, usage: response.usage } };
		} catch {
			return;   // pi's own compaction
		}
	});
}
