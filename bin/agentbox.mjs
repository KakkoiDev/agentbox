#!/usr/bin/env node
// agentbox: open the pi coding agent in the current folder, inside a macOS sandbox, set up for the model you give it.
// What each model gets comes from bench results (ai-core's harness profiles, measured with agentbench).
import { defaultCodingHandoff } from "../extensions/coding-handoff/handoff.mjs";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createTrace, traceMode } from "../lib/trace.mjs";
import { traceCmd } from "../lib/trace-cli.mjs";
import { evolutionCmd } from "../lib/evolution-cli.mjs";
import {createWorkflow,planningEnabled} from "../lib/workflow.mjs";
import {createPublisher,runProcess} from "../lib/workflow-git.mjs";
import {inspectionProfile} from "../lib/workflow-inspection.mjs";
import {smallContextSettings} from "../lib/context-safety.mjs";
import { majoranaCmd, MAJORANA_HELP } from "../lib/majorana.mjs";
import { ensureMajorana } from "../lib/majorana-service.mjs";
import { openTmuxTaskView } from "../lib/delegation-tmux.mjs";
import { delegationPreferences } from "../lib/delegation-policy.mjs";
import { createDelegator, serveDelegation } from "../lib/delegation.mjs";
import { backendFor, projectState, runAppleContainer, ensureContainer } from "../lib/apple-container.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync, realpathSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connect } from "node:net";
import { createDeepSeekProxy, deepseekPeak, deepseekSpent, deepseekCap, DEEPSEEK_PORT } from "@kakkoidev/ai-core/deepseek";
import { holdsHome } from "@kakkoidev/ai-core/sandbox";
import { sessionProfile } from "../lib/sandbox.mjs";
import { grantedPaths, refusal } from "../lib/paths.mjs";
import { createBroker, serveBroker } from "../lib/github-broker.mjs";
import { ollamaModels, ollamaContext, ollamaModelInfo, piProviders, unknownModel, resolveModel } from "@kakkoidev/ai-core/providers";
import { ensureSearxng, stopSearxngIfIdle, HOST_URL as SEARXNG_HOST } from "../lib/searxng.mjs";
import { sessionDir, lastSession, thinks, chooseThinking, describe, shown } from "../lib/cli.mjs";
import { createInterface } from "node:readline/promises";
import { harnessFor, HARNESS_PROFILES } from "@kakkoidev/ai-core/harness";
import { buildCmd, queueCmd, BUILD_HELP } from "../lib/build-cli.mjs";
import { newCmd, NEW_HELP } from "../lib/new.mjs";
import { checkCmd, CHECK_HELP } from "../lib/house-checks.mjs";
import { KITS_DIR, INDEX as KITS_INDEX, search as searchKits, sync as syncKits } from "../lib/kits.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const VERSION = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8")).version;
const HOME = homedir();
const STATE = process.env.AGENTBOX_HOME || join(HOME, ".local/share/agentbox");
const CONFIG = process.env.AGENTBOX_CONFIG || join(HOME, ".config/agentbox/config.json");
const PI_HOME = join(STATE, "pi");
const OLLAMA = process.env.OLLAMA_HOST_URL || "http://127.0.0.1:11434";
const KEY_FILE = process.env.DEEPSEEK_API_KEY_FILE || join(HOME, ".config/deepseek/api-key");
const USAGE = join(STATE, "deepseek-usage.jsonl");
const BUDGET = join(STATE, "deepseek-budget.json");
// the part names in ai-core's harness profiles, as files of this package
const PARTS = {
  "planning": join(PKG,"extensions/planning/index.ts"),
  "context-safety": join(PKG,"extensions/context-safety/index.ts"),
  "delegation": join(PKG, "extensions/delegation/index.ts"),
  "coding-handoff": join(PKG, "extensions/coding-handoff/index.ts"),
  "command-timeout": join(PKG, "extensions/command-timeout/index.ts"),
  "keep-going": join(PKG, "extensions/pi-core/keep-going/index.ts"),
  "stay-inside": join(PKG, "extensions/pi-core/stay-inside/index.ts"),
  "check-sums": join(PKG, "extensions/pi-core/check-sums/index.ts"),
  "local-model-guard": join(PKG, "extensions/pi-core/local-model-guard/index.ts"),
  "execution-budget": join(PKG, "extensions/pi-core/execution-budget/index.ts"),
  "trace": join(PKG, "extensions/pi-core/trace/index.ts"),
  "coding-boost": join(PKG, "extensions/pi-core/coding-boost/index.ts"),
  "verify": join(PKG, "extensions/pi-core/verify/index.ts"),
  "async-rewake": join(PKG, "extensions/pi-core/async-rewake/extension/index.ts"),
  "codex-compaction": join(PKG, "extensions/codex-compaction/index.ts"),
  // optional tools (2026-12-06), on with config "extensions": ["repo-graph", "web"]: a code graph of the project
  // (graphify) and web search/fetch (ddgs); both need their venv in ~/.local/share/agentbox-tools
  "repo-graph": join(PKG, "extensions/repo-graph/index.ts"),
  "web": join(PKG, "extensions/web/index.ts"),
  // 2026-12-07: pre-made solutions first (the owner's kits, then libraries online) and the rules for the kind of project
  // (new / on the house stack / legacy, decided by lib/stack.mjs). On for every model; AGENTBOX_KITS=0 turns it off.
  "kits": join(PKG, "extensions/kits/index.ts"),
  // 2026-12-07: push and pull requests on the person's own GitHub account through a broker outside the sandbox (--github)
  "github": join(PKG, "extensions/github/index.ts"),
  // 2026-12-09: line-number file tools (the lt CLI, tools/lt) in place of read/edit/write for small models (LFM); on for
  // every run, it switches tools only for those models and only when lt is installed (agentbox doctor)
  "small-tools": join(PKG, "extensions/pi-core/small-tools/index.ts"),
};

