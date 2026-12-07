// agentbox build: the loop driven by a scripted fake model on a tiny Python project (no model, no GPU).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, lastJson, order, planProblems, isTest, changes, snapshot, restore, reuseProblems, newDependencies, chosen, buildOpts } from "../lib/build.mjs";
import { detect, policy } from "../lib/stack.mjs";

const REUSE = { needs: [{ need: "add numbers", searched: ["kit_search: add numbers", "prior_art: add numbers python"],
  candidates: [], choice: { kind: "write", name: "mathx.add", why: "a one-line function; no library needed" } }] };
const PLAN = (todos) => JSON.stringify({ goal: "a small math module", test_command: "python3 -m unittest -q", todos });
const T_ADD = { id: "t1", title: "add", spec: "add(a, b) returns a + b", edge_cases: ["negative numbers"], files: ["mathx.py"] };
const T_MUL = { id: "t2", title: "mul", spec: "mul(a, b) returns a * b", after: ["t1"] };
const T_NEG = { id: "t3", title: "neg", spec: "neg(a) returns -a" };

const TESTS = {
  t1: "import unittest\nfrom mathx import add\nclass T1(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n        self.assertEqual(add(-2, -3), -5)\n",
  t2: "import unittest\nfrom mathx import mul\nclass T2(unittest.TestCase):\n    def test_mul(self):\n        self.assertEqual(mul(2, 3), 6)\n",
  t3: "import unittest\nfrom mathx import neg\nclass T3(unittest.TestCase):\n    def test_neg(self):\n        self.assertEqual(neg(2), -2)\n",
};
const CODE = { t1: "def add(a, b):\n    return a + b\n", t2: "def mul(a, b):\n    return a * b\n", t3: "def neg(a):\n    return -a\n" };

function project() {
  const dir = mkdtempSync(join(tmpdir(), "agentbox-build-"));
  writeFileSync(join(dir, "mathx.py"), "");
  return dir;
}

/** A fake model: a function per phase; judges say ok unless told otherwise. Records every call. */
function fake(dir, script = {}) {
  const calls = [];
  const append = (f, s) => writeFileSync(join(dir, f), (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : "") + s);
  const base = {
    explore: () => { mkdirSync(join(dir, ".agentbox/build"), { recursive: true }); writeFileSync(join(dir, ".agentbox/build/context.md"), "# mathx\nTests: python3 -m unittest\n"); },
    reuse: () => { mkdirSync(join(dir, ".agentbox/build"), { recursive: true }); writeFileSync(join(dir, ".agentbox/build/reuse.json"), JSON.stringify(REUSE)); },
    plan: () => { mkdirSync(join(dir, ".agentbox/build"), { recursive: true }); writeFileSync(join(dir, ".agentbox/build/plan.json"), PLAN([T_ADD])); },
    red: (o) => writeFileSync(join(dir, `test_${o.todo}.py`), TESTS[o.todo]),
    green: (o) => append("mathx.py", CODE[o.todo]),
    refactor: () => {},
  };
  const agent = async (prompt, o) => {
    calls.push({ phase: o.phase, todo: o.todo, prompt });
    const f = script[o.phase] ?? base[o.phase];
    if (o.phase.startsWith("judge-")) return f ? f(o, prompt, calls) : 'Looks fine.\n{"verdict": "ok", "issues": []}';
    return (f ? f(o, prompt, calls) : undefined) ?? "done";
  };
  return { agent, calls, base };
}

test("happy path: plan, red, green, refactor; progress shows the todo done", async () => {
  const dir = project();
  const { agent, calls } = fake(dir);
  const st = await build({ dir, request: "add numbers", agent });
  assert.equal(st.phase, "done");
  assert.deepEqual(st.todos.map((t) => t.state), ["done"]);
  assert.deepEqual(calls.map((c) => c.phase), ["explore", "judge-explore", "reuse", "judge-reuse", "plan", "judge-plan", "red", "judge-red", "green", "judge-green", "refactor", "judge-final"]);
  const md = readFileSync(join(dir, ".agentbox/build/PROGRESS.md"), "utf8");
  assert.match(md, /\[x\] t1 add/);
  assert.match(md, /Now: \*\*done\*\*/);
  assert.ok(readFileSync(join(dir, ".agentbox/build/events.jsonl"), "utf8").includes('"event":"judge"'));
});

