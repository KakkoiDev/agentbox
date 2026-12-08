// agentbox build / agentbox queue: the command-line side of lib/build.mjs and lib/queue.mjs.
// Each step of a build is one `agentbox -p` run in the project folder: the same sandbox, model set-up and harness parts
// as any agentbox run, plus codex-compaction; judges get read-only tools. Every step's pi session is kept in
// .agentbox/build/sessions (with PROGRESS.md and events.jsonl: what a person or another AI reads to follow the build).
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { createTrace, traceMode } from "./trace.mjs";
import { existsSync, readFileSync, writeFileSync, openSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { build, buildOpts } from "./build.mjs";
import * as Q from "./queue.mjs";

export const BUILD_HELP = `agentbox build: a feature built step by step by the model, with a judge after every step

  agentbox build "REQUEST" [-m MODEL] [-t LEVEL] [--hours N] [--reviews N] [--commit] [--no-reuse]
  agentbox build -f FILE              the request from a file (a spec)
  agentbox build status [DIR]         where a build is: plan, todos, the judges' verdicts (PROGRESS.md)
  --no-reuse                          no REUSE step (also AGENTBOX_BUILD_REUSE=0): to measure what it brings
  --plan-lines                        also print "PLAN {json}" on stderr at each step: a chat shows the todo list
                                      (Minimaton: dropbox-agent.py run, or dropbox-agent.py activity ID --watch DIR)

Steps, each a fresh session of the model: EXPLORE (how the project works: layout, test command, conventions, the code
the request touches, library docs if a web tool is on; written to .agentbox/build/context.md, which every later step reads;
a judge checks it against the code), REUSE (for each need of the request: the kits, then libraries and projects online;
a choice per need in .agentbox/build/reuse.json, judged: nothing is re-invented that already exists), PLAN (built on those
choices; a judge asks: could the plan be better?), then for each todo, in
dependency order: RED (tests only; the harness checks they fail; a judge checks they cover the spec and edge cases),
GREEN (code only, tests untouched; the harness checks every test passes, that any new dependency was chosen in REUSE with
a permissive licence, and that the project's own lint/type checks still pass; a judge checks the code's quality), REFACTOR
(behaviour kept, else undone; a judge checks it is better), and at the end a judge checks the work against the request
(gaps become todos, once). A todo that fails is undone and the todos that need it are skipped; the others go on.
The kind of project is decided by code first: NEW or on the house stack (FastAPI + htmx, no-build JS, toolz / lodash/fp,
the kits) keeps every shortcut; an existing (LEGACY) project is learned and its own practices are followed.
The model runs locally: the judges are the same model with read-only tools, in a fresh session; only searches leave the Mac.
Files: .agentbox/build/ (plan.json, PROGRESS.md, events.jsonl, sessions/, snapshots). A stopped build goes on where it was
when started again with the same request. --commit: a git commit per finished todo.

agentbox queue: builds one after another (one model on the GPU at a time)

  agentbox queue add "REQUEST" [--after 3,4] [-m MODEL] [-t LEVEL]   queue a build of this folder; the worker starts itself
  agentbox queue                      what runs (and where it is), what waits (and on what), what ended
  agentbox queue cancel ID | stop | start
A task that fails: the next one starts; tasks that need it (--after) are skipped, and theirs too.
Config "queueWaitFor": a regular expression of processes to wait for before each task (another GPU queue, e.g.
"results/(pipeline|resume_benches)\\\\.py").`;

function flag(rest, name, hasValue = true) {
  const i = rest.indexOf(name);
  if (i < 0) return undefined;
  const v = hasValue ? rest[i + 1] : true;
  rest.splice(i, hasValue ? 2 : 1);
  return v;
}

/** The agent for build(): one `agentbox -p` per step, in `dir`. */
export function cliAgent({ self, dir, model, thinking, compaction, graph, web, kits, trace, buildId = randomUUID(), log = (s) => process.stderr.write(s + "\n") }) {
  return async (prompt, { phase, todo, tools, timeout }) => {
    log(`agentbox build: ${phase}${todo ? ` ${todo}` : ""} (${new Date().toLocaleTimeString()})`);
    // the code graph for every step, web search where the project is learned and planned (when installed)
    // the kits part (agentbox loads it for every session) searches locally; its online tools and web search need the network:
    // only the steps that learn, look for existing solutions and plan get it
    const net = web && /explore|reuse|plan/.test(phase);
    const extra = [...[graph, net ? web : null].filter(Boolean).flatMap((e) => ["-e", e]), ...(net ? ["--net"] : [])];
    const args = [self, ...(model ? ["-m", model] : []), ...(thinking ? ["-t", thinking] : []), "-e", compaction, ...extra,
      "--session-dir", join(dir, ".agentbox/build/sessions"), ...(tools === "read" ? ["--tools", ["read", "grep", "find", "ls", ...(graph ? ["code_explain", "code_query", "code_path"] : []), ...(kits ? ["kit_search", "kit_card"] : []),
      ...(web && /explore|reuse|plan/.test(phase) ? ["web_search", "web_fetch", ...(kits ? ["prior_art", "package_info"] : [])] : [])].join(",")] : []), "-p", prompt];
    trace?.record("build_step_start", { phase, todo, tools, timeout }, { prompt }, true);
    const started = performance.now();
    return await new Promise((ok) => {
      const child = spawn(process.execPath, args, { cwd: dir, stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, AGENTBOX_TRACE_PARENT: buildId, AGENTBOX_TRACE_PHASE: String(phase ?? ""), AGENTBOX_TRACE_TODO: String(todo ?? "") } });
      let out = "";
      child.stdout.on("data", (d) => { out += d; });
      child.stderr.on("data", () => {});
      const timer = setTimeout(() => { trace?.record("build_step_timeout", { phase, todo }, undefined, true); child.kill("SIGTERM"); }, timeout * 1000);
      child.on("error", e => {
        clearTimeout(timer); trace?.record("build_step_error", { phase, todo, code: e.code }, { message: e.message }, true); ok(out);
      });
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        trace?.record("build_step_end", { phase, todo, code, signal, duration_ms: Math.round(performance.now() - started) }, { output: out }, true);
        ok(out);
      });
    });
  };
}

