// agentbox build: a feature built overnight by a local model, step by step, with a judge after every step.
//
// Asked for on 2026-12-06 ("make inkling work as a real engineering help, like I do today with Claude"; "make the
// planning a separate step, and add judges at every step... always red green next"; "make checking every step with a
// judge ai... slower, but if it could make big features overnight, it would be great. And add observability"; "all work
// must stay local"). Built on what pi-local-harness (plh) had measured or built: its red/green proof (gate/protocol.py,
// Paperwork.prove_red: tests must fail without the change and pass with it), its plan schema (propose_plan: files,
// done_when, scenarios) and progress log; plh had no independent judge and no dependency queue.
//
// The loop, each step a FRESH pi session (a small window never fills with old turns; the GREEN step gets only the spec
// and the tests, so it is the "helper that writes the code from specs and tests"):
//   (2026-12-07) the kind of project is decided by code first (lib/stack.mjs: new / on the house stack / legacy) and its
//   rules go into every prompt; REUSE (after EXPLORE): for every need of the request, the kits, then libraries and
//   projects online, and a choice per need in .agentbox/build/reuse.json (judged); the plan builds on those choices, and
//   GREEN may add a dependency only when reuse.json chose it with a permissive licence; the project's own checks (lint,
//   types) that passed before must still pass.
//   PLAN      the model writes .agentbox/build/plan.json (todos with spec, edge cases, files, dependencies, test command)
//             judge: could the plan be different or better? missing todos, order, untestable specs -> revise
//   per todo, in dependency order (a failed todo skips the todos that depend on it; the others go on):
//   RED       tests only. The harness checks: only test files changed (others put back), the tests FAIL
//             judge: do the tests cover the spec and its edge cases? -> revise (still red)
//   GREEN     code only (test files put back if touched). The harness checks: the whole suite PASSES
//             judge: implementation quality (no special-casing the tests, simple, fits the code) -> revise (still green)
//   REFACTOR  behaviour kept. The harness checks: still green, tests untouched; else the step is undone
//             judge: is it better? if worse, undone
//   FINAL     judge: does the work do what was asked? gaps become new todos (one round)
// Every step writes .agentbox/build/events.jsonl and rewrites PROGRESS.md (plan, where it is, the judges' verdicts),
// for a person or another AI to follow: `agentbox build status`.
import { cpSync, mkdtempSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { detect, policy } from "./stack.mjs";

export const SKIP_DIRS = new Set([".git", ".agentbox", "node_modules", "__pycache__", ".venv", "venv", "dist", "build", "target", ".pytest_cache", ".mypy_cache", ".next"]);
export const TEST_FILE = /(^|\/)(test_[^/]*|[^/]*_test\.[a-z]+|[^/]*\.(test|spec)\.[a-z]+|[^/]*Test\.(java|kt)|cases_test\.go)$|(^|\/)(tests?|__tests__|spec)\//;
export const isTest = (rel) => TEST_FILE.test(rel);

const DEFAULTS = { explore: true, exploreReviews: 1, reuse: true, reuseReviews: 1, checks: true, reviews: 2, tries: 3, phaseTimeout: 3600, finalReview: true, testTimeout: 600, commit: false };

// --- files: snapshots, changes, putting files back ---------------------------------------------------------------

export function listFiles(dir, base = dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) listFiles(p, base, out);
    else if (st.isFile() && st.size <= 2_000_000) out.push(relative(base, p));
  }
  return out.sort();
}

export function snapshot(dir, to) {
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  for (const rel of listFiles(dir)) {
    mkdirSync(dirname(join(to, rel)), { recursive: true });
    cpSync(join(dir, rel), join(to, rel));
  }
  return to;
}

/** Files added, changed or removed between a snapshot and the folder now. */
export function changes(snap, dir) {
  const a = new Set(listFiles(snap)), b = new Set(listFiles(dir));
  const out = [];
  for (const rel of new Set([...a, ...b])) {
    if (!a.has(rel)) out.push({ rel, how: "added" });
    else if (!b.has(rel)) out.push({ rel, how: "removed" });
    else if (!readFileSync(join(snap, rel)).equals(readFileSync(join(dir, rel)))) out.push({ rel, how: "changed" });
  }
  return out.sort((x, y) => x.rel.localeCompare(y.rel));
}

/** Put files back as they were in the snapshot (an added file is removed). */
export function restore(snap, dir, rels) {
  for (const rel of rels) {
    const from = join(snap, rel), to = join(dir, rel);
    if (existsSync(from)) { mkdirSync(dirname(to), { recursive: true }); cpSync(from, to); }
    else rmSync(to, { force: true });
  }
}

export function diffText(snap, dir, limit = 12000) {
  const r = spawnSync("diff", ["-ruN", "-x", ".agentbox", "-x", ".git", "-x", "node_modules", "-x", "__pycache__", snap, dir], { encoding: "utf8", maxBuffer: 64 << 20 });
  const text = (r.stdout || "").split(snap).join("a").split(dir).join("b");
  return text.length > limit ? text.slice(0, limit) + `\n[... diff cut at ${limit} characters]` : text;
}