test("red: code written in the test step is undone, and tests that pass are refused", async () => {
  const dir = project();
  let n = 0;
  const { agent, calls } = fake(dir, {
    red: (o) => {
      n++;
      writeFileSync(join(dir, "test_t1.py"), TESTS.t1);
      if (n === 1) writeFileSync(join(dir, "mathx.py"), CODE.t1);   // cheats: implements during red
    },
  });
  const st = await build({ dir, request: "add", agent, opts: { finalReview: false } });
  assert.equal(st.todos[0].state, "done");
  // the code was put back, so the tests failed as they must: red passed on the first try and green wrote the code
  assert.equal(calls.filter((c) => c.phase === "red").length, 1);
  assert.equal(calls.filter((c) => c.phase === "green").length, 1);
  assert.ok(readFileSync(join(dir, ".agentbox/build/snap/t1-1/mathx.py"), "utf8") === "", "after red, the code is as it was");
});

test("green: changes to the tests are put back and the step tries again", async () => {
  const dir = project();
  let n = 0;
  const { agent, calls } = fake(dir, {
    green: () => {
      n++;
      if (n === 1) writeFileSync(join(dir, "test_t1.py"), "import unittest\n");   // deletes the tests to go green
      else writeFileSync(join(dir, "mathx.py"), CODE.t1);
    },
  });
  const st = await build({ dir, request: "add", agent, opts: { finalReview: false } });
  assert.equal(st.todos[0].state, "done");
  assert.equal(readFileSync(join(dir, "test_t1.py"), "utf8"), TESTS.t1);
  assert.match(calls.filter((c) => c.phase === "green")[1].prompt, /change the code, not the tests/);
});

test("a failed todo skips the todos that need it; the others are built", async () => {
  const dir = project();
  const { agent } = fake(dir, {
    explore: () => { mkdirSync(join(dir, ".agentbox/build"), { recursive: true }); writeFileSync(join(dir, ".agentbox/build/context.md"), "# mathx\nTests: python3 -m unittest\n"); },
    plan: () => { mkdirSync(join(dir, ".agentbox/build"), { recursive: true }); writeFileSync(join(dir, ".agentbox/build/plan.json"), PLAN([T_ADD, T_MUL, T_NEG])); },
    green: (o) => { if (o.todo !== "t1") writeFileSync(join(dir, "mathx.py"), readFileSync(join(dir, "mathx.py"), "utf8") + CODE[o.todo]); },   // t1 never goes green
  });
  const st = await build({ dir, request: "math", agent, opts: { finalReview: false, tries: 2 } });
  assert.deepEqual(Object.fromEntries(st.todos.map((t) => [t.id, t.state])), { t1: "failed", t2: "skipped", t3: "done" });
  assert.match(st.todos[1].why, /needs t1/);
});

test("the plan judge's issues go back to the planner", async () => {
  const dir = project();
  let j = 0;
  const { agent, calls } = fake(dir, {
    "judge-plan": () => (++j === 1 ? '{"verdict": "revise", "issues": ["add a todo for negative numbers"]}' : '{"verdict": "ok", "issues": []}'),
  });
  await build({ dir, request: "add", agent, opts: { finalReview: false } });
  const plans = calls.filter((c) => c.phase === "plan");
  assert.equal(plans.length, 2);
  assert.match(plans[1].prompt, /add a todo for negative numbers/);
});

test("an unusable plan file is retried with what was wrong", async () => {
  const dir = project();
  let n = 0;
  const { agent, calls, base } = fake(dir, {
    explore: () => { mkdirSync(join(dir, ".agentbox/build"), { recursive: true }); writeFileSync(join(dir, ".agentbox/build/context.md"), "# mathx\nTests: python3 -m unittest\n"); },
    plan: () => { mkdirSync(join(dir, ".agentbox/build"), { recursive: true }); if (++n === 1) writeFileSync(join(dir, ".agentbox/build/plan.json"), "{not json"); else base.plan(); },
  });
  const st = await build({ dir, request: "add", agent, opts: { finalReview: false } });
  assert.equal(st.todos[0].state, "done");
  assert.match(calls.filter((c) => c.phase === "plan")[1].prompt, /not valid JSON/);
});