export async function buildCmd(a, { self, compaction, graph, web, kits, config }) {
  const rest = [...a.rest];
  if (rest[0] === "help") return console.log(BUILD_HELP);
  if (rest[0] === "status") {
    const p = join(rest[1] ?? process.cwd(), ".agentbox/build/PROGRESS.md");
    return console.log(existsSync(p) ? readFileSync(p, "utf8") : `no build here (${p})`);
  }
  const hours = Number(flag(rest, "--hours") ?? 0);
  const reviews = flag(rest, "--reviews");
  const commit = !!flag(rest, "--commit", false);
  // --no-reuse (or AGENTBOX_BUILD_REUSE=0): no REUSE step (agentbench's A/B: --harness agentbox-build-noreuse)
  const reuse = !flag(rest, "--no-reuse", false) && buildOpts().reuse !== false;
  // --plan-lines: a line "PLAN {state}" on stderr at each change, for a chat that shows the todo list (Minimaton's
  // dropbox-agent.py run shows it under the request; or: dropbox-agent.py ... activity ID --watch DIR)
  const planLines = !!flag(rest, "--plan-lines", false) || process.env.AGENTBOX_PLAN_LINES === "1";
  const onSave = planLines ? (st) => process.stderr.write("PLAN " + JSON.stringify({ phase: st.phase, current: st.current ?? null,
    todos: st.todos.map((t) => ({ id: t.id, title: t.title, state: t.state, why: t.why })), judges: st.judges.slice(-40) }) + "\n") : undefined;
  const file = flag(rest, "-f");
  const request = file ? readFileSync(file, "utf8") : rest.join(" ").trim();
  if (!request) { console.error(BUILD_HELP); process.exit(1); }
  const model = a.model ?? config().model;
  if (!model) { console.error("agentbox build: no model: pass -m NAME or set a default with agentbox use NAME"); process.exit(1); }
  const dir = process.cwd();
  const deadline = hours ? Math.floor(Date.now() / 1000 + hours * 3600) : Number(process.env.AGENTBOX_DEADLINE || 0) || undefined;
  const buildId = randomUUID();
  let trace;
  try {
    const mode = traceMode(process.env.AGENTBOX_TRACE ?? config().trace ?? "full");
    trace = createTrace({ root: join(process.env.AGENTBOX_HOME ?? join(homedir(), ".local/share/agentbox"), "traces"), runId: buildId, source: "build", mode });
  } catch (e) { console.error("agentbox build: trace unavailable: " + e.message); }
  trace?.record("build_start", { model, thinking: a.thinking, deadline, mode: trace.mode }, { dir, request }, true);
  let st;
  try {
    st = await build({ dir, request, agent: cliAgent({ self, dir, model, thinking: a.thinking, compaction, graph, web, kits, trace, buildId }),
      opts: { deadline, commit, onSave: state => {
        trace?.record("build_state", { phase: state.phase, current: state.current, todos: state.todos.length,
          done: state.todos.filter(t => t.state === "done").length }, { todos: state.todos, judges: state.judges }, true);
        onSave?.(state);
      }, reuse, ...(reviews !== undefined ? { reviews: Number(reviews) } : {}) } });
    trace?.record("build_end", { phase: st.phase, done: st.todos.filter(t => t.state === "done").length,
      total: st.todos.length }, { error: st.error, judges: st.judges }, true);
  } catch (e) {
    trace?.record("build_error", {}, { message: e.message }, true);
    throw e;
  } finally { trace?.close(); }
  const done = st.todos.filter((t) => t.state === "done").length;
  console.log(`agentbox build: ${st.phase}; ${done}/${st.todos.length} todos done${st.error ? ` (${st.error})` : ""}. See .agentbox/build/PROGRESS.md`);
  process.exit(st.phase === "done" && done === st.todos.length ? 0 : 1);
}

