// What kind of project this is, decided by code (not by the model), so the harness knows which way to work
// (owner, 2026-12-07): a NEW project, or one already on OUR stack, uses the house stack and every kit shortcut; a LEGACY
// project (anything else) is learned first and its own practices are followed.
//
//   detect(dir) -> { kind: "new" | "kit" | "legacy", stack, languages, frameworks, tests, checks, evidence }
//
// "kit" stacks are the ones the kits are built for (docs/stack-and-reuse.md): "web" (Python, FastAPI, server-rendered
// HTML with htmx), "static" (no server, no build step: ES modules, HTML, a service worker) and "tui" (a Python terminal
// app). A project started by the harness carries .agentbox/stack.json, which wins over guessing.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

// the house stack's architecture checks (lib/house-checks.mjs: agentbox check), one command per rule, so build mode's
// GREEN guard keeps each rule that passed before passing on its own
export const HOUSE_RULES = ["e2e-coverage", "logic-effects", "logic-mutation", "money-float", "no-framework"];
const HOUSE_CHECKS = fileURLToPath(new URL("./house-checks.mjs", import.meta.url));
export const houseCheckCommands = () => HOUSE_RULES.map((r) => `${JSON.stringify(process.execPath)} ${JSON.stringify(HOUSE_CHECKS)} --rule ${r}`);

const IGNORE = new Set([".git", ".agentbox", "node_modules", ".venv", "venv", "__pycache__", ".pytest_cache", "dist", "build",
  ".next", "target", "vendor", ".idea", ".vscode", "coverage"]);
const NOT_SOURCE = /^(readme|license|licence|changelog|contributing|notice|\.gitignore|\.gitattributes|\.ds_store|agents\.md|claude\.md)(\.|$)/i;
const LANG = { ".py": "python", ".js": "javascript", ".mjs": "javascript", ".cjs": "javascript", ".ts": "typescript", ".tsx": "typescript",
  ".jsx": "javascript", ".go": "go", ".rs": "rust", ".rb": "ruby", ".java": "java", ".kt": "kotlin", ".swift": "swift", ".php": "php",
  ".cs": "csharp", ".cpp": "c++", ".cc": "c++", ".c": "c", ".scala": "scala", ".ex": "elixir", ".dart": "dart", ".vue": "vue", ".svelte": "svelte" };

function walk(dir, depth = 0, out = [], limit = 4000) {
  if (depth > 6 || out.length >= limit) return out;
  let names;
  try { names = readdirSync(dir); } catch { return out; }
  for (const n of names) {
    if (IGNORE.has(n)) continue;
    const p = join(dir, n);
    let s;
    try { s = statSync(p); } catch { continue; }
    if (s.isDirectory()) walk(p, depth + 1, out, limit);
    else out.push(p);
    if (out.length >= limit) break;
  }
  return out;
}

const read = (p) => { try { return readFileSync(p, "utf8"); } catch { return ""; } };
const json = (p) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; } };

