// agentbox check: the house stack's architecture checks on small fixture projects (Python and JavaScript).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { houseChecks, checkCmd, report, blank, RULES } from "../lib/house-checks.mjs";
import { detect } from "../lib/stack.mjs";
import { runChecks, build } from "../lib/build.mjs";
import { tempDir } from "./temp-dir.mjs";

const put = (root, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), t); } };
function project(files, stack = "web") {
  const dir = tempDir("house-");
  put(dir, { ...(stack ? { ".agentbox/stack.json": JSON.stringify({ stack }) } : {}), ...files });
  return dir;
}
const rules = (r) => r.findings.map((f) => `${f.file}:${f.line} ${f.rule}`);

test("a clean house project: no problem, exit 0", () => {
  const dir = project({
    "app/logic/cart.py": "from toolz import assoc\n\ndef add_item(cart: dict, item: dict, now: str) -> dict:\n    return assoc(cart, 'items', [*cart['items'], item])\n\ndef total_cents(items: list) -> int:\n    xs = list(items)\n    xs.sort()\n    return sum(i['price_cents'] for i in xs)\n",
    "js/logic/cart.mjs": "export const addItem = (cart, item) => ({ ...cart, items: [...cart.items, item] });\nexport function sorted(xs) {\n  const ys = [...xs];\n  ys.push(0);\n  return xs.slice().sort();\n}\n// Date.now() in a comment\nconst s = 'Math.random()';\nexport const priceCents = 999;\n",
    "app/main.py": "from datetime import datetime\nnow = datetime.now()\n",   // effects at the edge are fine
    "migrations/001-items.sql": "CREATE TABLE items (id INTEGER, price_cents INTEGER NOT NULL, weight REAL);\n",
  });
  const r = houseChecks(dir);
  assert.deepEqual(rules(r), []);
  assert.match(report(r), /ok: no problems/);
  assert.equal(checkCmd([dir], { log: () => {} }), 0);
});

test("logic-effects and logic-mutation, Python: the clock, randomness, I/O and changed arguments, by line", () => {
  const dir = project({
    "app/logic/cart.py": [
      "from datetime import datetime",                  // 1
      "import random",                                  // 2
      "",                                               // 3
      "def add_item(cart: dict, item, n: int) -> dict:", // 4
      "    cart['items'].append(item)",                 // 5
      "    cart['at'] = datetime.now()",                // 6
      "    item.qty += 1",                              // 7
      "    del cart['old']",                            // 8
      "    print(n)",                                   // 9
      "    return cart",                                // 10
      "",
      "def pick(xs):",                                  // 12
      "    return random.choice(xs)",                   // 13
      "",
      "def copy_first(xs):",                            // 15
      "    xs = list(xs)",                              // 16
      "    xs.append(1)",                               // 17 a copy: fine
      "    return xs",
    ].join("\n"),
  });
  const r = houseChecks(dir, { rules: ["logic-effects", "logic-mutation"] });
  assert.deepEqual(rules(r).sort(), ["app/logic/cart.py:2 logic-effects", "app/logic/cart.py:5 logic-mutation", "app/logic/cart.py:6 logic-effects",
    "app/logic/cart.py:6 logic-mutation", "app/logic/cart.py:7 logic-mutation", "app/logic/cart.py:8 logic-mutation", "app/logic/cart.py:9 logic-effects",
    "app/logic/cart.py:13 logic-effects"].sort());
  assert.ok(r.findings.every((f) => f.fix && f.message));
  assert.match(r.findings.find((f) => f.line === 7).message, /item\.qty.*argument item/);
});

test("logic-effects and logic-mutation, JavaScript: only code counts (not comments or strings)", () => {
  const dir = project({
    "js/logic/cart.mjs": [
      "import { readFileSync } from 'node:fs';",        // 1
      "import { openStore } from '../store.mjs';",      // 2
      "export function addItem(cart, item) {",          // 3
      "  cart.items.push(item);",                       // 4
      "  cart.total += item.priceCents;",               // 5
      "  return cart;",
      "}",
      "export const touch = (order) => { order.at = Date.now(); return order; };", // 8
      "export const shuffle = xs => xs.sort(() => Math.random() - 0.5);",          // 9
      "export const strip = ({ tags }) => { delete tags.x; return tags; };",       // 10
      "export const merge = (a, b) => Object.assign(a, b);",                       // 11
      "export const fine = (a, b) => Object.assign({}, a, b);",                    // 12
      "// fetch('/x') and localStorage in a comment",                              // 13
      "const msg = \"document.title = 'x'\";",                                     // 14
      "export const bump = (n) => { n = n + 1; return n; };",                      // 15 a rebound parameter
    ].join("\n"),
    "js/app.mjs": "localStorage.setItem('x', Date.now());\n",   // the edge: fine
  }, "static");
  const r = houseChecks(dir, { rules: ["logic-effects", "logic-mutation"] });
  assert.deepEqual(rules(r), ["js/logic/cart.mjs:1 logic-effects", "js/logic/cart.mjs:2 logic-effects", "js/logic/cart.mjs:4 logic-mutation",
    "js/logic/cart.mjs:5 logic-mutation", "js/logic/cart.mjs:8 logic-effects", "js/logic/cart.mjs:8 logic-mutation", "js/logic/cart.mjs:9 logic-effects",
    "js/logic/cart.mjs:9 logic-mutation", "js/logic/cart.mjs:10 logic-mutation", "js/logic/cart.mjs:11 logic-mutation"]);
});