// --- the queue -----------------------------------------------------------------------------------------------------

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

export async function queueCmd(a, { self, state, config }) {
  const file = join(state, "queue.json"), pidFile = join(state, "queue-worker.pid"), logDir = join(state, "queue-logs");
  const worker = () => { try { const p = Number(readFileSync(pidFile, "utf8")); return p && alive(p) ? p : null; } catch { return null; } };
  const startWorker = () => {
    if (worker()) return false;
    mkdirSync(logDir, { recursive: true });
    const out = openSync(join(logDir, "worker.log"), "a");
    spawn(process.execPath, [self, "queue", "worker"], { detached: true, stdio: ["ignore", out, out] }).unref();
    return true;
  };
  const rest = [...a.rest];
  const sub = rest.shift() ?? "list";
  if (sub === "add") {
    const after = (flag(rest, "--after") ?? "").split(",").filter(Boolean).map((x) => Number(x.replace("#", "")));
    const request = rest.join(" ").trim();
    if (!request) { console.error("agentbox queue add needs a request"); process.exit(1); }
    let e;
    try { e = Q.locked(file, (q) => Q.add(q, { dir: process.cwd(), request, model: a.model ?? null, thinking: a.thinking ?? null, after })); }
    catch (err) { console.error(`agentbox queue: ${err.message}`); process.exit(1); }
    console.log(`queued #${e.id}${after.length ? ` (after ${after.map((x) => "#" + x).join(", ")})` : ""}${startWorker() ? "; worker started" : ""}`);
    return;
  }
  if (sub === "list") {
    const progress = (e) => {
      try {
        const st = JSON.parse(readFileSync(join(e.dir, ".agentbox/build/state.json"), "utf8"));
        return `${st.phase}${st.current ? ` ${st.current}` : ""}: ${st.todos.filter((t) => t.state === "done").length}/${st.todos.length} todos done (agentbox build status ${e.dir})`;
      } catch { return null; }
    };
    return console.log(Q.listing(Q.load(file), { worker: worker(), progress }));
  }
  if (sub === "cancel") return console.log(Q.locked(file, (q) => Q.cancel(q, Number(String(rest[0]).replace("#", "")))));
  if (sub === "start") return console.log(startWorker() ? "worker started" : "worker already running");
  if (sub === "stop") {
    const p = worker();
    if (!p) return console.log("no worker running");
    process.kill(-p, "SIGTERM");
    Q.locked(file, (q) => Q.requeue(q));
    return console.log("worker stopped; the running task waits again (its build goes on where it was)");
  }
  if (sub === "worker") {
    if (worker()) return;
    writeFileSync(pidFile, String(process.pid));
    const wait = config().queueWaitFor ? new RegExp(config().queueWaitFor) : null;
    for (;;) {
      while (wait && spawnSync("ps", ["-axo", "command="], { encoding: "utf8" }).stdout.split("\n").some((l) => wait.test(l))) await new Promise((r) => setTimeout(r, 60000));
      const e = Q.locked(file, (q) => { const n = Q.next(q); if (n) Object.assign(n, { state: "running", started: new Date().toISOString() }); return n; });
      if (!e) break;
      const out = openSync(join(logDir, `task-${e.id}.log`), "a");
      const r = await new Promise((ok) => spawn(process.execPath, [self, "build", ...(e.model ? ["-m", e.model] : []), ...(e.thinking ? ["-t", e.thinking] : []), e.request],
        { cwd: e.dir, stdio: ["ignore", out, out] }).on("exit", (code) => ok(code)));
      Q.locked(file, (q) => { const x = q.entries.find((y) => y.id === e.id); if (x?.state === "running") Object.assign(x, { state: r === 0 ? "done" : "failed", ended: new Date().toISOString(), why: r === 0 ? undefined : `build ended with code ${r} (see ${join(logDir, `task-${e.id}.log`)})` }); });
    }
    return;
  }
  console.error(BUILD_HELP);
  process.exit(1);
}