const HELP = `agentbox ${VERSION}: the pi coding agent in a macOS sandbox, set up for the model you give it

Start (in a project folder):
  agentbox                         open pi here (the first time: pick a model from a list)
  agentbox "fix the failing test"  open pi with a first message
  agentbox -p "make the tests pass"  run one task, print the answer, exit
  agentbox -c                      go on with this folder's last session (same model and thinking level)
  agentbox -r                      pick one of this folder's sessions

Options:
  -m, --model NAME          provider/id, or any part of one name: -m nvfp4, -m iq3, -m flash
  -t, --thinking LEVEL      off, minimal, low, medium, high, xhigh (default: high for a model that thinks;
                            deepseek/flash: off, high or max)
  --backend BACKEND         apple-container (default; starts on demand) or native
  --plan / --no-plan        enable planning + verification, or quick tasks/benchmarks
  --auto-git / --no-auto-git publish verified tasks (commit, private repo creation, push)
  --delegate                enable bounded disposable child agents (native parent only)
  --delegate-net            also permit research children with network access
  --no-delegate             disable saved delegation for this session
  --sandbox MODE            workspace (default: model only), net (online), or off (native only)
                            online with config "extensions": ["web"]: web_search (a private SearXNG on this Mac, started
                            when needed and reused across sessions) and web_fetch (public pages as text)
  --allow-home              allow running in your home folder itself
  --allow PATH              also read and write PATH (repeatable); --allow-read PATH: read only (repeatable); also
                            config "paths": [{"path": "...", "access": "rw"|"ro"}] and env AGENTBOX_PATHS (the same JSON)
  --github --github-owner LOGIN [--github-merge checks|never]
                            push and pull requests on LOGIN's own repositories through a broker outside the sandbox
                            (the token never enters it): tools gh_status, git_push, gh_pr_create, gh_pr_checks,
                            gh_pr_merge (merge only when every check passed, with checks; default never)
  anything else             goes to pi (pi --help lists its options)

Models:
  agentbox models           the models, with window, thinking and pictures (* = your default); also: list, ls
  agentbox models --all     also the ones config "hide" leaves out (parts of names, e.g. "hide": ["-card", "hf.co/"])
  agentbox use [NAME]       make a model your default (no NAME: pick from the list); -t LEVEL keeps a thinking level
  agentbox harness -m NAME  what a run with that model gets, and the bench result behind each part

Long work (a feature built overnight, step by step, a judge after every step):
  agentbox build "REQUEST"  plan, then test-first todos (red, green, refactor), judged; agentbox build status
  agentbox queue add "REQUEST" [--after ID]   builds one after another; agentbox queue lists them

Projects on the house stack (the kits: agentbox kits sync [--ref BRANCH] | list | search WORDS):
  agentbox new web|static|tui [DIR]  start a project from the kit's starter (--sample keeps its sample notes app)
  agentbox check [DIR]      the house stack's architecture checks: e2e coverage, pure logic modules, integer cents...

Setup and more:
  agentbox doctor           check the setup (pi, Ollama, each model's context window, DeepSeek key)
  agentbox update           install the latest agentbox
  agentbox install SOURCE   add a pi package to agentbox's own pi config
  agentbox trace [list|summary|compare|path]  inspect private local execution traces
  agentbox evolve help      controlled evolutionary research campaigns
  agentbox majorana help    set up and serve local Majorana with DSpark
  agentbox report           turn this folder's last session into an issue on agentbench (you edit it first)
  agentbox spent | proxy    DeepSeek's cost so far | serve its proxy on 127.0.0.1:${DEEPSEEK_PORT} (started for you)
  agentbox help [COMMAND]   this help, or more on one command: agentbox help use

Settings, first one found wins: the flags, then (with -c or -r) the session's model and thinking level, then your
defaults (agentbox use, or the config file), then: thinking high for a model that thinks; with no model and a terminal,
a list to pick from.

The sandbox: writes only in the current folder, agentbox's state and a private temp folder; no other reads in your
home folder (except git's config and where pi and node are installed); never ~/.ssh, ~/.aws, keychains or API keys;
network only to the model's port. Config (optional): ${CONFIG}
  {"model": "ollama/qwen3.8:27b", "thinking": "off", "extensions": ["coding-boost"], "net": false, "issues": true}
  "issues": false (or AGENTBOX_ISSUES=off) never files issues: \`agentbox report\` refuses, and bench runs made
  through this agentbox are skipped by agentbench's bench_issues.py.`;

// More on one command: agentbox help NAME (2026-12-04: "add model list and help menu")
const TOPICS = {
  majorana: MAJORANA_HELP,
  models: `agentbox models   (also: agentbox list, agentbox ls)
  Every model agentbox can use: Ollama's (what \`ollama list\` shows) and DeepSeek's. Each line gives its context
  window, whether it thinks and whether it reads images; * marks your default. Use a model by any part of its name
  that only it has: agentbox -m nvfp4, agentbox use iq3.`,
  use: `agentbox use [NAME] [-t LEVEL]
  Make a model (and a thinking level) your default, kept in ${CONFIG}.
  agentbox use iq3            a model by part of its name
  agentbox use iq3 -t medium  with a thinking level
  agentbox use                pick from the list`,
  sessions: `Sessions are kept per folder (in agentbox's own pi config, not ~/.pi).
  agentbox -c   go on with this folder's last session, on the model and thinking level it had
  agentbox -r   pick a session of this folder (pi shows the list)
  -m or -t with -c set the model or thinking level anyway.`,
  sandbox: `--sandbox workspace | net | off
  workspace (default)  writes only in this folder, agentbox's state and a temp folder; network only to the model
  net                  the same, with the network (also: --net)
  off                  no sandbox: the agent can read and write anything you can (also: --no-sandbox)`,
  harness: `agentbox harness -m NAME [--json]
  The parts (pi extensions) a run with that model gets, and the bench result behind each. They come from bench
  results (ai-core's harness profiles), so they change only when a bench shows a gain.`,
  doctor: `agentbox doctor
  Checks sandbox-exec, pi, node, Ollama, the DeepSeek key and proxy, and each Ollama model's context window (a GGUF
  model left at Ollama's 32k default is flagged, with the two lines that raise it).`,
};
TOPICS.build = TOPICS.queue = BUILD_HELP;
TOPICS.new = NEW_HELP;
TOPICS.check = CHECK_HELP;
TOPICS.list = TOPICS.ls = TOPICS.model = TOPICS.models;
TOPICS.continue = TOPICS.resume = TOPICS.sessions;

const COMMANDS = ["help", "models", "use", "harness", "doctor", "proxy", "spent", "install", "report", "update", "build", "queue", "kits", "new", "check", "trace", "evolve", "majorana"];
const ALIASES = { list: "models", ls: "models", model: "models" };

function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

const issuesOn = () => !/^(0|off|false|no)$/i.test(process.env.AGENTBOX_ISSUES ?? "") && config().issues !== false;
const die = (m) => { console.error(`agentbox: ${m}`); process.exit(1); };
const config = () => { try { return JSON.parse(readFileSync(CONFIG, "utf8")); } catch { return {}; } };
const which = (exe) => { const r = spawnSync("/usr/bin/which", [exe], { encoding: "utf8" }); return r.status === 0 ? r.stdout.trim() : null; };
const listening = (port) => new Promise((ok) => { const s = connect(port, "127.0.0.1"); s.on("connect", () => { s.end(); ok(true); }); s.on("error", () => ok(false)); });