test("money-float: annotations, literals, parseFloat and REAL columns, where the name says money", () => {
  const dir = project({
    "app/models.py": "from dataclasses import dataclass\n\n@dataclass\nclass Item:\n    price: float\n    weight: float\n    total_cents: int\n\ndef unit_cost(x) -> float:\n    return 1.0\n\nfee = 0.5\nratio = 0.5\nd = {'amount': 1.25}\n",
    "js/logic/money.mjs": "export const item = { priceCents: 9.99, ratio: 0.5 };\nlet amount = parseFloat(input);\nconst count = 1.5;\n",
    "migrations/001.sql": "CREATE TABLE orders (id INTEGER,\n  amount REAL,\n  total_price NUMERIC,\n  weight REAL);\n",
  });
  const r = houseChecks(dir, { rules: ["money-float"] });
  assert.deepEqual(rules(r), ["app/models.py:5 money-float", "app/models.py:9 money-float", "app/models.py:12 money-float", "app/models.py:14 money-float",
    "js/logic/money.mjs:1 money-float", "js/logic/money.mjs:2 money-float", "migrations/001.sql:2 money-float", "migrations/001.sql:3 money-float"]);
  assert.match(r.findings[0].fix, /integer cents/);
});

test("no-framework: a framework in package.json, a CDN script or an import", () => {
  const dir = project({
    "package.json": JSON.stringify({ dependencies: { react: "19", lodash: "4" }, devDependencies: { vitest: "3" } }, null, 1),
    "index.html": '<script src="https://unpkg.com/vue@3/dist/vue.global.js"></script>\n<script src="vendor/htmx.min.js"></script>\n',
    "js/app.mjs": "import { createApp } from 'vue';\n",
    "requirements.txt": "fastapi\nflask==3.0\n",
  }, "static");
  const r = houseChecks(dir, { rules: ["no-framework"] });
  assert.deepEqual(rules(r), ["index.html:1 no-framework", "js/app.mjs:1 no-framework", "package.json:3 no-framework", "requirements.txt:2 no-framework"]);
});

test("e2e-coverage: test-core's checker, its findings mapped back to the templates", () => {
  // the project's own copy of the tool (the starters vendor test-core/): a stand-in that reports one untested control
  const dir = project({
    "app/templates/pages/index.html": '<h1>{{ t("app.name") }}</h1>\n<button>{{ t("cart.add") }}</button>\n',
    "messages/en.json": JSON.stringify({ "app.name": "Shop", "cart.add": "Add to Cart" }),
    "tests/e2e/test_shop_e2e.py": "def test_open(page):\n    page.goto('/')\n",
    "test-core/tools/e2e_coverage.py": `import json, sys
args = sys.argv[1:]
pages = args[args.index("--pages") + 1:args.index("--tests")]
text = open(pages[0]).read()
assert "Add to Cart" in text, "the template's t() keys are replaced by their English text"
print(json.dumps({"ok": False, "controls": [], "untested": [{"control": 'button "Add to Cart"', "where": pages[0] + ":2"}],
  "orphans": [{"reference": "get_by_role('button', name='Remove')", "where": args[-2] + ":2", "test": "test_open"}]}))
sys.exit(1)
`,
  });
  const r = houseChecks(dir, { rules: ["e2e-coverage"] });
  assert.deepEqual(rules(r), ["app/templates/pages/index.html:2 e2e-coverage", "tests/e2e/test_shop_e2e.py:2 e2e-coverage"]);
  assert.match(r.findings[0].message, /button "Add to Cart" is not used by any e2e test/);
  assert.match(r.findings[1].fix, /restore the control/);
  // no e2e tests: the rule does not apply (and passes)
  const none = project({ "app/templates/pages/index.html": "<button>x</button>", "test-core/tools/e2e_coverage.py": "raise SystemExit(9)" });
  const n = houseChecks(none, { rules: ["e2e-coverage"] });
  assert.deepEqual(n.findings, []); assert.match(n.skipped["e2e-coverage"], /no e2e tests/);
});