// --- tests ---------------------------------------------------------------------------------------------------------

export function runTests(dir, command, timeout = 600) {
  // a fresh bytecode cache each run: Python trusts a .pyc whose source has the same size and second, so an edit made within
  // the second of the last run could be tested as the old code (seen in this file's tests)
  const pyc = mkdtempSync(join(tmpdir(), "agentbox-pyc-"));
  const r = spawnSync("/bin/sh", ["-c", command], { cwd: dir, encoding: "utf8", timeout: timeout * 1000, maxBuffer: 64 << 20,
    env: { ...process.env, PYTHONPYCACHEPREFIX: pyc } });
  rmSync(pyc, { recursive: true, force: true });
  const out = (r.stdout || "") + (r.stderr || "");
  return { pass: r.status === 0, code: r.status, timedOut: !!r.error && r.error.code === "ETIMEDOUT", out };
}

/** Test output cut for a prompt: the failure lines first, then the end. */
export function brief(out, limit = 4000) {
  const lines = String(out).split("\n");
  const keys = lines.filter((l) => /(FAIL|Error|error:|assert|Expected|expected|panic|Traceback|not ok|✗|✘)/.test(l)).slice(0, 40).join("\n");
  const tail = lines.slice(-60).join("\n");
  const text = keys && !tail.includes(keys) ? `${keys}\n...\n${tail}` : tail;
  return text.length > limit ? text.slice(-limit) : text;
}

// --- the plan ------------------------------------------------------------------------------------------------------

/** Check a plan; returns a list of problems (empty: usable). */
export function planProblems(plan) {
  const p = [];
  if (!plan || typeof plan !== "object") return ["the plan is not a JSON object"];
  if (!plan.test_command || typeof plan.test_command !== "string") p.push("test_command (the shell command that runs every test) is missing");
  if (!Array.isArray(plan.todos) || !plan.todos.length) return [...p, "todos is missing or empty"];
  const ids = new Set();
  for (const [i, t] of plan.todos.entries()) {
    if (!t.id) p.push(`todo ${i + 1} has no id`);
    else if (ids.has(t.id)) p.push(`todo id ${t.id} is used twice`);
    ids.add(t.id);
    if (!t.title) p.push(`todo ${t.id ?? i + 1} has no title`);
    if (!t.spec) p.push(`todo ${t.id ?? i + 1} has no spec (what it must do, testable)`);
  }
  for (const t of plan.todos) for (const d of t.after ?? []) if (!ids.has(d)) p.push(`todo ${t.id} depends on unknown todo ${d}`);
  if (!p.length && order(plan.todos) === null) p.push("the todos' dependencies (after) go in a circle");
  return p;
}

/** Todos in an order that respects `after` (the plan's own order otherwise); null if there is a cycle. */
export function order(todos) {
  const done = new Set(), out = [], left = [...todos];
  while (left.length) {
    const i = left.findIndex((t) => (t.after ?? []).every((d) => done.has(d)));
    if (i < 0) return null;
    const [t] = left.splice(i, 1);
    out.push(t); done.add(t.id);
  }
  return out;
}

/** The last JSON object in a model's answer (after any thinking). */
export function lastJson(text) {
  const s = String(text || "").replace(/<think>[\s\S]*?<\/think>/g, "");
  const fenced = [...s.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]);
  for (const c of [...fenced].reverse()) { try { return JSON.parse(c); } catch {} }
  for (let end = s.lastIndexOf("}"); end >= 0; end = s.lastIndexOf("}", end - 1)) {
    let depth = 0;
    for (let i = end; i >= 0; i--) {
      if (s[i] === "}") depth++;
      else if (s[i] === "{" && --depth === 0) { try { return JSON.parse(s.slice(i, end + 1)); } catch { break; } }
    }
  }
  return null;
}

// --- prompts -------------------------------------------------------------------------------------------------------

const PLAN_FILE = ".agentbox/build/plan.json";
const REUSE_FILE = ".agentbox/build/reuse.json";
export const OK_LICENCES = /^(MIT|MIT-0|BSD|BSD-[23]-Clause|0BSD|ISC|Apache-2\.0|Apache License 2\.0|MPL-2\.0|Unlicense|CC0-1\.0|Python-2\.0|PSF|Zlib)\b/i;
const CONTEXT_FILE = ".agentbox/build/context.md";
/** What the explore step learned, for the later prompts (cut to fit a small model's window). */
const ctxText = (ctx, limit = 3000) => ctx ? `\n\nHow the project works (${CONTEXT_FILE}, from the explore step):\n${ctx.length > limit ? ctx.slice(0, limit) + "\n[...]" : ctx}` : "";
const todoText = (t) => `${t.id}: ${t.title}\nSpec: ${t.spec}` + (t.edge_cases?.length ? `\nEdge cases:\n${t.edge_cases.map((e) => `- ${e}`).join("\n")}` : "") +
  (t.files?.length ? `\nFiles: ${t.files.join(", ")}` : "");