export function detect(dir) {
  const files = walk(dir).map((p) => p.slice(dir.length + 1));
  const evidence = [];
  const marker = json(join(dir, ".agentbox/stack.json"));
  const source = files.filter((f) => !NOT_SOURCE.test(f.split("/").pop()) && !f.startsWith("docs/"));
  const count = {};
  for (const f of source) { const l = LANG[extname(f).toLowerCase()]; if (l) count[l] = (count[l] || 0) + 1; }
  const languages = Object.entries(count).sort((a, b) => b[1] - a[1]).map(([l]) => l);

  const pkg = json(join(dir, "package.json")) || {};
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const py = read(join(dir, "pyproject.toml")) + "\n" + read(join(dir, "requirements.txt")) + "\n" + read(join(dir, "requirements-dev.txt"));
  const has = (re) => re.test(py);
  const frameworks = [];
  const fw = (name, yes) => { if (yes) frameworks.push(name); };
  fw("fastapi", has(/\bfastapi\b/i)); fw("django", has(/\bdjango\b/i)); fw("flask", has(/\bflask\b/i));
  fw("htmx", files.some((f) => /htmx(\.min)?\.js$/.test(f)) || files.filter((f) => /\.(html|jinja2?|j2)$/.test(f)).some((f) => /hx-(get|post|put|patch|delete|swap|target)=/.test(read(join(dir, f)))));
  fw("toolz", has(/\btoolz\b/i)); fw("lodash/fp", "lodash" in deps || files.some((f) => /lodash/.test(f) && f.startsWith("vendor/")));
  for (const k of ["react", "next", "vue", "svelte", "@angular/core", "express", "fastify", "hono", "solid-js", "preact", "astro", "nuxt", "remix"]) fw(k, k in deps);
  fw("rails", existsSync(join(dir, "Gemfile")) && /rails/.test(read(join(dir, "Gemfile"))));
  fw("go", existsSync(join(dir, "go.mod"))); fw("cargo", existsSync(join(dir, "Cargo.toml")));

  // how its tests run and what checks it already has: the project's own, used for a legacy project and kept for ours
  const tests = [];
  if (pkg.scripts?.test && !/no test specified/.test(pkg.scripts.test)) tests.push("npm test");
  if (has(/\bpytest\b/) || existsSync(join(dir, "pytest.ini")) || existsSync(join(dir, "conftest.py"))) tests.push("python3 -m pytest -q");
  else if (files.some((f) => /(^|\/)test_.*\.py$|_test\.py$/.test(f))) tests.push("python3 -m unittest discover -v");
  if (existsSync(join(dir, "go.mod"))) tests.push("go test ./...");
  if (existsSync(join(dir, "Cargo.toml"))) tests.push("cargo test");
  if (!tests.length && files.some((f) => /\.test\.(mjs|js)$/.test(f))) tests.push("node --test");
  const checks = [];
  if (pkg.scripts?.lint) checks.push("npm run lint");
  else if (files.some((f) => /^(\.eslintrc(\..*)?|eslint\.config\.(m?js|cjs))$/.test(f))) checks.push("npx eslint .");
  if (has(/\[tool\.ruff/) || existsSync(join(dir, "ruff.toml"))) checks.push("ruff check .");
  if (has(/\[tool\.mypy/) || existsSync(join(dir, "mypy.ini"))) checks.push("mypy .");
  if (existsSync(join(dir, "tsconfig.json")) && pkg.scripts?.typecheck) checks.push("npm run typecheck");

  let kind, stack = null;
  if (marker?.stack) {
    kind = "kit"; stack = marker.stack; evidence.push(".agentbox/stack.json names the stack");
  } else if (!source.length) {
    kind = "new"; evidence.push("no source files yet");
  } else if (existsSync(join(dir, "app/main.py")) && frameworks.includes("fastapi") && frameworks.includes("htmx")) {
    kind = "kit"; stack = "web"; evidence.push("app/main.py with FastAPI and htmx: the house web stack");
  } else if (existsSync(join(dir, "js/app.mjs")) && existsSync(join(dir, "index.html")) && !pkg.dependencies && !frameworks.some((f) => ["react", "vue", "svelte", "next", "@angular/core"].includes(f))) {
    kind = "kit"; stack = "static"; evidence.push("js/app.mjs + index.html, no framework or build step: the house static stack");
  } else if (existsSync(join(dir, "test-core")) || existsSync(join(dir, "vendor/coding-core"))) {
    kind = "kit"; stack = languages[0] === "python" ? "web" : "static"; evidence.push("the project vendors the house kits");
  } else {
    kind = "legacy";
    evidence.push(`existing code: ${languages.slice(0, 3).join(", ") || "no known language"}${frameworks.length ? `, ${frameworks.join(", ")}` : ""}`);
  }
  if (kind === "kit") checks.push(...houseCheckCommands());   // agentbox check, rule by rule
  return { kind, stack, languages, frameworks, tests, checks, files: source.length, evidence };
}

/** The rules for the model, by kind of project (the system prompt and build mode's prompts). */
export function policy(s) {
  const reuse = `REUSE FIRST. Before you write any feature, look for an existing solution and use it instead of inventing one:
1. the local kits (kit_search): tested recipes, UI blocks, starters and libraries already chosen and pinned;
2. then online (prior_art, web_search): a maintained library or project that already does it (check its licence:
   MIT, BSD, Apache-2.0, ISC, 0BSD, MPL-2.0 are fine; ask about anything else) and pull it in.
Write it yourself only when nothing fits, and say what you searched. Make it work first; make it fast later, when asked.`;
  if (s.kind === "legacy") return `${reuse}

THIS IS AN EXISTING PROJECT (${s.evidence.join("; ")}). Learn it before you change it: its layout, its frameworks
(${[...s.languages.slice(0, 3), ...s.frameworks].join(", ") || "read the code"}), how its tests run (${s.tests.join(" / ") || "find out"}),
its checks (${s.checks.join(" / ") || "none found"}), its naming, error handling and test style. Follow its practices,
even where the house stack would do it differently. Add a library only when the project has no equivalent already;
do not bring the house stack or kits into it unless the project already uses them.`;
  return `${reuse}

${s.kind === "new" ? "THIS IS A NEW PROJECT: start it on the house stack" : `THIS PROJECT IS ON THE HOUSE STACK (${s.stack}): keep using it`}, with
every kit shortcut (kit_search finds them):
- web app: Python + FastAPI, server-rendered HTML with htmx (partials swapped in, no SPA framework), SQLite, the web starter;
  static app (no server): ES modules, no build step, the static starter; terminal app: the tui starter;
- code: pure functions for the logic (toolz in Python, lodash/fp in JavaScript: coding-core recipes), effects (I/O, time,
  network, storage) at the edges, data validated at the boundaries, integer cents for money, injected time;
- UI: copy the App Blocks and visual-core components (markup, texts, states) instead of designing them;
- tests: test-core recipes (pytest / Vitest / Playwright), test-first, one end-to-end test per scenario;
- checks: \`agentbox check\` (every control has an e2e step, logic modules pure and never changing their arguments,
  money in integer cents, no other framework) runs after your changes, like the tests: run it before you finish;
- the ready-made features: link-core (secrets in links), p2p-core (multiplayer), gaming-core (browser games), jp-core (Japanese).
Do not spend time on technical choices the stack already made.`;
}
