import { traceDecision } from "../../../lib/trace.mjs";
// check-sums: a written-out sum in the final answer is recomputed before the answer goes out (agentbox 0.5.5, 2026-12-08).
//
// Flint 1.1, told in its rules to compute totals with python3, added two budget CSVs in its head twice in a row and
// wrote "1200+395+92+45+60 = 1892" (it is 1792), so the month and the grand total were wrong (Minimaton family bench,
// budget-total). Now, when the answer about to end the task has "a + b - c = N" (also ×, *, /, numbers with thousands
// separators) and N is not what the numbers give, the task goes on once with the right result to correct the answer.
// Once per request. Off: PI_CHECK_SUMS=off.

const NUM = String.raw`\d{1,3}(?:[,  ]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`;
const OP = String.raw`\s*[-+−×x*/]\s*`;
const SUM = new RegExp(String.raw`((?:${NUM})(?:${OP}(?:${NUM}))+)\s*=\s*(-?(?:${NUM}))`, "g");

const num = s => Number(String(s).replace(/[,  ]/g, ""));

export function evaluate(expr) {
  const toks = expr.replace(/−/g, "-").match(new RegExp(String.raw`${NUM}|[-+×x*/]`, "g"));
  if (!toks) return NaN;
  // * and / first, then + and -
  const vals = [num(toks[0])], ops = [];
  for (let i = 1; i < toks.length; i += 2) {
    const op = toks[i], v = num(toks[i + 1]);
    if (op === "×" || op === "x" || op === "*") vals.push(vals.pop() * v);
    else if (op === "/") vals.push(vals.pop() / v);
    else { ops.push(op); vals.push(v); }
  }
  return ops.reduce((acc, op, i) => op === "+" ? acc + vals[i + 1] : acc - vals[i + 1], vals[0]);
}

export function wrongSums(text) {
  const out = [];
  for (const m of String(text).matchAll(SUM)) {
    const want = evaluate(m[1]), got = num(m[2]);
    if (!Number.isFinite(want)) continue;
    if (Math.abs(want - got) > Math.max(0.011, Math.abs(want) * 1e-9)) {
      const right = Math.round(want * 100) / 100;
      out.push({ expr: m[0].trim(), right });
    }
  }
  return out;
}

export const note = wrong => "[check-sums] Your answer has arithmetic that is wrong: " +
  wrong.map(w => `${w.expr.replace(/\s+/g, " ")} — it is ${w.right}`).join("; ") +
  ". Fix every number that depends on it (totals too), preferably by computing them with python3, then give the corrected answer.";

export function installCheckSums(pi, env = process.env) {
  if ((env.PI_CHECK_SUMS ?? "").trim() === "off") return;
  let lastText = "", used = false;
  pi.on("before_agent_start", () => { used = false; });
  pi.on("message_end", event => {
    if (event?.message?.role !== "assistant") return;
    lastText = (event.message.content || []).filter(c => c?.type === "text").map(c => c.text || "").join("\n");
  });
  pi.on("agent_before_settle", event => {
    if (used || event?.continue || event?.outcome !== "completed") return undefined;
    const wrong = wrongSums(lastText);
    if (!wrong.length) return undefined;
    used = true;
    traceDecision("check-sums", "arithmetic_correction", { count: wrong.length, wrong });
    return { entries: [...(event.entries || []), { type: "custom_message", customType: "check-sums", content: note(wrong), display: true }], continue: true };
  });
}
