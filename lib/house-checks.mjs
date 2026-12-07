#!/usr/bin/env node
// The house stack's architecture checks, run by code (owner, 2026-12-07: "guardrails ... to avoid having issues with tests
// and with architectural problems ... the harness should help enforce that"). For a project on the house stack (lib/stack.mjs
// kind "kit"), each rule reads the files and reports findings a model can act on: file:line, the rule, how to fix it.
//
//   e2e-coverage    test-core's checker (tools/e2e_coverage.py): every button, link and field on a page has an e2e
//                   step, and no e2e test names a control that is gone (web and static apps with e2e tests)
//   logic-effects   the logic modules (a logic/ folder: app/logic, js/logic) stay pure: no I/O, clock, randomness,
//                   storage, network, environment or DOM; those live at the edges and come in as arguments
//   logic-mutation  a function in a logic module returns new values; it never changes an argument (param.x = ...,
//                   push/splice/sort on a parameter, Object.assign(param, ...), .append/.update/... in Python)
//   money-float     money is integer cents: no float price/amount/cents/cost... (annotations, parseFloat, 9.99, REAL columns)
//   no-framework    no SPA framework, server framework or bundler beside the house stack (react, vue, express, vite ...)
// (coding-core's AGENTS.md and recipes: project-boundaries, injected-time, money; test-core's E2E rule.)
//
//   agentbox check [DIR] [--rule R[,R]] [--json] [--any]      (or: node lib/house-checks.mjs ...)
// exit 0: no problem (or not a house-stack project; --any checks it anyway), 1: problems, each with its fix.
// lib/stack.mjs puts one command per rule into a kit project's checks, so build mode's GREEN guard keeps every rule that
// passed before the build passing.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { detect, HOUSE_RULES } from "./stack.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const RULES = HOUSE_RULES;
const kitsDir = () => process.env.AGENTBOX_KITS_DIR || join(homedir(), ".local/share/agentbox-kits");
const IGNORE = new Set([".git", ".agentbox", "node_modules", ".venv", "venv", "__pycache__", ".pytest_cache", "dist", "build", "coverage",
  "test-core", "vendor", ".idea", ".vscode"]);
const read = (p) => { try { return readFileSync(p, "utf8"); } catch { return ""; } };

export const WHAT = {
  "e2e-coverage": "every button, link and field on a page has an e2e step (test-core's e2e_coverage.py)",
  "logic-effects": "logic modules (logic/ folders) do no I/O, clock, randomness, storage, network or DOM",
  "logic-mutation": "functions in logic modules never change their arguments",
  "money-float": "money is integer cents: no float price/amount/cents/cost, no REAL money column",
  "no-framework": "no SPA or server framework or bundler beside the house stack (react, vue, express, vite...)",
};

export const FIX = {
  "e2e-coverage": "add a step that uses this control (get_by_role / getByRole with its name, or get_by_label) to the e2e test of its scenario (tests/e2e/, one test per scenario of SCENARIOS.md); a control a person cannot reach on purpose carries data-e2e-ignore=\"why\". In a build's GREEN step the tests are fixed: add only the controls its tests already use",
  "e2e-orphan": "the control this e2e step uses is gone: restore the control, or change the test knowingly (the scenario changed)",
  "logic-effects": "keep the logic module pure: pass the value in as an argument (now, a random id, the data read from storage or the network) and do the effect at the edge (app/main.py, js/app.mjs, app/db.py, js/store.mjs); coding-core recipes injected-time and project-boundaries",
  "logic-mutation": "return a new value instead of changing the argument: {...obj, key: v} / [...xs, x] / xs.toSorted() in JavaScript (lodash/fp: set, concat, sortBy), {**d, k: v} / [*xs, x] / sorted(xs) in Python (toolz: assoc, merge)",
  "money-float": "keep money as integer cents (price_cents: int, priceCents = 999, an INTEGER column) and format it only for display; coding-core recipe money",
  "no-framework": "the house stack already chose: server-rendered HTML with htmx partials (web) or plain ES modules with no build step (static); remove it and use the App Blocks (kit_search) and the starter's structure",
};

function walk(dir, root = dir, out = []) {
  let names;
  try { names = readdirSync(dir); } catch { return out; }
  for (const n of names) {
    if (IGNORE.has(n)) continue;
    const p = join(dir, n);
    let s;
    try { s = statSync(p); } catch { continue; }
    if (s.isDirectory()) walk(p, root, out); else out.push(relative(root, p));
    if (out.length > 5000) break;
  }
  return out;
}

