import { rmSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { installSmallTools, options, TOOL_NAMES, prepare } from "../small-tools.mjs";
// temp folders removed when the tests exit (they piled up in /tmp: agentbox test/temp-dir.mjs)
const tmpMade = [];
process.on("exit", () => { for (const d of tmpMade) try { rmSync(d, { recursive: true, force: true }); } catch {} });
const tempDir = (prefix) => { const d = mkdtempSync(join(tmpdir(), prefix)); tmpMade.push(d); return d; };

const LT = join(tempDir("lt-bin-"), "lt");
execFileSync("go", ["build", "-o", LT, "."], { cwd: new URL("../../../../tools/lt/", import.meta.url).pathname });

function fakePi() {
  const handlers = {}, tools = {}; let active = ["read", "bash", "edit", "write"];
  return {
    tools, get active() { return active; },
    on: (e, h) => { (handlers[e] ||= []).push(h); },
    registerTool: t => { tools[t.name] = t; },
    getActiveTools: () => active, setActiveTools: a => { active = a; },
    fire: (e, ev, ctx) => (handlers[e] || []).map(h => h(ev, ctx)).find(r => r !== undefined),
  };
}
const ctx = (model, cwd = "/w") => ({ model: { id: model }, cwd });

test("LFM gets the line-number tools plus bash in place of read, edit and write", () => {
  const pi = fakePi(); installSmallTools(pi, options({ AGENTBOX_LT: LT }));
  pi.fire("before_agent_start", { systemPrompt: "x" }, ctx("lfm2.5:8b-a1b"));
  assert.deepEqual([...pi.active].sort(), [...TOOL_NAMES, "bash"].sort());
});

test("other models keep their tools; off turns it off; a missing lt binary leaves pi's tools", () => {
  for (const [model, env] of [["gpt-oss:20b", { AGENTBOX_LT: LT }], ["lfm2.5:8b-a1b", { AGENTBOX_LT: LT, AGENTBOX_SMALL_TOOLS: "off" }],
                              ["lfm2.5:8b-a1b", { AGENTBOX_LT: "/nope/lt" }]]) {
    const pi = fakePi(); installSmallTools(pi, options(env));
    pi.fire("before_agent_start", { systemPrompt: "x" }, ctx(model));
    assert.deepEqual(pi.active, ["read", "bash", "edit", "write"], `${model} ${JSON.stringify(env)}`);
  }
  const pi = fakePi(); installSmallTools(pi, options({ AGENTBOX_LT: LT, AGENTBOX_SMALL_TOOLS: "on" }));
  pi.fire("before_agent_start", { systemPrompt: "x" }, ctx("gpt-oss:20b"));
  assert.ok(pi.active.includes("replace_lines"));
});

test("the tools run lt in the task folder: view, replace by line number, syntax report", async () => {
  const dir = tempDir("st-");
  writeFileSync(join(dir, "a.py"), "def f():\n    return 1\n");
  const pi = fakePi(); installSmallTools(pi, options({ AGENTBOX_LT: LT }));
  const call = (name, args) => pi.tools[name].execute("id", args, undefined, undefined, { cwd: dir });
  const v = await call("view_file", { path: "a.py" });
  assert.match(v.content[0].text, /2\| {5}return 1/);   // "| " then the 4-space indent
  const r = await call("replace_lines", { path: join(dir, "a.py"), start: 2, end: 2, new_text: "    return 2" });
  assert.equal(readFileSync(join(dir, "a.py"), "utf8"), "def f():\n    return 2\n");
  assert.match(r.content[0].text, /replaced lines 2-2/);
  await call("create_file", { path: "pkg/b.py", content: "x = (\n" });
  assert.ok(existsSync(join(dir, "pkg/b.py")));
  const bad = await call("replace_lines", { path: "a.py", start: 5, end: 9, new_text: "" });
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /has 2 lines/);
  const out = await call("view_file", { path: "../etc/passwd" });
  assert.equal(out.isError, true);
});

