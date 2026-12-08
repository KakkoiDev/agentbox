import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate, wrongSums, installCheckSums } from "../check-sums.mjs";

test("Flint's February line is caught, January passes", () => {
  const t = "- January: 1200+430+85+45 = 1760\n- February: 1200+395+92+45+60 = 1892\n- Both together: 3652";
  const w = wrongSums(t);
  assert.equal(w.length, 1);
  assert.equal(w[0].right, 1792);
});

test("operators, precedence, separators, decimals", () => {
  assert.equal(evaluate("2 + 3 × 4"), 14);
  assert.equal(evaluate("10 − 2 - 3"), 5);
  assert.equal(evaluate("1,200 + 2,300.50"), 3500.5);
  assert.ok(Math.abs(evaluate("54.20 + 23.10") - 77.3) < 1e-9);
  assert.deepEqual(wrongSums("54.20 + 23.10 = 77.30 and 3 * 4 = 12 and 1,200 + 800 = 2,000"), []);
  assert.equal(wrongSums("8 / 2 = 5").length, 1);
});

test("dates, versions and plain numbers are not sums", () => {
  assert.deepEqual(wrongSums("Meeting 2026-11-11 at 15:00, v1.2, page 3 = intro"), []);
});

test("the hook sends the task back once", () => {
  const h = {};
  installCheckSums({ on: (n, f) => (h[n] = f) }, {});
  h.before_agent_start();
  h.message_end({ message: { role: "assistant", content: [{ type: "text", text: "Total: 1+1 = 3" }] } });
  const r = h.agent_before_settle({ outcome: "completed", entries: [] });
  assert.equal(r.continue, true);
  assert.match(r.entries[0].content, /it is 2/);
  h.message_end({ message: { role: "assistant", content: [{ type: "text", text: "Total: 1+1 = 3" }] } });
  assert.equal(h.agent_before_settle({ outcome: "completed", entries: [] }), undefined, "once");
  h.before_agent_start();
  h.message_end({ message: { role: "assistant", content: [{ type: "text", text: "Total: 1+1 = 2" }] } });
  assert.equal(h.agent_before_settle({ outcome: "completed", entries: [] }), undefined);
});