const realTool = join(process.env.AGENTBOX_KITS_DIR || join(homedir(), ".local/share/agentbox-kits"), "test-core/tools/e2e_coverage.py");
test("e2e-coverage with test-core's real checker (when the kits are synced)", { skip: !existsSync(realTool) && "no synced test-core" }, () => {
  const dir = project({
    "index.html": '<h1 data-t="app.name">Shop</h1>\n<button data-t="cart.add">Add to Cart</button>\n<button data-t="cart.clear">Clear</button>\n',
    "messages/en.json": JSON.stringify({ "app.name": "Shop", "cart.add": "Add to Cart", "cart.clear": "Clear" }),
    "tests/e2e/shop.e2e.test.mjs": "test('Add an item', async () => { await page.getByRole('button', { name: 'Add to Cart' }).click(); });\n",
  }, "static");
  const r = houseChecks(dir, { rules: ["e2e-coverage"] });
  assert.deepEqual(rules(r), ["index.html:3 e2e-coverage"]);
  assert.match(r.findings[0].message, /Clear/);
});

test("a legacy project: the house checks do not apply (exit 0); --any runs them", () => {
  const dir = project({ "src/logic/x.js": "export const f = (a) => { a.x = 1; };\n", "package.json": JSON.stringify({ dependencies: { react: "19" } }) }, null);
  assert.equal(detect(dir).kind, "legacy");
  assert.ok(!detect(dir).checks.some((c) => /house-checks/.test(c)));
  const r = houseChecks(dir);
  assert.match(r.notApplicable, /legacy/);
  assert.equal(checkCmd([dir], { log: () => {} }), 0);
  assert.equal(checkCmd([dir, "--any", "--rule", "logic-mutation"], { log: () => {} }), 1);
  assert.equal(checkCmd([dir, "--rule", "nope"], { log: () => {} }), 2);
});

test("detect: a house project's checks hold one command per rule, and each runs as a check", () => {
  const dir = project({ "app/logic/x.py": "def f(a):\n    a.append(1)\n" });
  const cmds = detect(dir).checks.filter((c) => /house-checks/.test(c));
  assert.equal(cmds.length, RULES.length);
  const res = runChecks(dir, cmds, 60);
  assert.deepEqual(Object.entries(res).map(([c, x]) => [c.split("--rule ")[1], x.pass]),
    [["e2e-coverage", true], ["logic-effects", true], ["logic-mutation", false], ["money-float", true], ["no-framework", true]]);
  assert.match(Object.values(res)[2].out, /app\/logic\/x\.py:2 {2}logic-mutation[\s\S]*fix: return a new value/);
});

test("build: in a house project, GREEN that breaks a house rule is sent back with the finding", async () => {
  const dir = project({ "app/__init__.py": "", "app/logic/__init__.py": "", "app/logic/mathx.py": "" });
  const PLAN = { goal: "math", test_command: "python3 -m unittest -q", todos: [{ id: "t1", title: "add", spec: "add(a, b) returns a + b", files: ["app/logic/mathx.py"] }] };
  const calls = [];
  let n = 0;
  const steps = {
    explore: () => put(dir, { ".agentbox/build/context.md": "# math\n" }),
    reuse: () => put(dir, { ".agentbox/build/reuse.json": JSON.stringify({ needs: [{ need: "add", searched: ["kit_search add"], choice: { kind: "write", why: "one line" } }] }) }),
    plan: () => put(dir, { ".agentbox/build/plan.json": JSON.stringify(PLAN) }),
    red: () => put(dir, { "test_t1.py": "import unittest\nfrom app.logic.mathx import add\nclass T(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n" }),
    green: () => { n++; put(dir, { "app/logic/mathx.py": n === 1 ? "import random\n\ndef add(a, b):\n    return a + b + 0 * random.random()\n" : "def add(a, b):\n    return a + b\n" }); },
  };
  const agent = async (prompt, o) => {
    calls.push({ phase: o.phase, prompt });
    if (o.phase.startsWith("judge-")) return '{"verdict": "ok", "issues": []}';
    steps[o.phase]?.();
    return "done";
  };
  const st = await build({ dir, request: "add numbers", agent, opts: { finalReview: false } });
  assert.equal(st.todos[0].state, "done");
  assert.equal(n, 2);
  assert.match(calls.filter((c) => c.phase === "green")[1].prompt, /logic-effects[\s\S]*imports random/);
});

test("blank: comments and string contents become spaces, lines kept", () => {
  const src = "a = 'x // y'; // c\n/* d\n e */ b = `t ${1}`;\n";
  const b = blank(src);
  assert.equal(b.length, src.length);
  assert.equal(b.split("\n").length, src.split("\n").length);
  assert.doesNotMatch(b, /x|y|c|d|e|t/);
  assert.match(b, /a = ' {6}';/);
});
