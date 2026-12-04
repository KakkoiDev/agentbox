#!/usr/bin/env node
// agentbox: open the pi coding agent in the current folder, inside a macOS sandbox, set up for the model you give it.
// What each model gets comes from bench results (ai-core's harness profiles, measured with agentbench).
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, realpathSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connect } from "node:net";
import { createDeepSeekProxy, deepseekPeak, deepseekSpent, deepseekCap, DEEPSEEK_PORT } from "@kakkoidev/ai-core/deepseek";
import { macSandboxProfile, holdsHome } from "@kakkoidev/ai-core/sandbox";
import { ollamaModels, ollamaContext, ollamaModelInfo, piProviders, unknownModel, resolveModel } from "@kakkoidev/ai-core/providers";
import { sessionDir, lastSession, thinks, chooseThinking, describe } from "../lib/cli.mjs";
import { createInterface } from "node:readline/promises";
import { harnessFor, HARNESS_PROFILES } from "@kakkoidev/ai-core/harness";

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
  "command-timeout": join(PKG, "extensions/command-timeout/index.ts"),
  "keep-going": join(PKG, "extensions/pi-core/keep-going/index.ts"),
  "local-model-guard": join(PKG, "extensions/pi-core/local-model-guard/index.ts"),
  "coding-boost": join(PKG, "extensions/pi-core/coding-boost/index.ts"),
  "verify": join(PKG, "extensions/pi-core/verify/index.ts"),
  "async-rewake": join(PKG, "extensions/pi-core/async-rewake/extension/index.ts"),
};

const HELP = `agentbox ${VERSION}: the pi coding agent in a macOS sandbox, set up for the model you give it

  agentbox [options] [pi arguments]      open pi in the current folder
    -m, --model NAME                     provider/id, or any part of one name: -m nvfp4, -m iq3, -m flash
                                         (default: your default model; with none, a list to pick from)
    -t, --thinking level                 off, minimal, low, medium, high, xhigh (default: high for a model that
                                         thinks, the level the benches measured; deepseek/flash: off, high or max)
    -c, --continue                       go on with this folder's last session, with its model and thinking level
    -r, --resume                         pick one of this folder's sessions (its last session's model is used)
    -p "task"                            run one task and print the answer, without the interactive screen
    --sandbox workspace|net|off          workspace (default): writes only in this folder, network only to the model;
                                         net: the network too (same as --net); off: no sandbox (same as --no-sandbox)
    --allow-home                         allow running in your home folder itself
  agentbox models                        the models it can use (* = your default)
  agentbox use NAME [-t level]           make a model (and thinking level) your default
  agentbox harness -m MODEL [--json]     what a run with that model gets, and the bench result behind each part
  agentbox doctor                        check the setup
  agentbox proxy                         serve the DeepSeek proxy on 127.0.0.1:${DEEPSEEK_PORT} (started for you when needed)
  agentbox spent                         what DeepSeek has cost so far
  agentbox install SOURCE                add a pi package to agentbox's own pi config
  agentbox update                        install the latest agentbox from GitHub (same place as this one)
  agentbox report [--repo owner/name]    turn this folder's last session into an issue on agentbench (you edit it first)

Settings, first one found wins: the flags, then (with -c or -r) the session's model and thinking level, then your
defaults (agentbox use, or the config file), then: thinking high for a model that thinks; with no model and a terminal,
a list to pick from.

The sandbox: writes only in the current folder, agentbox's state and a private temp folder; no other reads in your
home folder (except git's config and where pi and node are installed); never ~/.ssh, ~/.aws, keychains or API keys;
network only to the model's port. Config (optional): ${CONFIG}
  {"model": "ollama/qwen3.8:27b", "thinking": "off", "extensions": ["coding-boost"], "net": false, "issues": true}
  "issues": false (or AGENTBOX_ISSUES=off) never files issues: \`agentbox report\` refuses, and bench runs made
  through this agentbox are skipped by agentbench's bench_issues.py.`;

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
    else if (x === "--net") a.net = true;
    else if (x === "--sandbox") {   // named after what it allows, as Codex's --sandbox (2026-12-04)
      const v = argv[++i];
      if (v === "net") a.net = true;
      else if (v === "off") a.noSandbox = true;
      else if (v !== "workspace") a.badSandbox = v ?? "";
    }
    else if (x === "--allow-home") a.allowHome = true;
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
  writeFileSync(st, JSON.stringify(s, null, 1));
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
async function pickModel(cfg) {
  const list = modelList(cfg);
  if (!list.length) die("no models: start Ollama (or add a DeepSeek key) and try again");
  console.error("agentbox: which model? (agentbox use NAME sets a default; -m NAME picks one for a run)");
  list.forEach((x, i) => console.error(`  ${String(i + 1).padStart(2)}  ${x.name}${describe(x.m) ? `   (${describe(x.m)})` : ""}`));
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const ans = (await rl.question(`number or name [1]: `)).trim();
    const n = Number(ans || "1");
    const model = Number.isInteger(n) && n >= 1 && n <= list.length ? list[n - 1].name : resolved(ans, cfg);
    if (!/^n/i.test((await rl.question(`make ${model} your default? [Y/n] `)).trim())) saveConfig({ model });
    return model;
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
  return [...parts.map((p) => ({ part: p.part, path: PARTS[p.part], why: p.why })),
    ...extra.map((e) => ({ part: PARTS[e] ? e : "config", path: PARTS[e] ?? resolve(e.replace(/^~/, HOME)), why: "added in your config" }))];
}

