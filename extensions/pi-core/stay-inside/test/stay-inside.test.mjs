import { rmSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { options, searchRoots, blocked, installStayInside } from "../stay-inside.mjs";
// temp folders removed when the tests exit (they piled up in /tmp: agentbox test/temp-dir.mjs)
const tmpMade = [];
process.on("exit", () => { for (const d of tmpMade) try { rmSync(d, { recursive: true, force: true }); } catch {} });
const tempDir = (prefix) => { const d = mkdtempSync(join(tmpdir(), prefix)); tmpMade.push(d); return d; };

const ws = tempDir("si-"); mkdirSync(join(ws, "budget"));
const opts = options({ HOME: ws }, ws);
const bash = command => blocked({ toolName: "bash", input: { command } }, opts);

test("whole-disk and outside searches are refused (the commands Flint ran)", () => {
  for (const c of ["find / -maxdepth 6 -type d -name budget", "find / -name '*.xlsx' 2>/dev/null | head",
    `ls -laR ${ws}/.. | head`, "grep -rl DROPBOX_CAL_URL /", "grep -rn CurrencyMismatch /Users", "mdfind budget",
    "locate january.csv", "cd x && find /private/tmp -name '*.csv'", "rg -l token /etc", "du -sh /Users/*"])
    assert.ok(bash(c).length, c);
});

test("searches in the folder, single-file reads and ordinary commands pass", () => {
  for (const c of ["find . -name '*.csv'", "find budget -type f", `find ${ws} -type f`, "find ~ -name x", "grep -rn total budget",
    "grep -n total /etc/hosts", "ls -la /", "ls -R", "cat /etc/hosts", "python3 -c 'print(1)'", "rg total", "find -name x",
    "python3 /skills/search/search.py 'q'", "echo 'find / is bad'"])
    assert.deepEqual(bash(c), [], c);
});

test("pi's own find/grep tools with an outside path are refused", () => {
  assert.ok(blocked({ toolName: "find", input: { path: "/", pattern: "*.csv" } }, opts).length);
  assert.deepEqual(blocked({ toolName: "grep", input: { path: "budget", pattern: "x" } }, opts), []);
});

test("extra roots and off", () => {
  const o = options({ HOME: ws, PI_STAY_INSIDE_ROOTS: "/usr/share" }, ws);
  assert.deepEqual(blocked({ toolName: "bash", input: { command: "find /usr/share -name x" } }, o), []);
  assert.equal(options({ PI_STAY_INSIDE: "off" }, ws), null);
});

test("roots of a find with several folders", () => assert.deepEqual(searchRoots("find a b -name x"), ["a", "b"]));

test("the hook blocks with the note", () => {
  const h = {};
  installStayInside({ on: (n, f) => (h[n] = f) }, opts);
  const r = h.tool_call({ toolName: "bash", input: { command: "find / -name x" } });
  assert.equal(r.block, true);
  assert.match(r.reason, /stay-inside.*answer now|give your answer now/s);
  assert.equal(h.tool_call({ toolName: "bash", input: { command: "ls" } }), undefined);
});

// 2026-12-09 (LFM2.5 on agentic-v3): it dropped "<task>/workspace" from its paths and read and wrote one folder up; the
// sandbox refused ("Operation not permitted", ENOENT) and the model concluded it had no permission and gave up. A failed
// file access outside the task's folder now says where the files are.
import { writeFileSync } from "node:fs";
import { wrongPlace } from "../stay-inside.mjs";


test("a failed access one folder up says where the task's files are", () => {
  writeFileSync(join(ws, "cache.py"), "x");
  const up = join(ws, "..");
  for (const ev of [
    { toolName: "read", input: { path: `${up}/cache.py` }, isError: true, content: [{ type: "text", text: `ENOENT: no such file or directory, access '${up}/cache.py'` }] },
    { toolName: "write", input: { path: `${up}/cache.py`, content: "y" }, isError: true, content: [{ type: "text", text: `EPERM: operation not permitted, open '${up}/cache.py'` }] },
    { toolName: "bash", input: { command: `cat > ${up}/cache.py << 'EOF'\nx\nEOF` }, isError: true, content: [{ type: "text", text: "/bin/bash: cache.py: Operation not permitted" }] },
  ]) {
    const note = wrongPlace(ev, opts);
    assert.ok(note && note.includes(ws) && note.includes(`${ws}/cache.py`), `${ev.toolName}: ${note}`);
    assert.ok(/relative/.test(note));
  }
});

test("errors inside the folder, other errors and successes get no note", () => {
  assert.equal(wrongPlace({ toolName: "read", input: { path: join(ws, "nope.py") }, isError: true, content: [{ type: "text", text: "ENOENT" }] }, opts), null);
  assert.equal(wrongPlace({ toolName: "read", input: { path: "/etc/hosts" }, isError: false, content: [] }, opts), null);
  assert.equal(wrongPlace({ toolName: "bash", input: { command: "python3 -m unittest" }, isError: true, content: [{ type: "text", text: "FAILED (failures=1)" }] }, opts), null);
});

test("the note is added to the tool's result", () => {
  const handlers = {};
  installStayInside({ on: (n, f) => { handlers[n] = f; } }, opts);
  const r = handlers.tool_result({ toolName: "read", input: { path: "/elsewhere/cache.py" }, isError: true, content: [{ type: "text", text: "ENOENT: no such file" }] });
  assert.equal(r.content[0].text, "ENOENT: no such file");
  assert.ok(r.content.at(-1).text.includes(ws));
});