test("forgiving arguments: file_path/file for path, numbers as strings, text/content for new_text", () => {
  assert.deepEqual(prepare("replace_lines", { file_path: "a.py", start: "3", end: "4", text: "x" }),
    { path: "a.py", start: 3, end: 4, new_text: "x" });
  assert.deepEqual(prepare("insert_lines", { file: "a.py", after_line: "0", content: "x" }), { path: "a.py", after: 0, new_text: "x" });
  assert.deepEqual(prepare("view_file", { path: "a.py", start_line: 1, end_line: "9" }), { path: "a.py", start: 1, end: 9 });
});

// #99: 13 LFM commands failed with "Operation not permitted" or "No such file" after it cd'd out of the task folder (to
// the folder above it); the error never said where the task folder is.
test("a failed bash command that cd'd out of the task folder is told where the task folder is", () => {
  const pi = fakePi(); installSmallTools(pi, options({ AGENTBOX_LT: LT }));
  pi.fire("before_agent_start", {}, ctx("lfm2.5:8b-a1b", "/r/task/workspace"));
  const ev = cmd => ({ toolName: "bash", isError: true, input: { command: cmd }, content: [{ type: "text", text: "PermissionError" }] });
  const r = pi.fire("tool_result", ev("cd /r/task && python3 -c 'import cache'"), ctx("lfm2.5:8b-a1b", "/r/task/workspace"));
  assert.match(r.content.at(-1).text, /task folder is \/r\/task\/workspace/);
  // ladder-3m lru-cache: the cd on its own line of a multi-line command
  const r2 = pi.fire("tool_result", ev("pwd\nls -la\ncd /r/task\ncat > lru.py << 'EOF'\nx\nEOF"), ctx("lfm2.5:8b-a1b", "/r/task/workspace"));
  assert.match(r2.content.at(-1).text, /task folder is \/r\/task\/workspace/);
  // inside the folder, a relative cd, or a command that worked: nothing added
  assert.equal(pi.fire("tool_result", ev("cd /r/task/workspace/pkg && ls"), ctx("lfm2.5:8b-a1b", "/r/task/workspace")), undefined);
  assert.equal(pi.fire("tool_result", ev("cd pkg && ls"), ctx("lfm2.5:8b-a1b", "/r/task/workspace")), undefined);
  assert.equal(pi.fire("tool_result", { ...ev("cd /r && ls"), isError: false }, ctx("lfm2.5:8b-a1b", "/r/task/workspace")), undefined);
  // models without the small tools: nothing added
  const other = fakePi(); installSmallTools(other, options({ AGENTBOX_LT: LT }));
  other.fire("before_agent_start", {}, ctx("gpt-oss:20b", "/r/task/workspace"));
  assert.equal(other.fire("tool_result", ev("cd /r && ls"), ctx("gpt-oss:20b", "/r/task/workspace")), undefined);
});

test("with AGENTBOX_CARDS=1 every line tool takes hypothesis, expect and learned, none required", () => {
  const pi = fakePi(); installSmallTools(pi, options({ AGENTBOX_LT: LT, AGENTBOX_CARDS: "1" }));
  for (const name of TOOL_NAMES) {
    const p = pi.tools[name].parameters;
    assert.ok(p.properties.hypothesis && p.properties.expect && p.properties.learned, name);
    assert.ok(!(p.required ?? []).some(r => ["hypothesis", "expect", "learned"].includes(r)), name);
  }
  const plain = fakePi(); installSmallTools(plain, options({ AGENTBOX_LT: LT }));
  assert.equal(plain.tools.view_file.parameters.properties.hypothesis, undefined);
});

test("other parts' tools stay active (step-cards' plan)", () => {
  const pi = fakePi(); pi.setActiveTools(["read", "bash", "edit", "write", "plan"]); installSmallTools(pi, options({ AGENTBOX_LT: LT }));
  pi.fire("before_agent_start", { systemPrompt: "x" }, ctx("lfm2.5:8b-a1b"));
  assert.ok(pi.active.includes("plan") && !pi.active.includes("read"));
});