const isTest = (f) => /(^|\/)(tests?|__tests__|e2e)\//.test(f) || /(^|\/)(test_[^/]*\.py|[^/]*_test\.py|[^/]*\.(test|spec|e2e)\.[cm]?[jt]sx?)$/.test(f);
const isLogic = (f) => /(^|\/)logic\//.test(f) && !isTest(f);
const JS = /\.(m?js|cjs|jsx|ts|tsx|mts)$/;
const lineAt = (text, i) => text.slice(0, i).split("\n").length;

/** The code with comments and the insides of strings blanked out (same length and lines), so patterns only see code. */
export function blank(src) {
  let out = "", i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === "/" && d === "/") { while (i < n && src[i] !== "\n") { out += " "; i++; } continue; }
    if (c === "/" && d === "*") { while (i < n && !(src[i] === "*" && src[i + 1] === "/")) { out += src[i] === "\n" ? "\n" : " "; i++; } out += "  "; i += 2; continue; }
    if (c === "'" || c === '"' || c === "`") {
      out += c; i++;
      while (i < n && src[i] !== c) {
        if (src[i] === "\\") { out += "  "; i += 2; continue; }
        if (c !== "`" && src[i] === "\n") break;
        out += src[i] === "\n" ? "\n" : " "; i++;
      }
      if (i < n) { out += src[i]; i++; }
      continue;
    }
    out += c; i++;
  }
  return out;
}

// --- JavaScript: effects and mutation in logic modules, money as floats, frameworks -----------------------------------