const notes = (issues) => issues?.length ? `\n\nA reviewer asked for these changes; make them:\n${issues.map((x) => `- ${x}`).join("\n")}` : "";

export const P = {
  explore: (request, issues, stack) => `You are exploring, not building. Learn how this project works before anyone plans the request below, and
write what you learn to ${CONTEXT_FILE} (Markdown, at most about 80 lines).

Request:
${request}
${stack ? `\nWhat the harness found (by code): ${stack.kind === "legacy" ? "an EXISTING project with its own practices" : stack.kind === "new" ? "a NEW project" : `a project on the house stack (${stack.stack})`}: ${stack.evidence.join("; ")}.
${stack.kind === "legacy" ? "Spend the time to learn its tech and practices: they are what the plan must follow." : "Note which kit entries (kit_search) the request can use: starters, recipes, UI blocks, libraries."}\n` : ""}
Find out, by reading (use the repo map / code graph tools if you have them, else ls, find, grep and reading files):
- what the project is, its layout, languages, entry points, how it is built and how its tests run (the exact command);
- its conventions: code style, test style and location, error handling, naming;
- the parts of the code this request touches: files, functions and classes, with one line each on what they do and why
  they matter, and the existing code to reuse;
- if you have a web search or fetch tool: the docs of libraries, APIs or formats the request involves (facts + URLs).
  No web tool: say what you could not check.
- risks and open questions for the plan.
Do not change any other file. Reply with one line when ${CONTEXT_FILE} is written.${notes(issues)}`,

  reuse: (request, issues, ctx, stack) => `You are looking for EXISTING solutions, not building. Someone has probably already solved most of
this request: find them, so nobody spends time inventing what can be taken.

Request:
${request}${ctxText(ctx)}

${stack ? policy(stack) : ""}

For each need of the request (each feature or technical piece: e.g. "login with sessions", "parse ICS files", "sortable
list UI", "end-to-end tests"):
1. kit_search (the local kits) and read the best match with kit_card;
2. prior_art (kits + GitHub + web) and package_info for a library you might add;
3. ${stack?.kind === "legacy" ? "the project itself: code or a dependency it already has that does it (grep);" : "the project itself: code it already has that does it;"}
4. choose: "kit" (copy the kit entry), "library" (add a maintained dependency with a permissive licence), "project" (copy or
   vendor an open-source project's code, licence kept), "existing" (the project's own code), or "write" (only when
   nothing fits: say why).
Write ${REUSE_FILE} as JSON:
{"needs": [{"need": "...", "searched": ["kit_search: ...", "prior_art: ...", ...],
            "candidates": [{"name": "...", "source": "kit|pypi|npm|github|web|project", "license": "MIT", "why": "..."}],
            "choice": {"kind": "kit|library|project|existing|write", "name": "id, package or repo", "license": "...",
                       "how": "how the build uses it: files to copy, package to add, API to call", "why": "..."}}]}
A library's licence must be known (package_info). Prefer what works now over what is fastest; performance comes later.
Change no other file. Reply with one line when ${REUSE_FILE} is written.${notes(issues)}`,

  plan: (request, issues, problems, ctx) => `You are planning, not building. Read the project, then write the plan for this request to ${PLAN_FILE}.

Request:
${request}${ctxText(ctx, 6000)}

Write ${PLAN_FILE} as JSON:
{"goal": "one sentence", "test_command": "the shell command that runs every test of the project, e.g. python3 -m unittest -v",
 "todos": [{"id": "t1", "title": "short", "spec": "what it must do, precise enough to test",
            "edge_cases": ["each edge case and error the tests must check"], "files": ["files it creates or changes"],
            "after": ["ids of todos it needs first"]}]}
Make each todo small: one behaviour, testable on its own, built test-first. Put them in build order. Do not write any code
or tests now: only the plan file. Reply with one line when it is written.${notes(issues)}${problems?.length ? `\n\nThe last plan could not be used: ${problems.join("; ")}.` : ""}`,

  red: (plan, t, issues, why) => `Write the TESTS for one todo, test-first. Do NOT implement it: the tests must fail now.

Goal of the project: ${plan.goal}
Todo ${todoText(t)}${ctxText(plan.context)}

Add or extend test files only (names like test_*.py, *_test.go, *.test.js). Cover the spec and every edge case listed,
with exact expected values and errors. Tests run with: ${plan.test_command}
Run them once to see them fail for the right reason (missing behaviour, not a typo in the test). Reply in one line.${notes(issues)}${why ? `\n\n${why}` : ""}`,

  green: (plan, t, out, issues, why) => `Make the failing tests pass. Write the code for this todo; do NOT change any test file.

Goal of the project: ${plan.goal}
Todo ${todoText(t)}${ctxText(plan.context)}

The tests run with: ${plan.test_command}
They fail now:
${brief(out)}

Write the simplest correct code that makes every test pass (the old ones too) and follows the spec, not just the tests.
Run the tests until they pass. Reply in one line.${notes(issues)}${why ? `\n\n${why}` : ""}`,

  refactor: (plan, t, issues) => `Refactor the code of the todo just built, keeping its behaviour. The tests pass now and must still pass.

Goal of the project: ${plan.goal}
Todo ${todoText(t)}${ctxText(plan.context)}
Tests: ${plan.test_command}

Improve names, remove duplication, simplify. Do not change test files, do not add features. If the code is already clean,
change nothing and say so. Run the tests at the end. Reply in one line.${notes(issues)}`,

  judge: (what, body) => `You are a strict reviewer of a coding step. You may read files; do not change anything.

${what}

${body}

Answer with JSON only, as the last thing you write:
{"verdict": "ok" | "revise", "issues": ["each concrete change needed, one per item"]}
"revise" only for real problems worth another round; "ok" when it is good enough. At most 5 issues.`,
};