function parse(argv) {
  const a = { rest: [] };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === "-m" || x === "--model") a.model = argv[++i];
    else if (x === "-t" || x === "--thinking") a.thinking = argv[++i];
    else if (x === "--backend") a.backend = argv[++i];
    else if (x === "--net") a.net = true;
    else if (x === "--plan") a.plan = true;
    else if (x === "--no-plan") a.plan = false;
    else if (x === "--auto-git") a.autoGit = true;
    else if (x === "--no-auto-git") a.autoGit = false;
    else if (x === "--delegate") a.delegate = true;
    else if (x === "--no-delegate") a.delegate = false;
    else if (x === "--delegate-net") { a.delegate = true; a.delegateNet = true; }
    else if (x === "--sandbox") {   // named after what it allows, as Codex's --sandbox (2026-12-04)
      const v = argv[++i];
      if (v === "net") a.net = true;
      else if (v === "off") a.noSandbox = true;
      else if (v !== "workspace") a.badSandbox = v ?? "";
    }
    else if (x === "--allow-home") a.allowHome = true;
    // 2026-12-07: folders the person grants (Minimaton), and GitHub through the broker
    else if (x === "--allow") (a.allow ??= []).push(argv[++i]);
    else if (x === "--allow-read") (a.allowRead ??= []).push(argv[++i]);
    else if (x === "--github") a.github = true;
    else if (x === "--github-owner") a.githubOwner = argv[++i];
    else if (x === "--github-merge") a.githubMerge = argv[++i];
    else if (x === "--no-sandbox") a.noSandbox = true;
    else if (x === "--json") a.json = true;
    else if (x === "--repo") a.repo = argv[++i];
    else if (x === "-h" || x === "--help") a.help = true;
    else if (x === "--version") a.version = true;
    else {
      if (x === "-c" || x === "--continue" || x === "-r" || x === "--resume") a.cont = true;
      a.rest.push(x);
    }
  }
  return a;
}

/** agentbox's own pi config (not ~/.pi): Ollama's and DeepSeek's models; other providers you added are kept. */
async function writePiConfig(model) {
  mkdirSync(PI_HOME, { recursive: true });
  const mj = join(PI_HOME, "models.json");
  const cfg = existsSync(mj) ? JSON.parse(readFileSync(mj, "utf8")) : {};
  const ollama = await ollamaModels(OLLAMA);
  // each model's window, whether it thinks and reads images (2026-12-04: without them pi ran Inkling without thinking)
  const info = Object.fromEntries(await Promise.all(ollama.map(async (id) => [id, (await ollamaModelInfo(id, OLLAMA)) ?? {}])));
  cfg.providers = { ...(cfg.providers ?? {}), ...piProviders({ ollamaUrl: OLLAMA, ollama, info, deepseekPort: DEEPSEEK_PORT }) };
  writeFileSync(mj, JSON.stringify(cfg, null, 1));
  const st = join(PI_HOME, "settings.json");
  const s = existsSync(st) ? JSON.parse(readFileSync(st, "utf8")) : {};
  s.quietStartup ??= "header";
  // local models can take minutes to read a long prompt before the first byte: pi's 5-minute idle limit ended tasks
  // with "Request timed out." (2026-12-04 bench failure review); 30 minutes, so a dead server still fails
  s.httpIdleTimeoutMs ??= 1800000;
  const localModels=Object.entries(cfg.providers).flatMap(([provider,p])=>(p.models??[]).map(m=>({...m,provider})));
  writeFileSync(st, JSON.stringify(smallContextSettings(s,localModels), null, 1));
  return cfg;
}

function portOf(cfg, provider) {
  const m = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)/.exec(cfg.providers?.[provider]?.baseUrl ?? "");
  return m ? Number(m[1]) : null;
}

async function ensureProxy() {
  if (await listening(DEEPSEEK_PORT)) return;
  if (!existsSync(KEY_FILE)) die(`no DeepSeek API key: save it in ${KEY_FILE} (chmod 600)`);
  mkdirSync(STATE, { recursive: true });
  const log = openSync(join(STATE, "proxy.log"), "a");
  spawn(process.execPath, [fileURLToPath(import.meta.url), "proxy"], { detached: true, stdio: ["ignore", log, log], cwd: STATE }).unref();
  for (let i = 0; i < 50; i++) {
    if (await listening(DEEPSEEK_PORT)) { console.error(`agentbox: started the DeepSeek proxy (127.0.0.1:${DEEPSEEK_PORT}, log ${join(STATE, "proxy.log")})`); return; }
    await new Promise((ok) => setTimeout(ok, 100));
  }
  die(`the DeepSeek proxy did not start: see ${join(STATE, "proxy.log")}`);
}

/** The full name for a short model name, or stop with the candidates. */
function resolved(name, cfg) {
  const r = resolveModel(name, cfg.providers);
  if (r.error) die(r.error + " (agentbox models lists them)");
  return r.model;
}

const modelList = (cfg) => Object.entries(cfg.providers ?? {}).flatMap(([p, v]) => (v.models ?? []).map((m) => ({ name: `${p}/${m.id}`, m })));

/** First run without a default: list the models, let the person pick one, and offer to keep it as the default. */
async function pickModel(cfg, { save = false } = {}) {
  const def0 = config().model ? resolveModel(config().model, cfg.providers).model : null;
  const list = shown(modelList(cfg), { hide: config().hide ?? [], keep: def0 });
  if (!list.length) die("no models: start Ollama (or add a DeepSeek key) and try again");
  console.error("agentbox: which model? (agentbox use NAME sets a default; -m NAME picks one for a run)");
  const def = config().model ? resolveModel(config().model, cfg.providers).model : null;
  list.forEach((x, i) => console.error(`${x.name === def ? "*" : " "} ${String(i + 1).padStart(2)}  ${x.name}${describe(x.m) ? `   (${describe(x.m)})` : ""}`));
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const ans = (await rl.question(`number or name [1]: `)).trim();
    const n = Number(ans || "1");
    const model = Number.isInteger(n) && n >= 1 && n <= list.length ? list[n - 1].name : resolved(ans, cfg);
    if (save || !/^n/i.test((await rl.question(`make ${model} your default? [Y/n] `)).trim())) saveConfig({ model });
    return model;
  } catch (e) {
    if (e?.name === "AbortError" || e?.code === "ABORT_ERR") die("cancelled: no model chosen");   // Ctrl+D or Ctrl+C
    throw e;
  } finally { rl.close(); }
}