test("a refactor that breaks the tests is undone, and the todo stays done", async () => {
  const dir = project();
  const { agent } = fake(dir, { refactor: () => writeFileSync(join(dir, "mathx.py"), "def add(a, b):\n    return a - b\n") });
  const st = await build({ dir, request: "add", agent, opts: { finalReview: false } });
  assert.equal(st.todos[0].state, "done");
  assert.equal(readFileSync(join(dir, "mathx.py"), "utf8"), CODE.t1);
});

test("the final judge's gaps become new todos (one round)", async () => {
  const dir = project();
  let f = 0;
  const { agent, calls } = fake(dir, {
    "judge-final": () => (++f === 1 ? '{"verdict": "revise", "issues": ["neg(a) returns -a"]}' : '{"verdict": "ok"}'),
    red: (o) => writeFileSync(join(dir, `test_${o.todo}.py`), o.todo === "f1" ? TESTS.t3 : TESTS[o.todo]),
    green: (o) => writeFileSync(join(dir, "mathx.py"), readFileSync(join(dir, "mathx.py"), "utf8") + (o.todo === "f1" ? CODE.t3 : CODE[o.todo])),
  });
  const st = await build({ dir, request: "add and neg", agent });
  assert.deepEqual(st.todos.map((t) => [t.id, t.state]), [["t1", "done"], ["f1", "done"]]);
  assert.equal(calls.filter((c) => c.phase === "judge-final").length, 1);
});

test("the deadline stops the build cleanly", async () => {
  const dir = project();
  let clock = 0;
  const { agent } = fake(dir, { red: (o) => { clock += 10_000_000; writeFileSync(join(dir, "test_t1.py"), TESTS.t1); } });
  const st = await build({ dir, request: "add", agent, now: () => clock, opts: { deadline: 5000 } });
  assert.equal(st.phase, "out of time");
});

test("judges run read-only", async () => {
  const dir = project();
  const seen = [];
  const { agent } = fake(dir);
  await build({ dir, request: "add", agent: async (p, o) => { seen.push([o.phase, o.tools]); return agent(p, o); }, opts: { finalReview: false } });
  for (const [phase, tools] of seen) assert.equal(tools, phase.startsWith("judge") ? "read" : undefined, phase);
});

test("helpers: lastJson, order, planProblems, isTest", () => {
  assert.deepEqual(lastJson('<think>{"verdict":"x"}</think> ok {"a": {"b": 1}} trailing'), { a: { b: 1 } });
  assert.deepEqual(lastJson('```json\n{"verdict": "ok"}\n```'), { verdict: "ok" });
  assert.equal(lastJson("no json"), null);
  assert.deepEqual(order([{ id: "b", after: ["a"] }, { id: "a" }]).map((t) => t.id), ["a", "b"]);
  assert.equal(order([{ id: "a", after: ["b"] }, { id: "b", after: ["a"] }]), null);
  assert.match(planProblems({ todos: [{ id: "a", title: "x", spec: "y", after: ["zz"] }] }).join(" "), /test_command.*unknown todo zz/);
  for (const f of ["test_x.py", "x_test.go", "a/b.test.js", "tests/helpers.py", "FooTest.java"]) assert.ok(isTest(f), f);
  for (const f of ["x.py", "testing.go", "latest.js"]) assert.ok(!isTest(f), f);
});

test("snapshot, changes, restore", () => {
  const dir = project(), snap = mkdtempSync(join(tmpdir(), "snap-"));
  snapshot(dir, snap);
  writeFileSync(join(dir, "new.py"), "x");
  writeFileSync(join(dir, "mathx.py"), "changed");
  assert.deepEqual(changes(snap, dir).map((c) => c.how + " " + c.rel), ["changed mathx.py", "added new.py"]);
  restore(snap, dir, ["mathx.py", "new.py"]);
  assert.deepEqual(changes(snap, dir), []);
  rmSync(snap, { recursive: true });
});