export const JUDGE = {
  explore: (request, ctx) => P.judge(`Review this MAP of the project, written to plan the request. Check it against the code: is it right? Does it
miss parts of the code the request touches, existing code to reuse, the real test command, or a convention? Is anything
claimed that the code does not show?`, `Request:\n${request}\n\nThe map (${CONTEXT_FILE}):\n${ctx}`),
  reuse: (request, reuse, ctx) => P.judge(`Review these REUSE decisions for the request: for each need, what was searched and what was chosen.
Is a need missing? Was the search good enough (kits AND online)? Does any "write" choice re-invent something a well-known,
maintained library or the kits already do? Is a chosen library maintained, with a permissive licence, and does it fit
the project (its language, stack and practices)? Prefer a working existing solution over the fastest one.`, `Request:\n${request}${ctxText(ctx)}\n\n${REUSE_FILE}:\n${JSON.stringify(reuse, null, 1).slice(0, 12000)}`),
  plan: (request, plan, files, ctx) => P.judge(`Review this PLAN for the request. Could it be different or better? Look for: missing work the request
needs, todos too big to build test-first, specs that cannot be tested, a wrong order or missing dependencies, a wrong test
command, edge cases the specs forget, a plan that ignores how the project works (its map below).`, `Request:\n${request}${ctxText(ctx)}\n\nFiles in the project:\n${files.slice(0, 200).join("\n")}\n\nPlan:\n${JSON.stringify(plan, null, 1)}`),
  red: (plan, t, diff, out) => P.judge(`Review the TESTS written for this todo (test-first: they must fail now). Do they cover the whole spec and every
edge case and error? Are the expected values right per the spec? Do they test behaviour, not implementation details?`,
    `Todo ${todoText(t)}\n\nThe tests added (diff):\n${diff}\n\nThey fail now:\n${brief(out, 2000)}`),
  green: (plan, t, diff) => P.judge(`Review the IMPLEMENTATION of this todo (its tests pass). Is it correct for the spec beyond the tests, simple,
consistent with the code around it? Flag special-casing of test inputs, hard-coded answers, dead code, missing error
handling the spec asks for.`, `Todo ${todoText(t)}\n\nThe change (diff):\n${diff}`),
  refactor: (plan, t, diff) => P.judge(`Review this REFACTOR (tests still pass). Is the code better than before: clearer, less duplication, same behaviour?
If it made things worse, say "revise" with the issue "undo".`, `Todo ${todoText(t)}\n\nThe refactor (diff):\n${diff || "(no change)"}`),
  final: (request, plan, diff) => P.judge(`Review the FINISHED work against the request. Does it do everything that was asked? List missing behaviour as
issues (each one a todo to add); "ok" if complete.`, `Request:\n${request}\n\nPlan:\n${JSON.stringify(plan.todos.map((t) => ({ id: t.id, title: t.title, state: t.state })), null, 1)}\n\nAll changes (diff):\n${diff}`),
};

// --- the build -----------------------------------------------------------------------------------------------------

/**
 * Run a build. `agent(prompt, {phase, todo, tools, timeout})` runs one fresh pi session in `dir` and returns its final
 * text (tools "read" = read-only, for judges). Returns the final state.
 */
