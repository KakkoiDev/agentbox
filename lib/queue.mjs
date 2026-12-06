// agentbox queue: build tasks run one after another (one model on the GPU at a time), like agentbench's bench queue.
// Asked for on 2026-12-06: "add a queue functionality like for the agent bench, to queue tasks. Add a dependency tag too.
// If task fails move to the next, skip tasks whose parent failed."
//
//   agentbox queue add "REQUEST" [--after 3,4] [-m MODEL] [-t LEVEL]   in the project folder; the worker starts by itself
//   agentbox queue                                                     what runs, what waits (and on what), what ended
//   agentbox queue cancel ID | agentbox queue stop | agentbox queue start
//
// The queue file holds entries {id, dir, request, model, thinking, after: [ids], state, ...}; states: waiting, running,
// done, failed, skipped (a task it needs did not finish: failed, skipped or cancelled), cancelled.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, statSync } from "node:fs";
import { dirname } from "node:path";

export const ENDED = new Set(["done", "failed", "skipped", "cancelled"]);
const BAD = new Set(["failed", "skipped", "cancelled"]);

export function load(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return { next: 1, entries: [] }; }
}

export function save(file, q) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file + ".tmp", JSON.stringify(q, null, 1));
  renameSync(file + ".tmp", file);
}

/** Hold the queue file for one change (a lock folder; a lock older than a minute is from a dead process). */
export function locked(file, change) {
  const lock = file + ".lock";
  for (let i = 0; ; i++) {
    try { mkdirSync(lock); break; } catch {
      try { if (Date.now() - statSync(lock).mtimeMs > 60000) rmSync(lock, { recursive: true, force: true }); } catch {}
      if (i > 600) throw new Error(`the queue is locked (${lock})`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
  try { const q = load(file); const r = change(q); save(file, q); return r; } finally { rmSync(lock, { recursive: true, force: true }); }
}

export function add(q, { dir, request, model, thinking, after = [] }, now = new Date()) {
  const ids = new Set(q.entries.map((e) => e.id));
  const unknown = after.filter((a) => !ids.has(a));
  if (unknown.length) throw new Error(`--after names tasks that are not in the queue: ${unknown.join(", ")}`);
  const e = { id: q.next++, dir, request, model: model ?? null, thinking: thinking ?? null, after, state: "waiting", added: now.toISOString() };
  q.entries.push(e);
  return e;
}

/**
 * The next entry to run, after marking as skipped every waiting entry whose parent did not finish (repeated, so a
 * skip reaches the grandchildren). Waiting entries whose parents are still waiting or running wait their turn.
 */
export function next(q, now = new Date()) {
  const by = new Map(q.entries.map((e) => [e.id, e]));
  for (let changed = true; changed;) {
    changed = false;
    for (const e of q.entries) {
      if (e.state !== "waiting") continue;
      const bad = e.after.find((a) => BAD.has(by.get(a)?.state));
      if (bad !== undefined) { Object.assign(e, { state: "skipped", why: `needs #${bad}, which ${by.get(bad).state === "done" ? "" : by.get(bad).state}`.trim(), ended: now.toISOString() }); changed = true; }
    }
  }
  return q.entries.find((e) => e.state === "waiting" && e.after.every((a) => by.get(a)?.state === "done")) ?? null;
}

export function cancel(q, id) {
  const e = q.entries.find((x) => x.id === id);
  if (!e) return `no task #${id}`;
  if (e.state !== "waiting") return `#${id} is ${e.state}: only a waiting task can be cancelled (agentbox queue stop stops the running one)`;
  e.state = "cancelled";
  return `#${id} cancelled (the tasks that need it will be skipped)`;
}

/** A stopped worker: the running entry waits again (its build goes on where it was: the build keeps its state). */
export function requeue(q) {
  for (const e of q.entries) if (e.state === "running") Object.assign(e, { state: "waiting", note: "stopped " + new Date().toISOString() });
}

export function listing(q, { worker, progress = () => null } = {}) {
  const out = [`worker: ${worker ? `running (pid ${worker})` : "not running"}`];
  const by = new Map(q.entries.map((e) => [e.id, e]));
  for (const e of q.entries.filter((x) => x.state === "running")) {
    out.push(`RUNNING #${e.id} ${e.request.split("\n")[0].slice(0, 80)}  (${e.dir})`);
    const p = progress(e);
    if (p) out.push("  " + p);
  }
  for (const e of q.entries.filter((x) => x.state === "waiting")) {
    const on = e.after.filter((a) => by.get(a)?.state !== "done");
    out.push(`WAITING #${e.id} ${e.request.split("\n")[0].slice(0, 80)}${on.length ? `  (after ${on.map((a) => "#" + a).join(", ")})` : ""}  (${e.dir})`);
  }
  for (const e of q.entries.filter((x) => ENDED.has(x.state)).slice(-8)) out.push(`${e.state.toUpperCase().padEnd(9)} #${e.id} ${e.request.split("\n")[0].slice(0, 70)}${e.why ? ` - ${e.why}` : ""}`);
  return out.join("\n");
}