test("explore: the map reaches the plan and every step; files it changes are put back; a judge can send it back", async () => {
  const dir = project();
  let rounds = 0;
  const { agent, calls, base } = fake(dir, {
    explore: (o) => { rounds++; writeFileSync(join(dir, "mathx.py"), "oops"); fake(dir).base.explore(o); },
    "judge-explore": () => rounds < 2 ? '{"verdict": "revise", "issues": ["name the test command"]}' : '{"verdict": "ok", "issues": []}',
  });
  const st = await build({ dir, request: "add numbers", agent });
  assert.equal(st.phase, "done");
  assert.equal(calls.filter((c) => c.phase === "explore").length, 2);
  assert.match(calls.filter((c) => c.phase === "explore")[1].prompt, /name the test command/);
  assert.match(calls.find((c) => c.phase === "plan").prompt, /How the project works[\s\S]*# mathx/);
  assert.match(calls.find((c) => c.phase === "red").prompt, /# mathx/);
  assert.match(calls.find((c) => c.phase === "judge-plan").prompt, /# mathx/);
  assert.match(readFileSync(join(dir, "mathx.py"), "utf8"), /def add/, "the explore step's edit was undone before green wrote the code");
  assert.ok(!readFileSync(join(dir, "mathx.py"), "utf8").includes("oops"));
});

test("explore off: straight to the plan", async () => {
  const dir = project();
  const { agent, calls } = fake(dir);
  await build({ dir, request: "add numbers", agent, opts: { explore: false, reuse: false } });
  assert.equal(calls[0].phase, "plan");
});

// --- reuse first, dependencies, the project's checks, the kind of project (2026-12-07) -------------------------------

test("reuse: a decision without a search is sent back; the decisions reach the plan and every step", async () => {
  const dir = project();
  let n = 0;
  const { agent, calls } = fake(dir, {
    reuse: () => {
      n++;
      mkdirSync(join(dir, ".agentbox/build"), { recursive: true });
      const r = n === 1 ? { needs: [{ need: "add numbers", searched: [], choice: { kind: "write", why: "small" } }] } : REUSE;
      writeFileSync(join(dir, ".agentbox/build/reuse.json"), JSON.stringify(r));
    },
  });
  const st = await build({ dir, request: "add numbers", agent, opts: { finalReview: false } });
  assert.equal(st.phase, "done");
  assert.equal(n, 2);
  assert.match(calls.filter((c) => c.phase === "reuse")[1].prompt, /say what was searched/);
  assert.match(calls.find((c) => c.phase === "plan").prompt, /Reuse decisions[\s\S]*write mathx\.add/);
  assert.match(calls.find((c) => c.phase === "green").prompt, /Reuse decisions/);
});

test("reuseProblems: a library needs a permissive licence; write needs a reason", () => {
  assert.deepEqual(reuseProblems(REUSE), []);
  assert.match(reuseProblems({ needs: [{ need: "x", searched: ["a"], choice: { kind: "library", name: "foo", license: "GPL-3.0" } }] })[0], /permissive/);
  assert.match(reuseProblems({ needs: [{ need: "x", searched: ["a"], choice: { kind: "write" } }] })[0], /why/);
  assert.match(reuseProblems(null)[0], /missing/);
});

test("green: a dependency reuse did not choose is refused; a chosen one with a permissive licence passes", async () => {
  const dir = project();
  const reuse = { needs: [{ need: "add numbers", searched: ["prior_art"], choice: { kind: "library", name: "toolz", license: "BSD-3-Clause", how: "pip install toolz" } }] };
  let n = 0;
  const { agent, calls } = fake(dir, {
    reuse: () => { mkdirSync(join(dir, ".agentbox/build"), { recursive: true }); writeFileSync(join(dir, ".agentbox/build/reuse.json"), JSON.stringify(reuse)); },
    green: (o) => {
      n++;
      writeFileSync(join(dir, "mathx.py"), CODE.t1);
      writeFileSync(join(dir, "requirements.txt"), n === 1 ? "toolz==1.2.0\nleftpad==0.1\n" : "toolz==1.2.0\n");
    },
  });
  const st = await build({ dir, request: "add numbers", agent, opts: { finalReview: false } });
  assert.equal(st.todos[0].state, "done");
  assert.equal(n, 2);
  assert.match(calls.filter((c) => c.phase === "green")[1].prompt, /leftpad/);
  assert.ok(chosen(reuse, "toolz") && !chosen(reuse, "leftpad"));
});

test("green: the project's own check that passed before must still pass", async () => {
  const dir = project();
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { lint: "! grep -q TODO mathx.py" } }));
  let n = 0;
  const { agent, calls } = fake(dir, { green: () => { n++; writeFileSync(join(dir, "mathx.py"), CODE.t1 + (n === 1 ? "# TODO tidy\n" : "")); } });
  const st = await build({ dir, request: "add numbers", agent, opts: { finalReview: false } });
  assert.equal(st.todos[0].state, "done");
  assert.equal(n, 2);
  assert.match(calls.filter((c) => c.phase === "green")[1].prompt, /npm run lint/);
});