export async function build({ dir, request, agent, opts = {}, now = () => Date.now() }) {
  const o = { ...DEFAULTS, ...opts };
  const bdir = join(dir, ".agentbox", "build");
  mkdirSync(bdir, { recursive: true });
  const statePath = join(bdir, "state.json");
  const st = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : { request, started: new Date(now()).toISOString(), phase: "explore", todos: [], judges: [] };
  if (st.request !== request) Object.assign(st, { request, phase: "explore", todos: [], judges: [], context: undefined, plan: undefined });
  if (!st.stack) st.stack = detect(dir);   // decided once, by code: new / on the house stack / legacy
  const left = () => (o.deadline ? o.deadline * 1000 - now() : Infinity) / 1000;
  const save = () => {
    writeFileSync(statePath, JSON.stringify(st, null, 1)); writeFileSync(join(bdir, "PROGRESS.md"), progress(st));
    try { o.onSave?.(st); } catch {}   // e.g. the todo list for a chat (agentbox build --plan-lines)
  };
  const event = (e) => { appendFileSync(join(bdir, "events.jsonl"), JSON.stringify({ t: new Date(now()).toISOString(), ...e }) + "\n"); };
  const step = (phase, todo) => { st.phase = phase; st.current = todo?.id ?? null; save(); event({ event: "step", phase, todo: todo?.id }); };
  const run = async (prompt, phase, todo, tools) => {
    if (left() < 60) throw new Deadline();
    const t0 = now();
    const text = await agent(prompt, { phase, todo: todo?.id, tools, timeout: Math.min(o.phaseTimeout, Math.max(60, left())) });
    event({ event: "agent", phase, todo: todo?.id, seconds: Math.round((now() - t0) / 1000), reply: String(text || "").slice(-300) });
    return text;
  };
  const judge = async (kind, prompt, todo) => {
    const text = await run(prompt, `judge-${kind}`, todo, "read");
    const v = lastJson(text) ?? { verdict: "ok", issues: [], unreadable: true };   // an unreadable verdict never blocks the work
    const rec = { kind, todo: todo?.id ?? null, verdict: v.verdict === "revise" ? "revise" : "ok", issues: (v.issues ?? []).map(String).slice(0, 5), unreadable: !!v.unreadable };
    st.judges.push(rec); save(); event({ event: "judge", ...rec });
    return rec;
  };
  const tests = () => { const r = runTests(dir, st.plan.test_command, o.testTimeout); event({ event: "tests", pass: r.pass, code: r.code }); return r; };
  const snap = (name) => snapshot(dir, join(bdir, "snap", name));
  let checksBefore = {};

  try {
    // EXPLORE: how the project works (a map the plan and every step read), then its judge
    if (o.explore && st.context === undefined) {
      step("explore");
      const s = snap("explore");   // exploring changes no file: anything changed is put back
      let issues = [];
      for (let round = 0; round <= o.exploreReviews; round++) {
        await run(P.explore(request, issues, st.stack), "explore");
        const p = join(dir, CONTEXT_FILE);
        if (!existsSync(p)) { issues = [`${CONTEXT_FILE} was not written`]; continue; }
        if (round === o.exploreReviews) break;
        const v = await judge("explore", JUDGE.explore(request, readFileSync(p, "utf8").slice(0, 12000)));
        if (v.verdict === "ok") break;
        issues = v.issues;
      }
      const p = join(dir, CONTEXT_FILE);
      const touched = changes(s, dir).map((c) => c.rel);
      if (touched.length) { restore(s, dir, touched); event({ event: "explore-undone", files: touched.slice(0, 20) }); }
      st.context = existsSync(p) ? readFileSync(p, "utf8").slice(0, 12000) : "";
      save(); event({ event: "explore", chars: st.context.length });
    }

    // REUSE: who already solved each need (kits, then online); a choice per need, judged; changes no project file
    if (o.reuse && st.reuse === undefined) {
      step("reuse");
      const s = snap("reuse");
      let issues = [];
      for (let round = 0; round <= o.reuseReviews; round++) {
        let r = null;
        for (let tr = 0; tr < o.tries && !r; tr++) {
          await run(P.reuse(request, issues, st.context, st.stack), "reuse");
          const got = readJson(join(dir, REUSE_FILE));
          const bad = reuseProblems(got);
          if (bad.length) { issues = bad; continue; }
          r = got;
        }
        st.reuse = r ?? { needs: [], unusable: true };
        if (!r || round === o.reuseReviews) break;
        const v = await judge("reuse", JUDGE.reuse(request, r, st.context));
        if (v.verdict === "ok") break;
        issues = v.issues;
      }
      const touched = changes(s, dir).map((c) => c.rel).filter((rel) => !rel.startsWith(".agentbox/"));
      if (touched.length) { restore(s, dir, touched); event({ event: "reuse-undone", files: touched.slice(0, 20) }); }
      save(); event({ event: "reuse", needs: st.reuse.needs.length, choices: st.reuse.needs.map((n) => n.choice?.kind) });
    }
    const reuseText = st.reuse?.needs?.length ? `\n\nReuse decisions (${REUSE_FILE}): build on these, do not re-implement them:\n` +
      st.reuse.needs.map((n) => `- ${n.need}: ${n.choice?.kind} ${n.choice?.name ?? ""}${n.choice?.license ? ` (${n.choice.license})` : ""} - ${n.choice?.how ?? ""}`).join("\n") : "";
    checksBefore = o.checks ? runChecks(dir, st.stack.checks, o.testTimeout) : {};   // the checks that pass now must keep passing

    // PLAN, then its judge
    if (!st.plan) {
      step("plan");
      let issues = [], problems = [];
      for (let round = 0; round <= o.reviews; round++) {
        for (let tr = 0; tr < o.tries; tr++) {
          await run(P.plan(request, issues, problems, (st.context || "") + reuseText), "plan");
          let plan = null;
          try { plan = JSON.parse(readFileSync(join(dir, PLAN_FILE), "utf8")); } catch (e) { problems = [`${PLAN_FILE} is missing or not valid JSON (${e.message.slice(0, 120)})`]; continue; }
          problems = planProblems(plan);
          if (!problems.length) { st.plan = plan; break; }
        }
        if (!st.plan) throw new Error(`no usable plan: ${problems.join("; ")}`);
        if (round === o.reviews) break;
        const v = await judge("plan", JUDGE.plan(request, st.plan, listFiles(dir), (st.context || "") + reuseText));
        if (v.verdict === "ok") break;
        issues = v.issues; st.plan = null;
      }
      if (!st.plan) st.plan = JSON.parse(readFileSync(join(dir, PLAN_FILE), "utf8"));
      st.plan.context = (st.context || "") + reuseText;
      st.todos = order(st.plan.todos).map((t) => ({ ...t, state: "waiting" }));
      save(); event({ event: "plan", todos: st.todos.map((t) => t.id) });
    }

    for (let pass = 0; pass < 2; pass++) {
      for (const t of st.todos) {
        if (t.state !== "waiting") continue;
        const bad = (t.after ?? []).find((d) => ["failed", "skipped"].includes(st.todos.find((x) => x.id === d)?.state));
        if (bad) { t.state = "skipped"; t.why = `needs ${bad}, which did not finish`; save(); event({ event: "todo", todo: t.id, state: t.state, why: t.why }); continue; }
        await todo(t);
      }
      // FINAL: the whole work against the request; gaps become todos once
      if (!o.finalReview || pass > 0 || left() < 600) break;
      const base = join(bdir, "snap", "start");
      const v = await judge("final", JUDGE.final(request, { todos: st.todos }, existsSync(base) ? diffText(base, dir, 16000) : ""));
      if (v.verdict === "ok" || !v.issues.length) break;
      const n = st.todos.length;
      v.issues.forEach((x, i) => st.todos.push({ id: `f${i + 1}`, title: x.slice(0, 80), spec: x, edge_cases: [], after: [], state: "waiting", added: "final review" }));
      save(); event({ event: "final-gaps", added: st.todos.length - n });
    }
    st.phase = "done"; st.current = null;
  } catch (e) {
    st.phase = e instanceof Deadline ? "out of time" : "stopped";
    st.error = e instanceof Deadline ? "the time limit was reached" : String(e.message || e).slice(0, 500);
    event({ event: "stopped", why: st.error });
  }
  st.ended = new Date(now()).toISOString();
  save();
  return st;

  /** One step: tries until the harness's check passes, then the judge; a revision that fails goes back to the last good state. */
  async function stepLoop(name, t, attempt, review) {
    let issues = [], last = null, good = null;
    for (let round = 0; round <= o.reviews; round++) {
      let r = null, why = "";
      for (let tr = 0; tr < o.tries && !r; tr++) {
        const x = await attempt(issues, why);
        if (x.ok) r = x; else why = x.why;
      }
      if (!r) {
        if (!good) throw new Error(`${name}: ${why}`);
        restoreAll(good); event({ event: "revision-undone", phase: name, todo: t.id, why }); break;
      }
      last = r; good = snap(`${t.id}-${name}-ok`);
      if (round === o.reviews || !review) break;
      const v = await review(r);
      if (v.verdict === "ok") break;
      issues = v.issues;
    }
    return last;
  }

  function restoreAll(from) {
    restore(from, dir, changes(from, dir).map((c) => c.rel).filter((rel) => !rel.startsWith(".agentbox/")));
  }

  async function todo(t) {
    if (!existsSync(join(bdir, "snap", "start"))) snap("start");
    const t0 = now();
    try {
      // RED: tests only, and they must fail
      step("red", t);
      const s0 = snap(`${t.id}-0`);
      const red = await stepLoop("red", t, async (issues, why) => {
        await run(P.red(st.plan, t, issues, why), "red", t);
        const ch = changes(s0, dir).filter((c) => !c.rel.startsWith(".agentbox/"));
        const code = ch.filter((c) => !isTest(c.rel));
        if (code.length) restore(s0, dir, code.map((c) => c.rel));
        const undone = code.length ? ` (Your changes to ${code.map((c) => c.rel).join(", ")} were undone: tests only in this step.)` : "";
        if (!ch.some((c) => isTest(c.rel))) return { ok: false, why: "No test file was added or changed. Write the tests in test files." + undone };
        const r = tests();
        if (r.pass) return { ok: false, why: "The tests pass without the implementation, so they do not test the new behaviour. Make them check it." + undone };
        return { ok: true, out: r.out };
      }, (r) => judge("red", JUDGE.red(st.plan, t, diffText(s0, dir, 8000), r.out), t));
      t.red = true;
      // GREEN: code only, and the whole suite must pass
      step("green", t);
      const s1 = snap(`${t.id}-1`);
      const testsNow = listFiles(dir).filter(isTest);
      let out = red.out;
      await stepLoop("green", t, async (issues, why) => {
        await run(P.green(st.plan, t, out, issues, why), "green", t);
        const touched = changes(s1, dir).filter((c) => isTest(c.rel) && testsNow.includes(c.rel));
        if (touched.length) restore(s1, dir, touched.map((c) => c.rel));
        const r = tests();
        if (r.pass) {
          const deps = o.reuse ? newDependencies(s1, dir).filter((d) => !chosen(st.reuse, d)) : [];   // no REUSE step: no decisions to hold it to
          if (deps.length) return { ok: false, why: `New dependencies not chosen in ${REUSE_FILE} with a permissive licence: ${deps.join(", ")}. Use the chosen solutions, or remove them.` };
          const broken = o.checks ? Object.entries(runChecks(dir, st.stack.checks, o.testTimeout)).filter(([c, x]) => checksBefore[c]?.pass && !x.pass) : [];
          if (broken.length) { out = broken.map(([c, x]) => `$ ${c}\n${x.out}`).join("\n\n"); return { ok: false, why: `The project's own checks passed before and fail now: ${broken.map(([c]) => c).join(", ")}. Fix the code (output above).` }; }
          return { ok: true };
        }
        out = r.out;
        return { ok: false, why: touched.length ? `Your changes to the tests (${touched.map((c) => c.rel).join(", ")}) were undone: change the code, not the tests.` : "" };
      }, () => judge("green", JUDGE.green(st.plan, t, diffText(s1, dir, 10000)), t));
      t.green = true;
      // REFACTOR: never fails the todo; a refactor that breaks the tests, touches them or that the judge finds worse is undone
      step("refactor", t);
      const s2 = snap(`${t.id}-2`);
      let issues = [];
      for (let round = 0; round < o.reviews; round++) {
        await run(P.refactor(st.plan, t, issues), "refactor", t);
        const ch = changes(s2, dir).filter((c) => !c.rel.startsWith(".agentbox/"));
        if (!ch.length) break;
        const r = tests();
        const touchedTests = ch.filter((c) => isTest(c.rel) && testsNow.includes(c.rel));
        if (!r.pass || touchedTests.length) { restoreAll(s2); event({ event: "refactor-undone", todo: t.id, why: r.pass ? "tests changed" : "tests failed" }); break; }
        const v = await judge("refactor", JUDGE.refactor(st.plan, t, diffText(s2, dir, 8000)), t);
        if (v.verdict === "ok") break;
        if (v.issues.some((x) => /^undo\b/i.test(x))) { restoreAll(s2); event({ event: "refactor-undone", todo: t.id, why: "judge" }); break; }
        snapshot(dir, s2); issues = v.issues;
      }
      t.state = "done";
      if (o.commit && existsSync(join(dir, ".git"))) {
        spawnSync("git", ["add", "-A", "--", ".", ":!.agentbox"], { cwd: dir });
        spawnSync("git", ["commit", "-q", "-m", `${t.id}: ${t.title}`], { cwd: dir });
      }
    } catch (e) {
      if (e instanceof Deadline) throw e;
      t.state = "failed"; t.why = String(e.message || e).slice(0, 300);
      // its half-done work (failing tests, broken code) would fail every later todo's check: the project goes back
      const s0 = join(bdir, "snap", `${t.id}-0`);
      if (existsSync(s0)) { restoreAll(s0); event({ event: "todo-undone", todo: t.id }); }
    }
    t.seconds = Math.round((now() - t0) / 1000);
    save(); event({ event: "todo", todo: t.id, state: t.state, why: t.why });
  }
}

