import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { add, next, cancel, requeue, listing, locked, load } from "../lib/queue.mjs";
import { tempDir } from "./temp-dir.mjs";

const q0 = () => ({ next: 1, entries: [] });
const t = (q, after = []) => add(q, { dir: "/p", request: `task ${q.next}`, after });

test("runs in order, one at a time; a child waits for its parent", () => {
  const q = q0();
  const a = t(q), b = t(q, [1]), c = t(q);
  assert.equal(next(q).id, 1);
  a.state = "running";
  assert.equal(next(q).id, 3, "b waits for a; c has no parent");
  a.state = "done";
  assert.equal(next(q).id, 2);
});

test("a failed task: the next one starts, its children and grandchildren are skipped", () => {
  const q = q0();
  const a = t(q); t(q, [1]); t(q, [2]); t(q);
  a.state = "failed";
  assert.equal(next(q).id, 4);
  assert.deepEqual(q.entries.map((e) => e.state), ["failed", "skipped", "skipped", "waiting"]);
  assert.match(q.entries[1].why, /needs #1, which failed/);
  assert.match(q.entries[2].why, /needs #2, which skipped/);
});

test("a child of two parents needs both done", () => {
  const q = q0();
  const a = t(q), b = t(q); t(q, [1, 2]);
  a.state = "done"; b.state = "running";
  assert.equal(next(q), null);
  b.state = "done";
  assert.equal(next(q).id, 3);
});

test("--after must name tasks in the queue", () => {
  assert.throws(() => t(q0(), [7]), /not in the queue: 7/);
});

test("cancel: only waiting tasks, and their children are then skipped", () => {
  const q = q0();
  t(q); t(q, [1]);
  q.entries[0].state = "running";
  assert.match(cancel(q, 1), /only a waiting task/);
  q.entries[0].state = "waiting";
  assert.match(cancel(q, 1), /cancelled/);
  assert.equal(next(q), null);
  assert.equal(q.entries[1].state, "skipped");
});

test("a stopped worker's running task waits again", () => {
  const q = q0();
  t(q).state = "running";
  requeue(q);
  assert.equal(q.entries[0].state, "waiting");
});

test("the listing shows what runs, what waits and on what", () => {
  const q = q0();
  t(q).state = "running"; t(q, [1]); t(q);
  q.entries[2].state = "failed"; q.entries[2].why = "red: no test file";
  const s = listing(q, { worker: 42, progress: () => "todo 2/5: green" });
  assert.match(s, /worker: running \(pid 42\)/);
  assert.match(s, /RUNNING #1 task 1[\s\S]*todo 2\/5: green/);
  assert.match(s, /WAITING #2 task 2 {2}\(after #1\)/);
  assert.match(s, /FAILED +#3 task 3 - red: no test file/);
});

test("locked changes are saved", () => {
  const f = join(tempDir("abq-"), "queue.json");
  locked(f, (q) => t(q));
  locked(f, (q) => t(q, [1]));
  assert.deepEqual(load(f).entries.map((e) => [e.id, e.after]), [[1, []], [2, [1]]]);
});