function saveConfig(patch) {
  mkdirSync(dirname(CONFIG), { recursive: true });
  writeFileSync(CONFIG, JSON.stringify({ ...config(), ...patch }, null, 2) + "\n");
  console.error(`agentbox: saved ${Object.entries(patch).map(([k, v]) => `${k} ${v}`).join(", ")} in ${CONFIG}`);
}

/** The folder a tool is installed in, so the sandbox lets it read its own files when they live in your home. */
function installRoot(exe) {
  const p = which(exe);
  if (!p) return null;
  const real = realpathSync(p);
  let d = dirname(real);
  while (dirname(d) !== d) { if (dirname(d) === HOME) return d; d = dirname(d); }
  return dirname(dirname(real));
}

/** The pi extensions for a model: ai-core's profile for it, plus the config's extra ones (part names or paths). */
function extensionsFor(model, extra = []) {
  const parts = harnessFor(model).filter((p) => p.kind === "extension");
  const missing = parts.filter((p) => !PARTS[p.part]);
  if (missing.length) die(`ai-core asks for parts this agentbox does not have: ${missing.map((p) => p.part).join(", ")} (update agentbox)`);
  const always = process.env.AGENTBOX_KITS === "0" || extra.includes("kits") ? [] :
    [{ part: "kits", path: PARTS.kits, why: "reuse first (kits, then libraries online) and the project's rules: new, house stack or legacy" }];
  always.push(...defaultCodingHandoff(PKG, extra));
  // 2026-12-08: stay-inside (searches outside the project refused) for unattended runs that ask for it (agentbench sets
  // AGENTBOX_STAY_INSIDE=1): Flint 1.1 spent most of some tasks searching / for hidden tests despite a rule against it
  if (process.env.AGENTBOX_STAY_INSIDE === "1" && !extra.includes("stay-inside"))
    always.push({ part: "stay-inside", path: PARTS["stay-inside"], why: "unattended run: searches stay in the project (AGENTBOX_STAY_INSIDE=1)" });
  if (process.env.AGENTBOX_SMALL_TOOLS !== "off" && !extra.includes("small-tools"))
    always.push({ part: "small-tools", path: PARTS["small-tools"], why: "line-number file tools for small models (LFM): edits without quoting old text" });
  return [...parts.map((p) => ({ part: p.part, path: PARTS[p.part], why: p.why })), ...always,
    ...extra.map((e) => ({ part: PARTS[e] ? e : "config", path: PARTS[e] ?? resolve(e.replace(/^~/, HOME)), why: "added in your config" }))];
}