class Deadline extends Error {}

// --- observability -------------------------------------------------------------------------------------------------

const MARK = { waiting: "[ ]", done: "[x]", failed: "[!]", skipped: "[-]" };

export function progress(st) {
  const lines = [`# Build progress`, ``, `Request: ${st.request.split("\n")[0].slice(0, 300)}`, `Started: ${st.started}${st.ended ? `  Ended: ${st.ended}` : ""}`,
    `Now: **${st.phase}**${st.current ? ` (todo ${st.current})` : ""}${st.error ? ` - ${st.error}` : ""}`, ``];
  if (st.plan) {
    const done = st.todos.filter((t) => t.state === "done").length;
    lines.push(`Goal: ${st.plan.goal ?? ""}`, `Tests: \`${st.plan.test_command}\``, ``, `## Todos (${done}/${st.todos.length} done)`, ``);
    for (const t of st.todos) {
      const here = t.id === st.current && !["done", "failed", "skipped"].includes(t.state);
      const steps = here ? ` <- ${st.phase}` : t.state === "done" ? " (red, green, refactor)" : "";
      lines.push(`- ${MARK[t.state] ?? "[ ]"} ${t.id} ${t.title}${t.after?.length ? ` (after ${t.after.join(", ")})` : ""}${steps}${t.why ? ` - ${t.why}` : ""}${t.seconds ? ` - ${Math.round(t.seconds / 60)} min` : ""}`);
    }
  }
  if (st.judges?.length) {
    lines.push(``, `## Judges (latest last)`, ``);
    for (const j of st.judges.slice(-12)) lines.push(`- ${j.kind}${j.todo ? ` ${j.todo}` : ""}: ${j.verdict}${j.unreadable ? " (verdict unreadable, taken as ok)" : ""}${j.issues.length ? ` - ${j.issues.join("; ").slice(0, 300)}` : ""}`);
  }
  lines.push(``, `Legend: [x] done, [!] failed, [-] skipped (a todo it needs failed), [ ] waiting. Events: .agentbox/build/events.jsonl`);
  return lines.join("\n") + "\n";
}

