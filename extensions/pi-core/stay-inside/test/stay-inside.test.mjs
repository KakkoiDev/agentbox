import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { options, searchRoots, blocked, installStayInside } from "../stay-inside.mjs";

const ws = mkdtempSync(join(tmpdir(), "si-")); mkdirSync(join(ws, "budget"));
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