async function run(a) {
  if (a.badSandbox !== undefined) die(`--sandbox takes workspace (the default: writes here only, network to the model only), net (the network too) or off, not "${a.badSandbox}"`);
  if (process.platform !== "darwin") die("agentbox needs macOS (sandbox-exec)");
  if (!which("pi")) die("pi is not installed (the pi coding agent, 1.1 or later)");
  const user = config();
  const backend = backendFor({asked:a.backend,configured:user.backend,noSandbox:a.noSandbox});
  Object.assign(a, delegationPreferences(a, user, process.env));
  if (a.delegate && process.env.AGENTBOX_DELEGATION_CHILD === "1") die("child agents cannot delegate further");
  if (a.delegate && backend !== "native") die("delegation currently requires --backend native");
  const planning = backend === "native" && planningEnabled(a,user);
  if(a.plan===true&&backend!=="native")die("Planning currently requires the native backend");
  const autoGit=planning&&(a.autoGit??user.autoGit??false);
  if(a.autoGit===true&&!planning)die("--auto-git requires planning; use --plan");
  const work = realpathSync(process.cwd());
  if (backend === "apple-container" && (a.allowHome || refusal(work,{home:HOME,state:STATE}))) die("VM workspace must be a separate project folder, not home, credentials or AgentBox state");
  if (backend === "apple-container" && (a.github || a.githubOwner)) die("GitHub host broker needs --backend native; no credentials are mounted in a VM");
  if (!a.allowHome && holdsHome(work, HOME)) die(`${work} holds your whole home folder; run agentbox in a project folder (or pass --allow-home)`);
  let paths;
  try { paths = grantedPaths({ allow: a.allow, allowRead: a.allowRead, config: user.paths, env: process.env.AGENTBOX_PATHS, home: HOME, state: STATE, cwd: work }); }
  catch (e) { die(e.message); }
  if (a.noSandbox && paths.length) die("--allow / --allow-read / paths need the sandbox (they are what it opens): drop --sandbox off");
  const cfg = await writePiConfig();
  const session = a.cont && !a.model ? lastSession(backend === "apple-container" ? join(projectState(STATE,work),"sessions") : sessionDir(PI_HOME, work)) : null;
  let model, from;
  if (a.model) { model = resolved(a.model, cfg); from = "--model"; }
  else if (session) { model = session.model; from = "this folder's last session"; }
  else if (user.model) { model = resolved(user.model, cfg); from = "your default"; }
  else if (process.stdin.isTTY && process.stderr.isTTY) { model = await pickModel(cfg); from = "picked"; }
  // no terminal to ask in (a script): never guess (the newest Ollama model changes whenever one is edited)
  else die("no model: pass -m NAME, or set a default once with agentbox use NAME (agentbox models lists them)");
  if (!model) die("no model: pass --model NAME (agentbox models lists them)");
  const bad = unknownModel(cfg.providers, model);   // pi would quietly run a similar-named model instead
  if (bad) die(bad);
  const provider = model.split("/")[0];
  if (backend === "apple-container" && provider !== "ollama") die("VM backend supports local Ollama; choose --backend native explicitly for other providers");
  if (provider === "majorana" && user.majorana?.autoStart === true) {
    try { await ensureMajorana(STATE); } catch (e) { die(e.message); }
  }
  if (provider === "deepseek") {
    await ensureProxy();
    if (deepseekPeak()) console.error("agentbox: DeepSeek peak hours (01-04 and 06-10 UTC, Mon-Fri): prices are doubled now");
  }
  const t = chooseThinking({ asked: a.thinking, session: session?.thinking, configured: user.thinking, reasoning: thinks(cfg.providers, model) });
  const thinking = t.level;
  const exts = extensionsFor(model, user.extensions ?? []);
  if(planning&&!exts.some(e=>e.part==="planning"))exts.push({part:"planning",path:PARTS.planning,why:"intent, scoped tasks, executable verification and publication"});
  if(process.env.AGENTBOX_CONTEXT_SAFETY!=="0"&&!exts.some(e=>e.part==="context-safety"))exts.push({part:"context-safety",path:PARTS["context-safety"],why:"recover exhausted output budgets"});
  if((a.net||user.net||a.noSandbox)&&!exts.some(e=>e.part==="web"))exts.push({part:"web",path:PARTS.web,why:"online matching-solution research"});
  if (a.delegate && !exts.some(e=>e.part==="delegation")) exts.push({part:"delegation",path:PARTS.delegation,why:"bounded local child tasks"});
  if (backend === "apple-container" && !exts.some(e => e.part === "stay-inside"))
    exts.push({part:"stay-inside",path:PARTS["stay-inside"],why:"VM workspace containment"});
  if (process.env.PI_EXEC_BUDGET === "1" && !exts.some(e => e.part === "execution-budget"))
    exts.push({ part: "execution-budget", path: PARTS["execution-budget"], why: "supervisor execution allowance" });
  const recording = traceMode(process.env.AGENTBOX_TRACE ?? user.trace ?? "full");
  if (recording !== "off" && !exts.some(e => e.part === "trace"))
    exts.push({ part: "trace", path: PARTS.trace, why: "private local execution trace" });
  const gh = a.github || a.githubOwner ? { owner: a.githubOwner ?? user.github?.owner, merge: a.githubMerge ?? user.github?.merge ?? "never" } : null;
  if (gh) exts.push({ part: "github", path: PARTS.github, why: `push and pull requests on ${gh.owner}'s repositories (merge: ${gh.merge})` });
  // one line on what this run is: the model and why, thinking, the sandbox, the harness parts
  console.error(`agentbox ${VERSION}: ${model} (${from})` + (thinking ? `, thinking ${thinking} (${t.why})` : "") +
    (a.noSandbox ? ", NO sandbox" : `, backend: ${backend}, network ${a.net || user.net ? "on" : "model only"}`) +
    (exts.length ? `, harness: ${exts.map((e) => e.part).join(", ")}` : "") +
    (paths.length ? `\n  folders: ${paths.map((p) => `${p.path} (${p.access === "rw" ? "read and write" : "read only"})`).join(", ")}` : "") + (session ? `\n  continuing ${session.file}` : ""));
  const tmp = join(STATE, "tmp", String(process.pid));
  mkdirSync(tmp, { recursive: true });
  const cmd = ["pi", "--model", model, ...(thinking ? ["--thinking", thinking] : []), ...exts.flatMap((e) => ["-e", e.path]), ...a.rest];
  // the repo-graph part keeps its graph in agentbox's state (writable in the sandbox), one per project folder
  const env = { ...process.env, PI_CODING_AGENT_DIR: PI_HOME, TMPDIR: tmp + "/",
    AGENTBOX_GRAPH_DIR: process.env.AGENTBOX_GRAPH_DIR || join(STATE, "graphs", createHash("sha256").update(work).digest("hex").slice(0, 16)) };
  let broker = null;
  let delegation = null;
  let workflow = null;
  let trace = null;
  if (recording !== "off") {
    try {
      const runId = randomUUID(), root = join(STATE, "traces");
      trace = createTrace({ root, runId, source: "launcher", mode: recording });
      Object.assign(env, { AGENTBOX_TRACE: recording, AGENTBOX_TRACE_ROOT: root, AGENTBOX_TRACE_RUN_ID: runId });
      trace.record("launcher_start", { model, thinking, version: VERSION, mode: recording, parent_run_id: env.AGENTBOX_TRACE_PARENT,
        build_phase: env.AGENTBOX_TRACE_PHASE, build_todo: env.AGENTBOX_TRACE_TODO, assignment_id: env.AGENTBOX_TRACE_ASSIGNMENT,
        backend, sandbox: a.noSandbox ? "off" : a.net || user.net ? "net" : "workspace", extensions: exts.map(e => e.part) },
        { cwd: work, model_source: from, thinking_source: t.why }, true);
      console.error("agentbox: private " + recording + " trace " + trace.runId + " (agentbox trace summary " + trace.runId + ")");
    } catch (e) {
      console.error("agentbox: trace unavailable: " + e.message);
      env.AGENTBOX_TRACE = "off";
    }
  } else env.AGENTBOX_TRACE = "off";
  // Web tools reuse the shared SearXNG service.
  const online = Boolean(a.net || user.net) || a.noSandbox;
  if (exts.some((e) => e.part === "web") && online) {
    env.AGENTBOX_WEB_ONLINE = "1";
    try { const sx = await ensureSearxng(join(HOME, ".local/share/agentbox-tools/searxng"),{preferred:process.env.AGENTBOX_SEARXNG||user.searxng?.url,vmUrl:user.searxng?.vmUrl,backend}); env.AGENTBOX_SEARXNG = backend === "apple-container" ? sx.vm : sx.host; }
    catch (e) { console.error(`agentbox: web search unavailable (${e.message}); web_fetch still works`); }
    // Shared search stays available to other native parents and research children.
  }
  if (backend === "apple-container") {
    try {
      const result = await runAppleContainer({pkg:PKG,version:VERSION,state:STATE,work,paths,cfg,model,thinking,exts,rest:a.rest,hostEnv:env,user,net:Boolean(a.net||user.net),trace});
      trace?.record("launcher_exit",result,undefined,true);trace?.close();process.exit(result.code??1);
    } catch (e) {
      trace?.record("launcher_error",{}, {message:e.message},true);trace?.close();die(e.message);
    }
  }
  if (gh) {   // the GitHub broker, outside the sandbox, for this session's lifetime
    try {
      broker = await serveBroker(createBroker({ owner: gh.owner, merge: gh.merge, folders: [work, ...paths.filter((p) => p.access === "rw").map((p) => p.path)], trace }), join(tmp, "github.sock"));
    } catch (e) { die(e.message); }
    env.AGENTBOX_GITHUB_SOCKET = broker.socket;
  }
  let argv = cmd;
  if (a.delegate) {
    let manager;
    try {
      const options=user.delegation??{};
      manager=createDelegator({pkg:PKG,cfg,models:options.models,
        maxConcurrent:options.maxConcurrent??2,maxTasks:options.maxTasks??8,maxSeconds:options.maxSeconds??600,
        allowResearch:!!a.delegateNet,childTraceMode:trace?.mode??"off",
        onRecord:(event,metadata,content)=>trace?.record("delegation_"+event,metadata,content,event!=="output"&&event!=="child_event"),
        openTaskView: options.tmux === true || (options.tmux !== false && !!process.env.TMUX) ? details=>openTmuxTaskView({...details,pkg:PKG,session:options.tmuxSession}) : undefined,
        onEvent:event=>trace?.record("delegation_"+event.type,event,undefined,true)});
      delegation=await serveDelegation(manager,join(tmp,"delegate.sock"));
      env.AGENTBOX_DELEGATION_SOCKET=delegation.socket;
      env.AGENTBOX_DELEGATION_RESEARCH=a.delegateNet?"1":"0";
      env.AGENTBOX_DELEGATION_MODELS=JSON.stringify(options.models??["ollama/lfm2.5:8b-a1b-card"]);
    } catch(error) {await manager?.close();await broker?.close();die("delegation unavailable: "+error.message);}
  }
  if (a.noSandbox) console.error("agentbox: no sandbox: the agent can read and write anything you can");
  else {
    const cache = realpathSync(spawnSync("getconf", ["DARWIN_USER_CACHE_DIR"], { encoding: "utf8" }).stdout.trim() || tmp);
    const readable = [PKG, installRoot("pi"), installRoot("node"), join(HOME, ".local/share/uv/python"), join(HOME, ".gitconfig"),
      join(HOME, ".config/git"), join(HOME, ".local/share/agentbox-tools"), KITS_DIR, ...exts.map((e) => dirname(e.path))].filter(Boolean);
    const prof = join(tmp, "sandbox.sb");
    writeFileSync(prof, sessionProfile({ home: HOME, work, state: STATE, readable, paths, tmp, cache,
      port: portOf(cfg, provider) ?? null, net: a.net || user.net }));
    argv = ["sandbox-exec", "-f", prof, ...cmd];
  }
  if(planning) {
    try {
      const profile=join(tmp,"verification.sb");
      const readable=[PKG,installRoot("pi"),installRoot("node"),join(HOME,".local/share/uv/python"),join(HOME,".gitconfig"),join(HOME,".config/git")].filter(Boolean);
      writeFileSync(profile,sessionProfile({home:HOME,work,state:STATE,readable,paths,tmp,cache:tmp,port:portOf(cfg,provider),net:online}));
      const inspectProfile=join(tmp,"inspection.sb");
      writeFileSync(inspectProfile,inspectionProfile({home:HOME,work,readable,paths,tmp,port:portOf(cfg,provider),net:online}));
      const dirty=spawnSync("git",["status","--porcelain"],{cwd:work,encoding:"utf8"});
      const stateFile=join(HOME,".local/state/agentbox/workflows",createHash("sha256").update(work).digest("hex")+".json");
      const prior=existsSync(stateFile)?JSON.parse(readFileSync(stateFile,"utf8")):null;
      const publicationContext=prior?.tasks?.some(t=>t.status!=="done")&&prior.publicationContext?prior.publicationContext:{initialDirty:dirty.status===0?dirty.stdout.split("\n").filter(Boolean):[],initialProject:dirty.status!==0};
      const publisher=createPublisher({work,enabled:autoGit,initialProject:publicationContext.initialProject,runLocalGit:(args,options)=>runProcess("sandbox-exec",["-f",profile,"git",...args],work,{...options,env:{PATH:process.env.PATH,HOME,LANG:process.env.LANG??"en_US.UTF-8",TMPDIR:tmp+"/"}}),owner:user.github?.owner,initialDirty:publicationContext.initialDirty,onEvent:event=>trace?.record("workflow_git",{},event,true)});
      const manager=createWorkflow({work,stateFile,publicationContext,online,requireRoadmap:true,requireBrief:user.planningBrief!==false,publish:publisher,
        runInspect:(command,signal,seconds)=>runProcess("sandbox-exec",["-f",inspectProfile,"/bin/bash","-c",command],work,{signal,timeout:seconds*1000,env:{PATH:process.env.PATH,HOME,LANG:process.env.LANG??"en_US.UTF-8",TMPDIR:tmp+"/",UV_CACHE_DIR:join(tmp,"uv-cache"),UV_NO_SYNC:"1",UV_FROZEN:"1",PYTHONDONTWRITEBYTECODE:"1",GIT_OPTIONAL_LOCKS:"0"}}),
        runCheck:(argv,signal)=>runProcess("sandbox-exec",["-f",profile,...argv],work,{signal,env:{PATH:process.env.PATH,HOME,LANG:process.env.LANG??"en_US.UTF-8",TMPDIR:tmp+"/",UV_CACHE_DIR:join(tmp,"uv-cache")}}),
        onEvent:(event,metadata)=>trace?.record("workflow_"+event,{},metadata,true)});
      workflow=await serveDelegation(manager,join(tmp,"plan.sock"));env.AGENTBOX_PLAN_SOCKET=workflow.socket;
    }catch(error){await Promise.all([broker?.close(),delegation?.close(),workflow?.close()]);die("planning unavailable: "+error.message);}
  }
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => {});   // pi handles the terminal's signals
  const child = spawn(argv[0], argv.slice(1), { stdio: "inherit", env });
  child.on("error", async (e) => {
    trace?.record("launcher_error", { code: e.code }, { message: e.message }, true); trace?.close();
    await Promise.all([broker?.close(),delegation?.close(),workflow?.close()]); process.exit(1);
  });
  child.on("exit", async (code, signal) => {
    trace?.record("launcher_exit", { code, signal }, undefined, true); trace?.close();
    await Promise.all([broker?.close(),delegation?.close(),workflow?.close()]); process.exit(code ?? (signal ? 1 : 0));
  });
}