// --- reuse and the project's own checks (2026-12-07) ----------------------------------------------------------------

/** Options from the environment (build-main.mjs, run by a bench): AGENTBOX_BUILD_OPTS (JSON), AGENTBOX_BUILD_REUSE=0 (no REUSE step). */
export function buildOpts(env = process.env) {
  let o = {};
  try { o = JSON.parse(env.AGENTBOX_BUILD_OPTS || "{}"); } catch {}
  if (/^(0|off|false|no)$/i.test(env.AGENTBOX_BUILD_REUSE ?? "")) o.reuse = false;
  return o;
}

function readJson(p) { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; } }

/** What is wrong with a reuse.json: missing, no needs, a need without a search or a choice, a library without a licence. */
export function reuseProblems(r) {
  if (!r) return [`${REUSE_FILE} is missing or not valid JSON`];
  if (!Array.isArray(r.needs) || !r.needs.length) return [`${REUSE_FILE} has no needs: list each need of the request`];
  const out = [];
  for (const n of r.needs) {
    const name = String(n.need ?? "?").slice(0, 60);
    if (!Array.isArray(n.searched) || !n.searched.length) out.push(`"${name}": say what was searched (kits, online)`);
    const c = n.choice;
    if (!c || !["kit", "library", "project", "existing", "write"].includes(c.kind)) out.push(`"${name}": choice.kind must be kit, library, project, existing or write`);
    else if (c.kind === "library" && !OK_LICENCES.test(String(c.license ?? ""))) out.push(`"${name}": library ${c.name} needs a permissive licence (package_info), not "${c.license ?? "unknown"}"`);
    else if (c.kind === "write" && !String(c.why ?? "").trim()) out.push(`"${name}": say why nothing existing fits`);
  }
  return out;
}