const JS_EFFECTS = [
  [/\bDate\.now\s*\(/g, "reads the clock (Date.now())"],
  [/\bnew\s+Date\s*\(\s*\)/g, "reads the clock (new Date())"],
  [/\bperformance\.now\s*\(/g, "reads the clock (performance.now())"],
  [/\bMath\.random\s*\(/g, "uses randomness (Math.random())"],
  [/\bcrypto\.(randomUUID|getRandomValues)\s*\(/g, "uses randomness (crypto)"],
  [/(?<![\w$.])fetch\s*\(/g, "calls the network (fetch)"],
  [/\b(XMLHttpRequest|WebSocket|EventSource)\b/g, "calls the network"],
  [/(?<![\w$.])(localStorage|sessionStorage|indexedDB)\b/g, "uses browser storage"],
  [/(?<![\w$.])(document|window|navigator|location)\s*\./g, "uses the page (DOM, window, navigator)"],
  [/\bprocess\.(env|argv|exit|stdout|stderr|cwd)\b/g, "uses the process (env, argv, output)"],
  [/(?<![\w$.])console\.\w+\s*\(/g, "writes to the console"],
  [/(?<![\w$.])(setTimeout|setInterval|requestAnimationFrame)\s*\(/g, "schedules work in time"],
];
const JS_IO_IMPORT = /^(node:)?(fs|fs\/promises|child_process|http|https|net|os|dgram|dns|tls|readline|worker_threads|process)$|^(axios|node-fetch|undici|ky|got|better-sqlite3|sqlite3|pg|mysql2?)$|(^|\/)(store|db|storage|api|app|server|main)\.m?js$/;

function jsLogic(file, src) {
  const out = [];
  const code = blank(src);
  for (const [re, what] of JS_EFFECTS) for (const m of code.matchAll(re)) out.push({ file, line: lineAt(code, m.index), rule: "logic-effects", message: `${what} in a logic module` });
  for (const m of src.matchAll(/\b(?:import|export)\s+(?:[^;'"`]*?\s+from\s*)?['"]([^'"]+)['"]|\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const mod = m[1] ?? m[2];
    if (JS_IO_IMPORT.test(mod)) out.push({ file, line: lineAt(src, m.index), rule: "logic-effects", message: `imports ${mod} (I/O or the app's edges) in a logic module` });
  }
  out.push(...jsMutation(file, code));
  return out;
}

function params(text) {   // the names a parameter list binds (destructured ones too, not property keys or defaults)
  const parts = [];
  let depth = 0, cur = "";
  for (const ch of text) {
    if ("([{".includes(ch)) depth++;
    if (")]}".includes(ch)) depth--;
    if (ch === "," && depth === 0) { parts.push(cur); cur = ""; } else cur += ch;
  }
  parts.push(cur);
  const names = [];
  for (let p of parts) {
    // the default value goes: the first "=" at depth 0 that is not part of "=>"
    let d = 0, cut = p.length;
    for (let i = 0; i < p.length; i++) {
      if ("([{".includes(p[i])) d++; else if (")]}".includes(p[i])) d--;
      else if (p[i] === "=" && d === 0 && p[i + 1] !== ">") { cut = i; break; }
    }
    p = p.slice(0, cut).replace(/\/\*[\s\S]*?\*\//g, "");
    for (const m of p.matchAll(/[A-Za-z_$][\w$]*(?!\s*:)/g)) if (!/^(this|async)$/.test(m[0])) names.push(m[0]);
  }
  return [...new Set(names)];
}

function bodyEnd(code, open) {   // the index after the } that closes the { at `open` (code is blanked)
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === "{") depth++;
    else if (code[i] === "}" && --depth === 0) return i + 1;
  }
  return code.length;
}

const esc = (s) => s.replace(/[$]/g, "\\$");
const MUTATING = "push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin|set|delete|clear|add";

export function jsMutation(file, code) {
  const out = [], seen = new Set();
  const fns = [
    ...[...code.matchAll(/\bfunction\b\s*\*?\s*([\w$]*)\s*\(([^)]*)\)\s*\{/g)].map((m) => ({ name: m[1] || "function", params: m[2], open: m.index + m[0].length - 1 })),
    ...[...code.matchAll(/(?:\(([^()]*)\)|(?<![\w$.])([A-Za-z_$][\w$]*))\s*=>\s*(\{)?/g)].map((m) => ({ name: "arrow function", params: m[1] ?? m[2], open: m[3] ? m.index + m[0].length - 1 : -1, expr: m.index + m[0].length })),
    // methods in an object or class: name(params) {
    ...[...code.matchAll(/^\s*(?:async\s+)?(?!if\b|for\b|while\b|switch\b|catch\b|function\b|return\b)([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*\{/gm)].map((m) => ({ name: m[1], params: m[2], open: m.index + m[0].length - 1 })),
  ];
  for (const f of fns) {
    const names = params(f.params);
    if (!names.length) continue;
    const start = f.open >= 0 ? f.open : f.expr;
    const end = f.open >= 0 ? bodyEnd(code, f.open) : (() => { const nl = code.indexOf("\n", start); return nl < 0 ? code.length : nl; })();
    const body = code.slice(start, end);
    for (const p of names) {
      // a parameter rebound to a new value (xs = [...xs]) is a copy from then on: not tracked
      if (new RegExp(`(?<![\\w$.])${esc(p)}\\s*=(?![=>])`).test(body)) continue;
      const path = `(?<![\\w$.])${esc(p)}(?:\\??\\.[\\w$]+|\\[[^\\]\\n]*\\])`;
      const pats = [
        [new RegExp(`${path}+\\s*(?:[-+*/%&|^]|\\*\\*|<<|>>>?|\\?\\?|&&|\\|\\|)?=(?![=>])`, "g"), "assigns to a property of"],
        [new RegExp(`${path}+\\s*(?:\\+\\+|--)|(?:\\+\\+|--)\\s*${path}+`, "g"), "changes a property of"],
        [new RegExp(`(?<![\\w$.])${esc(p)}(?:\\.[\\w$]+|\\[[^\\]\\n]*\\])*\\.(?:${MUTATING})\\s*\\(`, "g"), "calls a mutating method on"],
        [new RegExp(`\\bdelete\\s+${path}`, "g"), "deletes a property of"],
        [new RegExp(`\\bObject\\.(?:assign|defineProperty|defineProperties|setPrototypeOf)\\s*\\(\\s*${esc(p)}\\b`, "g"), "changes (Object.assign/defineProperty)"],
      ];
      for (const [re, what] of pats) for (const m of body.matchAll(re)) {
        const line = lineAt(code, start + m.index), key = `${line}:${p}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ file, line, rule: "logic-mutation", message: `${f.name}: ${what} the argument ${p} (${m[0].trim().slice(0, 40)})` });
      }
    }
  }
  return out;
}

const MONEY = /(?:^|_|(?<=[a-z])(?=[A-Z]))(price|prices|amount|amounts|cents|cost|costs|balance|fee|fees|subtotal|payment|money|refund|wage|salary)(?=$|_|[A-Z])/i;
const isMoney = (name) => MONEY.test(name);

function jsMoney(file, src) {
  const code = blank(src), out = [];
  const re = /(?:\b(?:const|let|var)\s+|[{,]\s*|\.)([A-Za-z_$][\w$]*)\s*[:=]\s*(?!=)(?:(?:Number\.)?parseFloat\s*\(|[-+]?\d*\.\d+(?![\w.])|Number\s*\([^)]*\)\s*\/\s*100\b)/g;
  for (const m of code.matchAll(re)) if (isMoney(m[1]) && !/\b0\.0*$/.test(m[0])) out.push({ file, line: lineAt(code, m.index), rule: "money-float", message: `${m[1]} is a float (${m[0].replace(/^[{,.\s]+/, "").trim().slice(0, 40)}): money as a float` });
  return out;
}

function sqlMoney(file, src) {
  const out = [];
  for (const m of src.matchAll(/\b([A-Za-z_][\w]*)\s+(REAL|FLOAT|DOUBLE(?:\s+PRECISION)?|NUMERIC|DECIMAL)\b/gi))
    if (isMoney(m[1])) out.push({ file, line: lineAt(src, m.index), rule: "money-float", message: `column ${m[1]} is ${m[2].toUpperCase()}: money as a float` });
  return out;
}

const FRAMEWORKS = {
  js: ["react", "react-dom", "vue", "svelte", "@sveltejs/kit", "@angular/core", "next", "nuxt", "preact", "solid-js", "astro", "@remix-run/react", "ember-source", "lit", "jquery", "backbone",
    "express", "fastify", "koa", "hono", "@nestjs/core", "vite", "webpack", "parcel", "rollup", "esbuild"],
  py: ["django", "flask", "streamlit", "gradio", "nicegui", "reflex", "dash", "sanic", "tornado", "pyramid", "litestar", "bottle", "quart", "aiohttp"],
};

function frameworks(dir, files, stack) {
  const out = [];
  const pkgText = read(join(dir, "package.json"));
  let pkg = null;
  try { pkg = JSON.parse(pkgText); } catch {}
  for (const k of Object.keys({ ...pkg?.dependencies, ...pkg?.devDependencies })) if (FRAMEWORKS.js.includes(k)) {
    const i = pkgText.indexOf(`"${k}"`);
    out.push({ file: "package.json", line: i < 0 ? 1 : lineAt(pkgText, i), rule: "no-framework", message: `depends on ${k}` });
  }
  for (const f of ["pyproject.toml", "requirements.txt", "requirements-dev.txt"]) {
    const t = read(join(dir, f));
    for (const name of FRAMEWORKS.py) for (const m of t.matchAll(new RegExp(`^\\s*["']?${name}(?![\\w-])|["']${name}(?![\\w-])`, "gim")))
      out.push({ file: f, line: lineAt(t, m.index), rule: "no-framework", message: `depends on ${name}` });
  }
  // a framework in the code itself: a JS import, a CDN script, a Python import
  for (const f of files) {
    if (JS.test(f)) {
      const src = read(join(dir, f));
      for (const m of src.matchAll(/\b(?:from|import|require\s*\()\s*['"]((?:@[\w-]+\/)?[\w.-]+)(?:\/[^'"]*)?['"]/g))
        if (FRAMEWORKS.js.includes(m[1]) && m[1] !== "vite" || /^(react|vue|svelte|preact)$/.test(m[1])) out.push({ file: f, line: lineAt(src, m.index), rule: "no-framework", message: `imports ${m[1]}` });
    } else if (/\.html?$/.test(f)) {
      const src = read(join(dir, f));
      for (const m of src.matchAll(/<script[^>]+src=["']([^"']*\b(react|react-dom|vue|angular|svelte|preact|jquery|alpinejs|lit)(?:[@.\-/][^"']*)?)["']/gi))
        out.push({ file: f, line: lineAt(src, m.index), rule: "no-framework", message: `loads ${m[2]} (${m[1].slice(0, 60)})` });
    } else if (f.endsWith(".py")) {
      const src = read(join(dir, f));
      for (const m of src.matchAll(new RegExp(`^\\s*(?:from|import)\\s+(${FRAMEWORKS.py.join("|")})\\b`, "gm")))
        out.push({ file: f, line: lineAt(src, m.index), rule: "no-framework", message: `imports ${m[1]}` });
    }
  }
  const seen = new Set();
  return out.filter((x) => { const k = `${x.file}:${x.line}:${x.message}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

// --- test-core's e2e coverage --------------------------------------------------------------------------------------

/** The e2e checker's tool: the project's own copy (test-core/ from the starter) first, else the synced kit. */
export function e2eTool(dir) {
  for (const p of [join(dir, "test-core/tools/e2e_coverage.py"), join(kitsDir(), "test-core/tools/e2e_coverage.py")]) if (existsSync(p)) return p;
  return null;
}

/** Findings of test-core's e2e coverage checker, or { skipped: why } when it does not apply. */
export function e2eCoverage(dir, files, stack) {
  const tool = e2eTool(dir);
  if (!tool) return { skipped: "test-core's e2e_coverage.py is not here (agentbox kits sync)" };
  const tests = files.filter((f) => /^tests?\/e2e\//.test(f) && /\.(py|m?js|ts)$/.test(f) && !/(__init__|conftest)\.py$/.test(f));
  if (!tests.length) return { skipped: "no e2e tests (tests/e2e/)" };
  const templates = files.filter((f) => /^app\/templates\/.*\.html$/.test(f));
  const pages = templates.length ? templates : files.filter((f) => /\.html$/.test(f) && !isTest(f));
  if (!pages.length) return { skipped: "no pages" };
  const messages = files.filter((f) => /^messages\/[\w-]+\.json$/.test(f));
  let tmp = null, map = (p) => p;
  let pageArgs = pages.map((p) => join(dir, p)), extra = [];
  if (templates.length) {
    // server templates: {{ t("key") }} becomes its English text, so a control is known by what it says (the starter's test_protocol.py)
    let english = {};
    try { english = JSON.parse(read(join(dir, "messages/en.json"))); } catch {}
    tmp = mkdtempSync(join(tmpdir(), "agentbox-e2e-"));
    const escape = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    pageArgs = templates.map((p) => {
      const t = join(tmp, p);
      mkdirSync(dirname(t), { recursive: true });
      writeFileSync(t, read(join(dir, p)).replace(/\{\{\s*t\(\s*["']([\w.]+)["']\s*\)\s*\}\}/g, (_, k) => escape(english[k] ?? k)));
      return t;
    });
    map = (p) => p.startsWith(tmp) ? relative(tmp, p) : p;
  } else if (messages.length) {
    extra = ["--messages", ...messages.map((m) => join(dir, m)), "--text-attribute", /data-t=/.test(pages.map((p) => read(join(dir, p))).join("")) ? "data-t" : "data-text"];
  }
  try {
    const r = spawnSync(process.env.PYTHON || "python3", ["-I", "-B", tool, "--pages", ...pageArgs, "--tests", ...tests.map((t) => join(dir, t)), ...extra, "--json"],
      { cwd: dir, encoding: "utf8", timeout: 120000 });
    if (r.error) return { skipped: `python3 could not run (${r.error.code || r.error.message})` };
    if (r.status === 2) return { skipped: (r.stdout || r.stderr).trim().split("\n").pop() };
    let j;
    try { j = JSON.parse(r.stdout); } catch { return { skipped: `the checker said: ${(r.stdout + r.stderr).trim().slice(-300)}` }; }
    const where = (w) => {
      const m = String(w).match(/^(.*):(\d+)$/);
      let f = map(m ? m[1] : String(w));
      if (f.startsWith("/")) f = relative(dir, f);
      return { file: f, line: m ? Number(m[2]) : 1 };
    };
    return {
      findings: [
        ...j.untested.map((u) => ({ ...where(u.where), rule: "e2e-coverage", message: `${u.control} is not used by any e2e test` })),
        ...j.orphans.map((o) => ({ ...where(o.where), rule: "e2e-coverage", message: `the e2e test ${o.test} uses ${o.reference}, which no page has any more`, fix: FIX["e2e-orphan"] })),
      ],
    };
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
}

// --- all the checks -------------------------------------------------------------------------------------------------

function python(dir, job) {
  if (!job.logic.length && !job.source.length) return [];
  const r = spawnSync(process.env.PYTHON || "python3", ["-I", "-B", join(HERE, "house_checks.py")], { input: JSON.stringify({ root: dir, ...job }), encoding: "utf8", timeout: 120000 });
  try { return JSON.parse(r.stdout); } catch { return []; }
}

/** Run the rules on a project: { kind, stack, findings: [{file, line, rule, message, fix}], skipped: {rule: why}, rules }. */
export function houseChecks(dir, { rules = RULES, any = false } = {}) {
  dir = resolve(dir);
  const s = detect(dir);
  const res = { dir, kind: s.kind, stack: s.stack, findings: [], skipped: {}, rules };
  if (s.kind !== "kit" && !any) { res.notApplicable = `not a house-stack project (${s.kind}: ${s.evidence.join("; ")})`; return res; }
  const files = walk(dir);
  const want = new Set(rules);
  const logic = files.filter(isLogic);
  const out = [];
  if (want.has("logic-effects") || want.has("logic-mutation")) for (const f of logic.filter((f) => JS.test(f))) out.push(...jsLogic(f, read(join(dir, f))));
  if (want.has("money-float")) for (const f of files) {
    if (JS.test(f)) out.push(...jsMoney(f, read(join(dir, f))));
    else if (f.endsWith(".sql")) out.push(...sqlMoney(f, read(join(dir, f))));
  }
  const py = python(dir, {
    logic: want.has("logic-effects") || want.has("logic-mutation") ? logic.filter((f) => f.endsWith(".py")) : [],
    source: want.has("money-float") ? files.filter((f) => f.endsWith(".py")) : [],
  });
  out.push(...py);
  if (want.has("no-framework")) out.push(...frameworks(dir, files, s.stack));
  if (want.has("e2e-coverage")) {
    const e = e2eCoverage(dir, files, s.stack);
    if (e.skipped) res.skipped["e2e-coverage"] = e.skipped; else out.push(...e.findings);
  }
  res.findings = out.filter((f) => want.has(f.rule)).map((f) => ({ ...f, fix: f.fix ?? FIX[f.rule] }))
    .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  return res;
}

/** The readable report. */
export function report(r) {
  if (r.notApplicable) return `agentbox check: ${r.dir}: ${r.notApplicable}; the house checks do not apply (--any runs them anyway)`;
  const lines = [`agentbox check: ${r.dir} (${r.kind === "kit" ? `house stack: ${r.stack}` : r.kind}); rules: ${r.rules.join(", ")}`];
  const byRule = {};
  for (const f of r.findings) {
    lines.push(`  ${f.file}:${f.line}  ${f.rule}  ${f.message}`);
    if (!byRule[f.rule]) { byRule[f.rule] = true; lines.push(`      fix: ${f.fix}`); }
  }
  for (const [rule, why] of Object.entries(r.skipped)) lines.push(`  (${rule} not run: ${why})`);
  lines.push(r.findings.length ? `${r.findings.length} problem(s). Each rule's fix is under its first finding.` : "ok: no problems");
  return lines.join("\n");
}

export const CHECK_HELP = `agentbox check [DIR] [--rule R[,R]] [--json] [--any]

  The house stack's architecture checks, by code (for a project on the house stack: agentbox new, or the starters' shape):
${RULES.map((r) => `    ${r.padEnd(15)} ${WHAT[r]}`).join("\n")}
  Each finding: file:line, the rule, what is wrong, and how to fix it. Exit 1 when there is a problem.
  Build mode runs them as the project's checks: a rule that passed before a GREEN step must still pass after it.`;

/** agentbox check ...: returns the exit code. */
export function checkCmd(argv, { log = console.log } = {}) {
  const rest = [...argv];
  const take = (f, v = true) => { const i = rest.indexOf(f); if (i < 0) return undefined; const x = v ? rest[i + 1] : true; rest.splice(i, v ? 2 : 1); return x; };
  if (rest[0] === "help" || rest.includes("--help")) { log(CHECK_HELP); return 0; }
  const rule = take("--rule"), json = !!take("--json", false), any = !!take("--any", false);
  const rules = rule ? rule.split(",") : RULES;
  const bad = rules.filter((r) => !RULES.includes(r));
  if (bad.length) { log(`agentbox check: unknown rule ${bad.join(", ")} (${RULES.join(", ")})`); return 2; }
  const r = houseChecks(rest[0] ?? process.cwd(), { rules, any });
  log(json ? JSON.stringify(r, null, 1) : report(r));
  return r.findings.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(checkCmd(process.argv.slice(2)));