test("cards-9 run: a cd to a folder above the task folder (or a cut-off prefix of it) goes to the task folder", () => {
  const pi = fakePi(); installSmallTools(pi, options({ AGENTBOX_LT: LT }));
  pi.fire("before_agent_start", { systemPrompt: "x" }, ctx("lfm2.5:8b-a1b", "/r/run-2/fix/workspace"));
  for (const [cmd, want] of [
    ["cd /r/run- && python3 -m unittest", "cd /r/run-2/fix/workspace && python3 -m unittest"],
    ["cd /r/run-2 && python3 -m unittest", "cd /r/run-2/fix/workspace && python3 -m unittest"],
    ["pwd\ncd /r/run-2/fix\nls", "pwd\ncd /r/run-2/fix/workspace\nls"],
    ["cd /r/run-2/fix/workspace && ls", "cd /r/run-2/fix/workspace && ls"],
    ["cd /etc && ls", "cd /etc && ls"],
    ["cd sub && ls", "cd sub && ls"]]) {
    const ev = { toolName: "bash", input: { command: cmd } };
    pi.fire("tool_call", ev, ctx("lfm2.5:8b-a1b", "/r/run-2/fix/workspace"));
    assert.equal(ev.input.command, want, cmd);
  }
});

test("ladder-2m step-5 (slug-two-files): replace_lines without start finds it from new_text's first line", () => {
  const dir = tempDir("st-");
  writeFileSync(join(dir, "util.py"), 'def slugify(title):\n    """doc"""\n    keep = 1\n    return keep\n');
  const p = prepare("replace_lines", { path: "util.py", end: 4, new_text: 'def slugify(title):\n    """doc"""\n    keep = 2\n    return keep' }, dir);
  assert.equal(p.start, 1);
  const q = prepare("replace_lines", { path: "util.py", end: 4, new_text: "    keep = 1\n    return keep + 1" }, dir);
  assert.equal(q.start, 3);
  assert.equal(prepare("replace_lines", { path: "util.py", end: 4, new_text: "nothing like it" }, dir).start, undefined);
});

test("step mode (slug-two-files: 12 writes broke the docstring): an edit that would break a file that compiles is not written", async () => {
  const dir = tempDir("st-");
  const good = 'def slugify(title):\n    """Lowercase words: "Hello  World!" -> "hello-world"."""\n    return title\n';
  writeFileSync(join(dir, "util.py"), good);
  const pi = fakePi(); installSmallTools(pi, options({ AGENTBOX_LT: LT, AGENTBOX_CARDS: "step" }));
  const call = (name, args) => pi.tools[name].execute("id", args, undefined, undefined, { cwd: dir });
  const r = await call("create_file", { path: "util.py", content: 'def slugify(title):\n    """Lowercase words: \\"Hello  World!" -> "hello-world"."""\n    return "-".join(title.split(\n' });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /NOT written: util\.py would not compile/);
  assert.match(r.content[0].text, /line 3/);
  assert.match(r.content[0].text, /Change only the lines that need it/);
  assert.equal(readFileSync(join(dir, "util.py"), "utf8"), good);
  const ok = await call("replace_lines", { path: "util.py", start: 3, end: 3, new_text: '    return "-".join(title.split())' });
  assert.notEqual(ok.isError, true);
  assert.match(readFileSync(join(dir, "util.py"), "utf8"), /join\(title\.split\(\)\)/);
});

test("step mode: after an edit the tests run, and their result comes with the edit's", async () => {
  const dir = tempDir("st-");
  writeFileSync(join(dir, "calc.py"), "def add(a, b):\n    return a - b\n");
  writeFileSync(join(dir, "test_calc.py"), "import unittest\nfrom calc import add\n\nclass T(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n");
  const pi = fakePi(); installSmallTools(pi, options({ AGENTBOX_LT: LT, AGENTBOX_CARDS: "step" }));
  const r = await pi.tools.replace_lines.execute("id", { path: "calc.py", start: 2, end: 2, new_text: "    return a + b" }, undefined, undefined, { cwd: dir });
  assert.match(r.content[0].text, /replaced lines 2-2/);
  assert.match(r.content[0].text, /Tests after this edit \(run by the harness\):[\s\S]*Ran 1 test[\s\S]*OK/);
  const off = fakePi(); installSmallTools(off, options({ AGENTBOX_LT: LT }));
  const r2 = await off.tools.replace_lines.execute("id", { path: "calc.py", start: 2, end: 2, new_text: "    return a - b" }, undefined, undefined, { cwd: dir });
  assert.doesNotMatch(r2.content[0].text, /Tests after this edit/);
});
