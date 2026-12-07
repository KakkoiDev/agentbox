#!/usr/bin/env node
// agentbox build, run by a bench (agentbench's agent_bench.py --harness agentbox-build) inside the bench's own sandbox:
//   AGENTBOX_BUILD_REQUEST="..." node build-main.mjs -- pi -p --model M [pi flags...]
// Each step runs that pi command with --mode json and the step's prompt; every step's JSON events go to stdout (the
// bench counts tool calls and tokens over the whole build), and a last line {"type":"agentbox_build", state} sums it up.
// AGENTBOX_DEADLINE (epoch seconds) is the time limit; AGENTBOX_BUILD_OPTS (JSON) overrides reviews, tries, finalReview;
// AGENTBOX_BUILD_REUSE=0 turns the REUSE step off.
import { spawn } from "node:child_process";
import { build, buildOpts } from "./build.mjs";

const i = process.argv.indexOf("--");
const pi = process.argv.slice(i + 1);
const request = process.env.AGENTBOX_BUILD_REQUEST;
if (i < 0 || !pi.length || !request) { console.error("usage: AGENTBOX_BUILD_REQUEST=... build-main.mjs -- pi [flags]"); process.exit(2); }

/** The final answer of a pi --mode json run: the last assistant message's text. */
export function finalText(lines) {
  let text = "";
  for (const l of lines) {
    try {
      const e = JSON.parse(l);
      if (e.type === "message_end" && e.message?.role === "assistant") {
        const t = (e.message.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("");
        if (t.trim()) text = t;
      }
    } catch {}
  }
  return text;
}

const agent = (prompt, { tools, timeout }) => new Promise((ok) => {
  const child = spawn(pi[0], [...pi.slice(1), "--mode", "json", ...(tools === "read" ? ["--tools", "read,grep,find,ls"] : []), prompt],
    { stdio: ["ignore", "pipe", "inherit"] });
  let buf = "";
  const lines = [];
  child.stdout.on("data", (d) => {
    process.stdout.write(d);
    buf += d;
    const parts = buf.split("\n");
    buf = parts.pop();
    lines.push(...parts);
  });
  const timer = setTimeout(() => child.kill("SIGTERM"), timeout * 1000);
  child.on("exit", () => { clearTimeout(timer); if (buf) lines.push(buf); ok(finalText(lines)); });
});

// AGENTBOX_BUILD_REUSE=0: no REUSE step (agentbench's --harness agentbox-build-noreuse, the A/B of what REUSE brings)
const opts = { deadline: Number(process.env.AGENTBOX_DEADLINE || 0) || undefined, finalReview: true, ...buildOpts(process.env) };
const st = await build({ dir: process.cwd(), request, agent, opts });
// the snapshots stay out of the graded workspace (test discovery could find the copies of the tests in them)
const { rmSync } = await import("node:fs");
rmSync(`${process.cwd()}/.agentbox/build/snap`, { recursive: true, force: true });
process.stdout.write(JSON.stringify({ type: "agentbox_build", phase: st.phase, error: st.error ?? null,
  todos: st.todos.map((t) => ({ id: t.id, state: t.state, why: t.why ?? null })), judges: st.judges }) + "\n");