/** An Ollama model's context window, and whether it is a GGUF model left at Ollama's 32k default. */
async function ollamaWindow(name) {
  try {
    const r = await fetch(OLLAMA + "/api/show", { method: "POST", body: JSON.stringify({ model: name }), signal: AbortSignal.timeout(10000) });
    const j = await r.json();
    const trained = Object.entries(j.model_info ?? {}).find(([k]) => k.endsWith(".context_length"))?.[1] ?? null;
    const ctx = await ollamaContext(name, OLLAMA);
    return { ctx, trained, capped: j.details?.format === "gguf" && !/num_ctx/.test(j.parameters ?? "") && trained > ctx };
  } catch { return null; }
}

const textOf = (content) => typeof content === "string" ? content : (content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");

/** The draft of a real-life report: what was asked, how the session went, how it ended. */
function draftReport(sessionFile) {
  const lines = readFileSync(sessionFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const msgs = lines.filter((l) => l.type === "message").map((l) => l.message);
  const model = lines.findLast((l) => l.type === "model_change");
  const thinking = lines.findLast((l) => l.type === "thinking_level_change")?.thinkingLevel ?? "off";
  const asked = msgs.filter((m) => m.role === "user").map((m) => textOf(m.content));
  const results = msgs.filter((m) => m.role === "toolResult");
  const last = msgs.findLast((m) => m.role === "assistant" && textOf(m.content).trim());
  const clip = (t, n) => (t.length > n ? t.slice(0, n) + "\n[...]" : t);
  return [
    `# Real-life task: ${(asked[0] ?? "").split("\n")[0].slice(0, 70)}`,
    "",
    "<!-- This becomes a PUBLIC issue. Remove anything private (code, names, paths, data) before saving.",
    "     The first line is the title. Save it unchanged, or empty, to cancel. -->",
    "",
    "## What went wrong",
    "",
    "(say what the agent got wrong, or what it should have done)",
    "",
    "## What was asked",
    "",
    ...asked.map((t) => "> " + clip(t, 1500).replaceAll("\n", "\n> ")),
    "",
    "## The session",
    "",
    `- model: ${model ? `${model.provider}/${model.modelId}` : "?"}, thinking ${thinking}, agentbox ${VERSION}`,
    `- ${msgs.filter((m) => m.role === "assistant").length} turns, ${results.length} tool calls, ${results.filter((r) => r.isError).length} failed`,
    `- extensions: ${lines.filter((l) => l.type === "custom").map((l) => l.customType).filter((v, i, a) => a.indexOf(v) === i).join(", ") || "none logged"}`,
    "",
    "## How it ended",
    "",
    "```",
    clip(last ? textOf(last.content) : "(no reply)", 2000),
    "```",
    "",
  ].join("\n");
}

async function report(a) {
  if (!issuesOn()) die(`issues are off (${process.env.AGENTBOX_ISSUES ? "AGENTBOX_ISSUES" : `"issues": false in ${CONFIG}`}): nothing was sent`);
  const repo = a.repo || config().reportRepo || "KakkoiDev/agentbench";
  if (!which("gh")) die("report needs the GitHub CLI (gh), signed in");
  const dir = join(PI_HOME, "sessions", "--" + realpathSync(process.cwd()).replace(/^\//, "").replaceAll("/", "-") + "--");
  const files = existsSync(dir) ? spawnSync("/bin/ls", ["-t", dir], { encoding: "utf8" }).stdout.split("\n").filter((f) => f.endsWith(".jsonl")) : [];
  if (!files.length) die(`no agentbox session in this folder (looked in ${dir})`);
  const draft = draftReport(join(dir, files[0]));
  mkdirSync(join(STATE, "reports"), { recursive: true });
  const file = join(STATE, "reports", files[0].replace(/\.jsonl$/, ".md"));
  writeFileSync(file, draft);
  const editor = process.env.VISUAL || process.env.EDITOR || "vi";
  spawnSync(editor, [file], { stdio: "inherit", shell: true });
  const text = readFileSync(file, "utf8").replace(/<!--[\s\S]*?-->\n*/g, "").trim();
  const [title, ...body] = text.split("\n");
  if (!text || text === draft.replace(/<!--[\s\S]*?-->\n*/g, "").trim()) die(`cancelled: the draft was not edited (kept in ${file})`);
  const args = ["issue", "create", "-R", repo, "--title", title.replace(/^#\s*/, ""), "--body", body.join("\n").trim()];
  let r = spawnSync("gh", [...args, "--label", "real-life"], { encoding: "utf8" });
  if (r.status !== 0 && /label/i.test(r.stderr)) r = spawnSync("gh", args, { encoding: "utf8" });   // the label may not exist yet
  if (r.status !== 0) die(`gh: ${r.stderr.trim()} (draft kept in ${file})`);
  console.log(r.stdout.trim());
}

async function main(argv) {
  let [cmd, ...rest] = argv;
  cmd = ALIASES[cmd] ?? cmd;
  const a = parse(cmd && COMMANDS.includes(cmd) ? rest : argv);
  if (a.version) return console.log(`agentbox ${VERSION}`);
  if (a.help) return console.log(HELP);
  // one bare word close to a command is a typo, not a task for the model (agentbox modles started a whole session)
  if (cmd && !COMMANDS.includes(cmd) && argv.length === 1 && /^[a-z]+$/.test(cmd)) {
    const near = [...COMMANDS, ...Object.keys(ALIASES)].find((c) => editDistance(c, cmd) <= 2);
    if (near) die(`did you mean "agentbox ${ALIASES[near] ?? near}"? (to send "${cmd}" to the model: agentbox -- ${cmd})`);
  }
  switch (cmd) {
    case "majorana": return majoranaCmd(rest,{state:STATE});
    case "help": {
      const topic = a.rest[0];
      if (!topic) return console.log(HELP);
      if (TOPICS[topic]) return console.log(TOPICS[topic]);
      return die(`no help on "${topic}"; topics: models, use, sessions, sandbox, harness, doctor`);
    }
    case "models": {
      const cfg = await writePiConfig(), def = config().model ? resolveModel(config().model, cfg.providers).model : null;
      const all = modelList(cfg), list = shown(all, { hide: config().hide ?? [], all: a.rest.includes("--all"), keep: def });
      for (const { name, m } of list) {
        const note = [describe(m), name === "deepseek/flash" ? "follows --thinking off|high|max" : ""].filter(Boolean).join("; ");
        console.log(`${name === def ? "*" : " "} ${name}${note ? `   (${note})` : ""}`);
      }
      if (list.length < all.length) console.log(`  (${all.length - list.length} more hidden by "hide" in ${CONFIG}: agentbox models --all)`);
      return;
    }
    case "use": {
      const name = a.rest[0], cfg = await writePiConfig();
      if (!name) {   // no name: the list to pick from (it saves the choice)
        if (!process.stdin.isTTY) die("use needs a model: agentbox use NAME [-t level]");
        const model = await pickModel(cfg, { save: true });
        return a.thinking ? saveConfig({ thinking: a.thinking }) : undefined;
      }
      return saveConfig({ model: resolved(name, cfg), ...(a.thinking ? { thinking: a.thinking } : {}) });
    }
    case "harness": {
      if (!a.model) die("harness needs --model");
      const exts = extensionsFor(a.model, config().extensions ?? []);
      const out = { model: a.model, thinking: a.thinking ?? null, version: VERSION, profiles: HARNESS_PROFILES.about,
        issues: issuesOn(), extensions: exts, prompts: [], pi_args: exts.flatMap((e) => ["-e", e.path]),
        build: { main: join(PKG, "lib/build-main.mjs"), compaction: PARTS["codex-compaction"] },   // agentbench's --harness agentbox-build
        tools: { "repo-graph": PARTS["repo-graph"], web: PARTS.web, kits: PARTS.kits, github: PARTS.github } };   // agentbench's --harness agentbox-graph   // agentbench's --harness agentbox-build
      if (a.json) return console.log(JSON.stringify(out));
      for (const e of exts) console.log(`${e.part}  ${e.path}\n    ${e.why}`);
      return;
    }
    case "doctor": {
      const checks = [["Apple Container (default backend)", !!which("container")], ["macOS sandbox-exec (native backend)", !!which("sandbox-exec")], ["pi", !!which("pi")], ["node " + process.version, true],
        ["Ollama answering", (await ollamaModels(OLLAMA)).length > 0], [`DeepSeek key (${KEY_FILE})`, existsSync(KEY_FILE)],
        ["DeepSeek proxy running", await listening(DEEPSEEK_PORT)]];
      for (const [n, ok] of checks) console.log(`${ok ? "ok " : "-- "} ${n}`);
      // 2026-12-03: Ollama serves GGUF models at 32,768 tokens unless the model sets num_ctx. Inkling 2 Mini 3-bit lost
      // agentic-v6 at that window (28k-token thinking turns filled it; pi compacted mid-task). 128k fit on the GPU once
      // num_batch went down (compute buffer 15.5 GB -> 3.3 GB; writing speed the same, reading prompts 7% slower).
      for (const m of await ollamaModels(OLLAMA)) {
        const w = await ollamaWindow(m);
        if (w?.capped) console.log(`-- ${m}: ${w.ctx} tokens (Ollama's GGUF default; trained for ${w.trained}). A bigger window: ` +
          `ollama show ${m} --modelfile > M; add "PARAMETER num_ctx 131072" and "PARAMETER num_batch 128"; ollama create ${m} -f M`);
        else if (w) console.log(`ok  ${m}: ${w.ctx} tokens`);
      }
      if (which("pi")) console.log("    pi " + spawnSync("pi", ["--version"], { encoding: "utf8" }).stdout.trim());
      return console.log(`    agentbox ${VERSION}, state ${STATE}, config ${CONFIG}`);
    }
    case "proxy": {
      if (!existsSync(KEY_FILE)) die(`no DeepSeek API key: save it in ${KEY_FILE} (chmod 600)`);
      createDeepSeekProxy({ keyFile: KEY_FILE, usageFile: USAGE, budgetFile: BUDGET }).listen(DEEPSEEK_PORT, "127.0.0.1",
        () => console.log(`DeepSeek proxy on 127.0.0.1:${DEEPSEEK_PORT}; spent $${deepseekSpent(USAGE).toFixed(4)} of $${deepseekCap(BUDGET)}`));
      return;
    }
    case "spent":
      return console.log(`$${deepseekSpent(USAGE).toFixed(4)} of $${deepseekCap(BUDGET)} (cap: "usd" in ${BUDGET})`);
    case "update": {
      // PKG is <prefix>/lib/node_modules/agentbox: reinstall into the same prefix, from GitHub's main branch
      const prefix = resolve(PKG, "../../..");
      if (existsSync(join(PKG, ".git")) || !PKG.endsWith("/lib/node_modules/agentbox")) die(`this agentbox runs from ${PKG} (a development copy): update it with git pull there`);
      console.log(`agentbox ${VERSION} -> latest, into ${prefix}`);
      const r = spawnSync("npm", ["install", "-g", "--prefix", prefix, "github:KakkoiDev/agentbox"], { stdio: "inherit" });
      if (r.status !== 0) process.exit(r.status ?? 1);
      return console.log(spawnSync(join(prefix, "bin/agentbox"), ["--version"], { encoding: "utf8" }).stdout.trim());
    }
    case "trace":
      return traceCmd(a.rest, join(STATE, "traces"));
    case "evolve":
      return evolutionCmd(a.rest, join(STATE, "evolution"), PKG).catch(e => die(e.message));
    case "report":
      return report(a);
    case "build":
      return buildCmd(a, { self: fileURLToPath(import.meta.url), compaction: PARTS["codex-compaction"], config,
        // the optional tools when their venvs are installed (AGENTBOX_BUILD_TOOLS=0 turns them off)
        graph: process.env.AGENTBOX_BUILD_TOOLS !== "0" && existsSync(join(HOME, ".local/share/agentbox-tools/graphify-venv/bin/graphify")) ? PARTS["repo-graph"] : null,
        web: process.env.AGENTBOX_BUILD_TOOLS !== "0" && existsSync(join(HOME, ".local/share/agentbox-tools/web-venv/bin/python")) ? PARTS.web : null,
        kits: process.env.AGENTBOX_KITS !== "0" ? PARTS.kits : null });
    case "kits": {   // the pre-made solutions (lib/kits.mjs)
      const sub = a.rest[0] ?? "list";
      if (sub === "sync") {   // --ref BRANCH or AGENTBOX_KITS_REF: each kit's BRANCH where it has one (a kit's open pull request)
        const i = a.rest.indexOf("--ref");
        return void syncKits(i > 0 ? { ref: a.rest[i + 1] || "" } : {});
      }
      if (sub === "search") {
        const q = a.rest.slice(1).join(" ");
        for (const e of searchKits(q, 10)) console.log(`${e.id}  [${e.kind}]\n    ${String(e.text).slice(0, 160)}`);
        return;
      }
      if (!existsSync(KITS_INDEX)) return console.log("no kits yet: agentbox kits sync");
      const idx = JSON.parse(readFileSync(KITS_INDEX, "utf8"));
      for (const k of idx.kits) console.log(`${k.name.padEnd(18)} ${(k.commit + (k.ref ? ` @${k.ref}` : "")).padEnd(20)} ${String(k.entries).padStart(4)} entries  ${k.what}`);
      return console.log(`\n${idx.entries.length} entries, built ${idx.built.slice(0, 16)}; agentbox kits search WORDS`);
    }
    case "new":   // a project on the house stack, from the kit's starter (lib/new.mjs)
      return process.exit(newCmd(rest));
    case "check":   // the house stack's architecture checks (lib/house-checks.mjs)
      return process.exit(checkCmd(rest));
    case "queue":
      return queueCmd(a, { self: fileURLToPath(import.meta.url), state: STATE, config });
    case "install":
      await writePiConfig(null);
      return spawn("pi", ["install", ...a.rest], { stdio: "inherit", env: { ...process.env, PI_CODING_AGENT_DIR: PI_HOME } }).on("exit", (c) => process.exit(c ?? 1));
    default:
      return run(a);
  }
}

main(process.argv.slice(2));