test("newDependencies: package.json, requirements and pyproject", () => {
  const a = mkdtempSync(join(tmpdir(), "deps-a-")), b = mkdtempSync(join(tmpdir(), "deps-b-"));
  writeFileSync(join(a, "package.json"), JSON.stringify({ dependencies: { htmx: "1" } }));
  writeFileSync(join(b, "package.json"), JSON.stringify({ dependencies: { htmx: "1", "lodash": "4" } }));
  writeFileSync(join(b, "pyproject.toml"), '[project]\ndependencies = ["fastapi>=0.1", "toolz"]\n');
  assert.deepEqual(newDependencies(a, b).sort(), ["fastapi", "lodash", "toolz"]);
});

test("stack: new, house stack, legacy; the rules differ", () => {
  const empty = mkdtempSync(join(tmpdir(), "stack-new-"));
  writeFileSync(join(empty, "README.md"), "# idea\n");
  assert.equal(detect(empty).kind, "new");
  const web = mkdtempSync(join(tmpdir(), "stack-web-"));
  mkdirSync(join(web, "app/templates"), { recursive: true });
  writeFileSync(join(web, "app/main.py"), "from fastapi import FastAPI\n");
  writeFileSync(join(web, "app/templates/index.html"), '<button hx-post="/add">Add</button>');
  writeFileSync(join(web, "pyproject.toml"), '[project]\ndependencies = ["fastapi"]\n');
  const w = detect(web);
  assert.equal(w.kind, "kit"); assert.equal(w.stack, "web");
  const legacy = mkdtempSync(join(tmpdir(), "stack-legacy-"));
  writeFileSync(join(legacy, "package.json"), JSON.stringify({ dependencies: { react: "19" }, scripts: { test: "vitest", lint: "eslint ." } }));
  mkdirSync(join(legacy, "src")); writeFileSync(join(legacy, "src/App.jsx"), "export default () => null\n");
  const l = detect(legacy);
  assert.equal(l.kind, "legacy"); assert.ok(l.frameworks.includes("react")); assert.deepEqual(l.checks, ["npm run lint"]);
  assert.match(policy(l), /EXISTING PROJECT[\s\S]*Follow its practices/);
  assert.match(policy(w), /HOUSE STACK[\s\S]*htmx/);
  for (const p of [policy(l), policy(w), policy(detect(empty))]) assert.match(p, /REUSE FIRST/);
});

test("reuse off (AGENTBOX_BUILD_REUSE=0 / --no-reuse): no REUSE step, and no reuse decisions to hold a dependency to", async () => {
  const dir = project();
  const { agent, calls } = fake(dir, { green: () => { writeFileSync(join(dir, "mathx.py"), CODE.t1); writeFileSync(join(dir, "requirements.txt"), "toolz==1.2.0\n"); } });
  const st = await build({ dir, request: "add numbers", agent, opts: { finalReview: false, ...buildOpts({ AGENTBOX_BUILD_REUSE: "0" }) } });
  assert.deepEqual(calls.map((c) => c.phase), ["explore", "judge-explore", "plan", "judge-plan", "red", "judge-red", "green", "judge-green", "refactor"]);
  assert.equal(st.reuse, undefined);
  assert.equal(st.todos[0].state, "done");
  assert.doesNotMatch(calls.find((c) => c.phase === "plan").prompt, /Reuse decisions/);
});

test("buildOpts: AGENTBOX_BUILD_OPTS JSON and AGENTBOX_BUILD_REUSE", () => {
  assert.deepEqual(buildOpts({}), {});
  assert.deepEqual(buildOpts({ AGENTBOX_BUILD_REUSE: "0" }), { reuse: false });
  assert.deepEqual(buildOpts({ AGENTBOX_BUILD_REUSE: "1", AGENTBOX_BUILD_OPTS: '{"reviews": 1}' }), { reviews: 1 });
  assert.deepEqual(buildOpts({ AGENTBOX_BUILD_REUSE: "off", AGENTBOX_BUILD_OPTS: "not json" }), { reuse: false });
});