const depNames = (dir) => {
  const names = new Set();
  const pkg = readJson(join(dir, "package.json")) || {};
  for (const k of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) names.add(k.toLowerCase());
  for (const f of ["requirements.txt", "requirements-dev.txt"]) {
    let t = ""; try { t = readFileSync(join(dir, f), "utf8"); } catch {}
    for (const l of t.split("\n")) { const m = l.trim().match(/^([A-Za-z0-9_.\-]+)/); if (m && !l.trim().startsWith("#") && !l.trim().startsWith("-")) names.add(m[1].toLowerCase()); }
  }
  let py = ""; try { py = readFileSync(join(dir, "pyproject.toml"), "utf8"); } catch {}
  const block = py.match(/dependencies\s*=\s*\[([\s\S]*?)\]/g) || [];
  for (const b of block) for (const m of b.matchAll(/["']([A-Za-z0-9_.\-]+)/g)) names.add(m[1].toLowerCase());
  return names;
};

/** Dependencies in the project now that the snapshot did not have. */
export function newDependencies(snapDir, dir) {
  const before = depNames(snapDir);
  return [...depNames(dir)].filter((d) => !before.has(d));
}

const norm = (x) => String(x ?? "").toLowerCase().replace(/[_.]/g, "-");
/** A dependency the reuse step chose (as a library or project) with a permissive licence. */
export function chosen(reuse, dep) {
  return (reuse?.needs ?? []).some((n) => ["library", "project"].includes(n.choice?.kind) && OK_LICENCES.test(String(n.choice.license ?? "")) &&
    norm(n.choice.name).split(/[\s,/]+/).concat(norm(n.choice.how).match(/[a-z0-9@\-]+/g) ?? []).includes(norm(dep)));
}

/** The project's own checks (lint, types: lib/stack.mjs), each run once; a tool that is not installed is left out. */
export function runChecks(dir, cmds = [], timeout = 600) {
  const out = {};
  for (const c of cmds ?? []) {
    const r = spawnSync("/bin/sh", ["-c", c], { cwd: dir, encoding: "utf8", timeout: timeout * 1000, maxBuffer: 16 << 20 });
    if (r.status === 127 || /command not found|not installed|could not determine executable/i.test(r.stderr || "")) continue;
    out[c] = { pass: r.status === 0, out: ((r.stdout || "") + (r.stderr || "")).slice(-4000) };
  }
  return out;
}
