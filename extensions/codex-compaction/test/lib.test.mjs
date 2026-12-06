import { test } from "node:test";
import assert from "node:assert/strict";
import { assemble, buildRequest, clean, PREFIX, PROMPT } from "../lib.mjs";

test("the request is Codex's prompt, the earlier summary, then the conversation", () => {
  const r = buildRequest("[User]: hi", "old summary");
  assert.ok(r.startsWith(PROMPT));
  assert.ok(r.includes("old summary"));
  assert.ok(r.endsWith("<conversation>\n[User]: hi\n</conversation>"));
});

test("thinking is dropped from the model's answer", () => {
  assert.equal(clean("<think>long</think>\nDone: x"), "Done: x");
  assert.equal(clean("unclosed thoughts</think>Summary"), "Summary");
});

test("the summary starts with Codex's prefix and keeps the person's messages word for word", () => {
  const s = assemble("progress: tests pass", ["build a parser", "also handle escapes"]);
  assert.ok(s.startsWith(PREFIX));
  assert.ok(s.includes("1. build a parser\n\n2. also handle escapes"));
});

test("over the budget, the newest messages are kept", () => {
  const s = assemble("ok", ["a".repeat(500), "newest"], 300);
  assert.ok(s.includes("newest"));
  assert.ok(!s.includes("a".repeat(400)));
});

test("an empty answer gives no summary (pi's own compaction runs)", () => {
  assert.equal(assemble("<think>x</think>", ["hi"]), "");
});