async function run(a) {
  if (a.badSandbox !== undefined) die(`--sandbox takes workspace (the default: writes here only, network to the model only), net (the network too) or off, not "${a.badSandbox}"`);
  if (process.platform !== "darwin") die("agentbox needs macOS (sandbox-exec)");
  if (!which("pi")) die("pi is not installed (the pi coding agent, 1.1 or later)");
  const user = config();
  const work = realpathSync(process.cwd());
  if (!a.allowHome && holdsHome(work, HOME)) die(`${work} holds your whole home folder; run agentbox in a project folder (or pass --allow-home)`);
  const cfg = await writePiConfig();
  const session = a.cont && !a.model ? lastSession(sessionDir(PI_HOME, work)) : null;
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
  if (provider === "deepseek") {
    await ensureProxy();
    if (deepseekPeak()) console.error("agentbox: DeepSeek peak hours (01-04 and 06-10 UTC, Mon-Fri): prices are doubled now");
  }
  const t = chooseThinking({ asked: a.thinking, session: session?.thinking, configured: user.thinking, reasoning: thinks(cfg.providers, model) });
  const thinking = t.level;
  const exts = extensionsFor(model, user.extensions ?? []);
  // one line on what this run is: the model and why, thinking, the sandbox, the harness parts
  console.error(`agentbox ${VERSION}: ${model} (${from})` + (thinking ? `, thinking ${thinking} (${t.why})` : "") +
    (a.noSandbox ? ", NO sandbox" : `, sandbox: writes here only, network ${a.net || user.net ? "on" : "to the model only"}`) +
    (exts.length ? `, harness: ${exts.map((e) => e.part).join(", ")}` : "") + (session ? `\n  continuing ${session.file}` : ""));
  const tmp = join(STATE, "tmp", String(process.pid));
  mkdirSync(tmp, { recursive: true });
  const cmd = ["pi", "--model", model, ...(thinking ? ["--thinking", thinking] : []), ...exts.flatMap((e) => ["-e", e.path]), ...a.rest];
  const env = { ...process.env, PI_CODING_AGENT_DIR: PI_HOME, TMPDIR: tmp + "/" };
  let argv = cmd;
  if (a.noSandbox) console.error("agentbox: no sandbox: the agent can read and write anything you can");
  else {
    const cache = realpathSync(spawnSync("getconf", ["DARWIN_USER_CACHE_DIR"], { encoding: "utf8" }).stdout.trim() || tmp);
    const readable = [PKG, installRoot("pi"), installRoot("node"), join(HOME, ".local/share/uv/python"), join(HOME, ".gitconfig"),
      join(HOME, ".config/git"), ...exts.map((e) => dirname(e.path))].filter(Boolean);
    const prof = join(tmp, "sandbox.sb");
    writeFileSync(prof, macSandboxProfile({ home: HOME, writable: [work, STATE], readable, tmp, cache,
      port: portOf(cfg, provider) ?? null, net: a.net || user.net }));
    argv = ["sandbox-exec", "-f", prof, ...cmd];
  }
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => {});   // pi handles the terminal's signals
  const child = spawn(argv[0], argv.slice(1), { stdio: "inherit", env });
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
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
  const [cmd, ...rest] = argv;
  const a = parse(cmd && ["models", "use", "harness", "doctor", "proxy", "spent", "install", "report", "update"].includes(cmd) ? rest : argv);
  if (a.version) return console.log(`agentbox ${VERSION}`);
  if (a.help) return console.log(HELP);
  switch (cmd) {
    case "models": {
      const cfg = await writePiConfig(), def = config().model ? resolveModel(config().model, cfg.providers).model : null;
      for (const { name, m } of modelList(cfg)) {
        const note = [describe(m), name === "deepseek/flash" ? "follows --thinking off|high|max" : ""].filter(Boolean).join("; ");
        console.log(`${name === def ? "*" : " "} ${name}${note ? `   (${note})` : ""}`);
      }
      return;
    }
    case "use": {
      const name = a.rest[0];
      if (!name) die("use needs a model: agentbox use NAME [-t level]");
      const model = resolved(name, await writePiConfig());
      return saveConfig({ model, ...(a.thinking ? { thinking: a.thinking } : {}) });
    }
    case "harness": {
      if (!a.model) die("harness needs --model");
      const exts = extensionsFor(a.model, config().extensions ?? []);
      const out = { model: a.model, thinking: a.thinking ?? null, version: VERSION, profiles: HARNESS_PROFILES.about,
        issues: issuesOn(), extensions: exts, prompts: [], pi_args: exts.flatMap((e) => ["-e", e.path]) };
      if (a.json) return console.log(JSON.stringify(out));
      for (const e of exts) console.log(`${e.part}  ${e.path}\n    ${e.why}`);
      return;
    }
    case "doctor": {
      const checks = [["macOS sandbox-exec", !!which("sandbox-exec")], ["pi", !!which("pi")], ["node " + process.version, true],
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
    case "report":
      return report(a);
    case "install":
      await writePiConfig(null);
      return spawn("pi", ["install", ...a.rest], { stdio: "inherit", env: { ...process.env, PI_CODING_AGENT_DIR: PI_HOME } }).on("exit", (c) => process.exit(c ?? 1));
    default:
      return run(a);
  }
}

main(process.argv.slice(2));
