// agentbox new: a project from a fake kit (AGENTBOX_KITS_DIR), the way Pi WorkStation's kit/new_project.py lays it out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { newProject, newCmd, titleOf } from "../lib/new.mjs";
import { detect } from "../lib/stack.mjs";
import { tempDir } from "./temp-dir.mjs";

const put = (root, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), t); } };
const read = (p) => readFileSync(p, "utf8");

/** A kits dir with pi-local-harness/kit: starters.json, a web and a static starter, test-core, htmx, Basecoat. */
function fakeKits() {
  const kits = tempDir("agentbox-kits-");
  const kit = join(kits, "pi-local-harness/kit");
  put(kit, {
    "starters.json": JSON.stringify({
      web: { identify: "app/main.py", sample_files: ["app/logic/notes.py", "tests/test_logic.py", "app/main.py", "app/templates/pages/index.html", "SCENARIOS.md"],
        skeleton: ["app/db.py", "static/sw.js", "test-core/"], rename: {} },
      static: { identify: "js/app.mjs", sample_files: ["js/logic/notes.mjs", "index.html", "js/app.mjs", "SCENARIOS.md"], skeleton: ["sw.js"], rename: {} },
    }),
    "libraries.json": JSON.stringify({ libraries: [
      { name: "htmx", folder: "vendor/htmx-4" }, { name: "basecoat", folder: "vendor/basecoat-1" }, { name: "test-core", folder: "vendor/test-core-x" },
      { name: "ui-sdk", folder: "vendor/ui-sdk-0" }] }),
    // UI SDK: its two packages' dist and the import map the kit writes beside them
    "vendor/ui-sdk-0/LICENSE": "Apache-2.0", "vendor/ui-sdk-0/core/LICENSE": "Apache-2.0", "vendor/ui-sdk-0/web/LICENSE": "Apache-2.0",
    "vendor/ui-sdk-0/core/package.json": "{}", "vendor/ui-sdk-0/web/package.json": "{}",
    "vendor/ui-sdk-0/core/dist/index.js": "export {};", "vendor/ui-sdk-0/core/dist/layer.css": "@layer ui-sdk;",
    "vendor/ui-sdk-0/web/dist/agent.js": "export const createAgent = () => ({});", "vendor/ui-sdk-0/web/dist/entries/input.js": "",
    "vendor/ui-sdk-0/core/docs/core.md": "# not copied into projects", "vendor/ui-sdk-0/core/skills/ui-sdk/SKILL.md": "# not copied either",
    "vendor/ui-sdk-0/importmap.json": JSON.stringify({ imports: { "@ui-sdk/core": "core/dist/index.js", "@ui-sdk/web/agent": "web/dist/agent.js", "@ui-sdk/web/input": "web/dist/entries/input.js" } }),
    "vendor/htmx-4/htmx.min.js": "/* htmx */", "vendor/htmx-4/LICENSE": "0BSD",
    "vendor/basecoat-1/css/basecoat.css": "/* basecoat */", "vendor/basecoat-1/js/basecoat.min.js": "/* js */", "vendor/basecoat-1/LICENSE.md": "MIT",
    "vendor/test-core-x/test-core/tools/e2e_coverage.py": "# the checker\n",
    // the web starter: the sample notes feature and the skeleton
    "starter/app/__init__.py": "", "starter/app/logic/__init__.py": "",
    "starter/app/logic/notes.py": "def check_title(t):\n    return t\n",
    "starter/app/main.py": "from app.logic.notes import check_title\n",
    "starter/app/db.py": 'import sqlite3\nfrom dataclasses import dataclass\nfrom pathlib import Path\n\nROOT = Path(__file__)\n\n\n@dataclass(frozen=True)\nclass Note:\n    id: int\n\n\ndef connect(path: Path) -> sqlite3.Connection:\n    return sqlite3.connect(path)\n\n\ndef notes(connection):\n    return []\n\n\ndef add_note(connection, title):\n    return None\n',
    "starter/app/templates/base.html": "<html><head><title>x</title>\n</head><body>{% block content %}{% endblock %}</body></html>",
    "starter/app/templates/pages/index.html": "<button>Add Note</button>",
    "starter/static/manifest.webmanifest": JSON.stringify({ name: "Notes", short_name: "Notes", icons: [] }),
    "starter/static/sw.js": 'const SHELL = ["/", "/static/app.css"];\n',
    "starter/messages/en.json": JSON.stringify({ "app.name": "Notes", "language.en": "English", "notes.add": "Add Note", "error.title_empty": "Write" }),
    "starter/messages/ja.json": JSON.stringify({ "app.name": "Notes", "language.en": "English", "notes.add": "メモを追加", "error.title_empty": "書いて" }),
    "starter/README.md": "# A Pi Workbench project\n\nRun it.\n\nThe notes feature is a sample to replace on the first real request. Keep the skeleton.\n",
    "starter/SCENARIOS.md": "# Scenarios\n\nOne scenario per behaviour.\n\nThe notes scenarios are the starter's sample: replace them.\n\n## Notes\n\n### Scenario: Add a note\n",
    "starter/tests/test_logic.py": "def test_x():\n    pass\n",
    "starter/tests/test_base.py": "def test_base():\n    pass\n",
    "starter/.venv/bin/python": "", "starter/app/__pycache__/x.pyc": "",
    // the static starter
    "starter-static/index.html": "<title>Notes</title>", "starter-static/js/app.mjs": "import './logic/notes.mjs';\n",
    "starter-static/js/logic/notes.mjs": "export const x = 1;\n", "starter-static/js/store.mjs": "export const s = 'notes';\n",
    "starter-static/sw.js": "const SHELL = ['./', 'index.html', 'js/app.mjs', 'js/logic/notes.mjs', 'js/store.mjs'];\n",
    "starter-static/manifest.webmanifest": JSON.stringify({ name: "Notes", short_name: "Notes" }),
    "starter-static/messages/en.json": JSON.stringify({ "app.name": "Notes", "notes.add": "Add Note", "backup.export": "Save" }),
    "starter-static/messages/ja.json": JSON.stringify({ "app.name": "Notes", "notes.add": "追加", "backup.export": "保存" }),
  });
  return kits;
}

const target = (name = "my-shop") => join(tempDir("agentbox-new-"), name);

test("new web: the skeleton without the sample, the name applied, the stack marked, a first commit", () => {
  const kits = fakeKits(), dir = target();
  const r = newProject({ kind: "web", dir, kits });
  assert.equal(r.name, "My Shop");
  // the sample feature is left out; the entry files are the skeleton's small app
  assert.ok(!existsSync(join(dir, "app/logic/notes.py")));
  assert.doesNotMatch(read(join(dir, "tests/test_logic.py")), /notes|check_title/);   // the greeting's test, not the sample's
  assert.match(read(join(dir, "app/main.py")), /def create_app/);
  assert.doesNotMatch(read(join(dir, "app/main.py")), /notes/);
  assert.match(read(join(dir, "tests/e2e/test_app_e2e.py")), /def test_open_the_app_and_see_its_name/);
  assert.match(read(join(dir, "SCENARIOS.md")), /One scenario per behaviour[\s\S]*### Scenario: Open the app and see its name/);
  assert.doesNotMatch(read(join(dir, "SCENARIOS.md")), /starter's sample|Add a note/);
  // the skeleton is kept, the sample's records go from the data module
  assert.ok(existsSync(join(dir, "tests/test_base.py")) && existsSync(join(dir, "app/templates/base.html")));
  const db = read(join(dir, "app/db.py"));
  assert.match(db, /def connect/); assert.doesNotMatch(db, /class Note|def notes|def add_note|dataclass/);
  // caches and virtualenvs are not copied
  assert.ok(!existsSync(join(dir, ".venv")) && !existsSync(join(dir, "app/__pycache__")));
  // test-core and the pinned libraries, as new_project.py copies them
  assert.ok(existsSync(join(dir, "test-core/tools/e2e_coverage.py")));
  assert.equal(read(join(dir, "static/htmx.min.js")), "/* htmx */");
  assert.ok(existsSync(join(dir, "static/basecoat.min.js")) && existsSync(join(dir, "vendor/basecoat/css/basecoat.css")));
  // the name
  assert.equal(JSON.parse(read(join(dir, "static/manifest.webmanifest"))).name, "My Shop");
  const en = JSON.parse(read(join(dir, "messages/en.json"))), ja = JSON.parse(read(join(dir, "messages/ja.json")));
  assert.deepEqual(Object.keys(en), ["app.name", "language.en", "greet.name", "greet.submit", "greet.hello", "greet.empty"]);
  assert.equal(en["app.name"], "My Shop"); assert.equal(ja["greet.hello"], "こんにちは、{name}さん！");
  assert.deepEqual(Object.keys(ja), Object.keys(en));
  assert.match(read(join(dir, "README.md")), /^# My Shop\n/);
  assert.doesNotMatch(read(join(dir, "README.md")), /notes feature is a sample/);
  // the marker and what the harness makes of it
  assert.deepEqual(JSON.parse(read(join(dir, ".agentbox/stack.json"))), { stack: "web", from: "unknown", kit: "pi-local-harness", sample: false });
  const s = detect(dir);
  assert.equal(s.kind, "kit"); assert.equal(s.stack, "web");
  assert.ok(s.checks.some((c) => /house-checks\.mjs" --rule logic-effects/.test(c)));
  // git: one commit with everything, the marker included
  assert.ok(r.committed);
  assert.equal(execFileSync("git", ["-C", dir, "rev-list", "--count", "HEAD"], { encoding: "utf8" }).trim(), "1");
  assert.match(execFileSync("git", ["-C", dir, "ls-files"], { encoding: "utf8" }), /\.agentbox\/stack\.json/);
  assert.equal(execFileSync("git", ["-C", dir, "status", "--porcelain"], { encoding: "utf8" }).trim(), "");
});

test("new web --sample: the starter's sample feature is kept, renamed", () => {
  const kits = fakeKits(), dir = target("notes-plus");
  newProject({ kind: "web", dir, kits, sample: true, name: "Notes Plus", git: false });
  assert.ok(existsSync(join(dir, "app/logic/notes.py")) && existsSync(join(dir, "tests/test_logic.py")));
  assert.equal(read(join(dir, "app/main.py")), "from app.logic.notes import check_title\n");
  const en = JSON.parse(read(join(dir, "messages/en.json")));
  assert.equal(en["app.name"], "Notes Plus"); assert.equal(en["notes.add"], "Add Note");
  assert.equal(JSON.parse(read(join(dir, ".agentbox/stack.json"))).sample, true);
  assert.ok(!existsSync(join(dir, ".git")));
});

test("new static: the cache list loses the sample's files, the page is the skeleton's", () => {
  const kits = fakeKits(), dir = target("pad");
  newProject({ kind: "static", dir, kits, git: false });
  const sw = read(join(dir, "sw.js"));
  assert.doesNotMatch(sw, /notes\.mjs/);
  assert.match(sw, /'index\.html'/); assert.match(sw, /'js\/app\.mjs'/);   // the stubs replace these: still cached
  assert.match(read(join(dir, "index.html")), /<title>Pad<\/title>/);
  assert.match(read(join(dir, "js/app.mjs")), /data-t/);
  assert.match(read(join(dir, "tests/e2e/app.e2e.test.mjs")), /test\('Open the app and see its name'/);
  assert.deepEqual(Object.keys(JSON.parse(read(join(dir, "messages/en.json")))), ["app.name", "greet.name", "greet.submit", "greet.hello", "greet.empty"]);
  assert.doesNotMatch(read(join(dir, "js/store.mjs")), /'notes'/);
  assert.equal(detect(dir).stack, "static");
});

test("new web: UI SDK's web components with the agent bridge, an import map in base.html, htmx for the round-trip", () => {
  const kits = fakeKits(), dir = target("greeter");
  newProject({ kind: "web", dir, kits, git: false });
  // the two packages' dist, licences and the import map; not the docs or skills (they stay in the kit for kit_search)
  for (const f of ["static/ui-sdk/LICENSE", "static/ui-sdk/importmap.json", "static/ui-sdk/core/dist/layer.css", "static/ui-sdk/web/dist/agent.js", "static/ui-sdk/web/LICENSE"])
    assert.ok(existsSync(join(dir, f)), f);
  assert.ok(!existsSync(join(dir, "static/ui-sdk/core/docs")) && !existsSync(join(dir, "static/ui-sdk/core/skills")));
  const base = read(join(dir, "app/templates/base.html"));
  const map = JSON.parse(base.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;
  assert.deepEqual(map, { "@ui-sdk/core": "/static/ui-sdk/core/dist/index.js", "@ui-sdk/web/agent": "/static/ui-sdk/web/dist/agent.js", "@ui-sdk/web/input": "/static/ui-sdk/web/dist/entries/input.js" });
  assert.ok(base.indexOf("importmap") < base.indexOf('src="/static/ui.mjs"') && base.indexOf('src="/static/ui.mjs"') < base.indexOf("</head>"), "the map comes before the module, in the head");
  assert.match(base, /layer\.css/);
  // the bridge is created before the components are imported
  const ui = read(join(dir, "static/ui.mjs"));
  assert.ok(ui.indexOf("./agent.mjs") < ui.indexOf("@ui-sdk/web/input"));
  assert.match(read(join(dir, "static/agent.mjs")), /window\.uiAgent = createAgent\(\)/);
  const page = read(join(dir, "app/templates/pages/index.html"));
  assert.match(page, /hx-post="\/greet"/); assert.match(page, /<ui-input><input/); assert.match(page, /<ui-button><button type="submit"/);
  assert.doesNotMatch(page + ui, /react/i);
  assert.match(read(join(dir, "app/main.py")), /@app\.post\("\/greet"/);
  assert.match(read(join(dir, "app/logic/greeting.py")), /def clean_name/);
  // the scenarios and their e2e tests, the agent's included
  const scenarios = read(join(dir, "SCENARIOS.md")), e2e = read(join(dir, "tests/e2e/test_app_e2e.py"));
  for (const [title, fn] of [["Greet someone", "test_greet_someone"], ["An agent greets someone through the UI bridge", "test_an_agent_greets_someone_through_the_ui_bridge"]]) {
    assert.match(scenarios, new RegExp(`### Scenario: ${title}\n`)); assert.match(e2e, new RegExp(`def ${fn}\\(`));
  }
  assert.match(e2e, /window\.uiAgent\.snapshot\(\)/); assert.match(e2e, /action: 'press'/);
  assert.match(read(join(dir, "static/sw.js")), /"\/static\/ui\.mjs"/);
});

test("new static: the import map in index.html, the bridge first in app.mjs, the greeting a pure function, serve.py", () => {
  const kits = fakeKits(), dir = target("pad");
  newProject({ kind: "static", dir, kits, git: false });
  const page = read(join(dir, "index.html"));
  assert.doesNotMatch(page, /__UI_SDK_IMPORTMAP__/);
  const map = JSON.parse(page.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;
  assert.equal(map["@ui-sdk/web/agent"], "./vendor/ui-sdk/web/dist/agent.js");
  assert.ok(existsSync(join(dir, "vendor/ui-sdk/web/dist/agent.js")) && existsSync(join(dir, "vendor/ui-sdk/core/dist/layer.css")));
  assert.match(page, /<ui-field[\s\S]*<ui-input><input[\s\S]*<ui-button>/);
  const app = read(join(dir, "js/app.mjs"));
  assert.ok(app.indexOf("./agent.mjs") < app.indexOf("@ui-sdk/web/field"), "the bridge is created before the components connect");
  assert.match(read(join(dir, "js/ui-sdk.d.ts")), /interface Window \{ uiAgent/);
  assert.match(read(join(dir, "js/logic/greeting.mjs")), /export const greet/);
  for (const f of ["tests/greeting.test.mjs", "tests/ui-sdk.test.mjs", "serve.py"]) assert.ok(existsSync(join(dir, f)), f);
  assert.match(read(join(dir, "tests/e2e/app.e2e.test.mjs")), /test\('An agent greets someone through the UI bridge'/);
  assert.match(read(join(dir, "sw.js")), /'js\/agent\.mjs'/);
  assert.deepEqual(Object.keys(JSON.parse(read(join(dir, "messages/ja.json")))), ["app.name", "greet.name", "greet.submit", "greet.hello", "greet.empty"]);
});

test("new: a kit without UI SDK is refused for web and static (sync the kit's branch), before anything is written", () => {
  const kits = fakeKits(), lib = join(kits, "pi-local-harness/kit/libraries.json");
  writeFileSync(lib, JSON.stringify({ libraries: JSON.parse(read(lib)).libraries.filter((l) => l.name !== "ui-sdk") }));
  const dir = target();
  assert.throws(() => newProject({ kind: "web", dir, kits }), /no UI SDK.*AGENTBOX_KITS_REF/);
  assert.ok(!existsSync(dir));
  newProject({ kind: "web", dir, kits, sample: true, git: false });   // the starter's own sample needs no UI SDK
});

test("new: a non-empty folder, an unknown kind or a missing kit is refused", () => {
  const kits = fakeKits(), dir = target();
  mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "x.txt"), "mine");
  assert.throws(() => newProject({ kind: "web", dir, kits }), /not empty/);
  assert.equal(read(join(dir, "x.txt")), "mine");
  assert.throws(() => newProject({ kind: "react", dir: target(), kits }), /unknown kind/);
  assert.throws(() => newProject({ kind: "tui", dir: target(), kits }), /no tui starter.*agentbox kits sync/);
  assert.equal(titleOf("/x/my_cool-app"), "My Cool App");
});

test("agentbox new (the command): the kits from AGENTBOX_KITS_DIR; prints how to run and test it", () => {
  const kits = fakeKits(), dir = target("todo");
  const before = process.env.AGENTBOX_KITS_DIR;
  process.env.AGENTBOX_KITS_DIR = kits;
  try {
    const said = [], errs = [];
    assert.equal(newCmd(["web", dir, "--name", "Todo List", "--no-git"], { log: (s) => said.push(s), err: (s) => errs.push(s) }), 0);
    const out = said.join("\n");
    assert.match(out, /Todo List: a new web project/);
    assert.match(out, /uvicorn app\.main:app/); assert.match(out, /pytest/); assert.match(out, /agentbox check/);
    assert.equal(newCmd(["web", dir], { log: () => {}, err: (s) => errs.push(s) }), 1);
    assert.match(errs.join("\n"), /not empty/);
    assert.equal(newCmd(["vue"], { log: () => {}, err: (s) => errs.push(s) }), 1);
    assert.match(errs.at(-1), /agentbox new KIND/);
  } finally {
    if (before === undefined) delete process.env.AGENTBOX_KITS_DIR; else process.env.AGENTBOX_KITS_DIR = before;
  }
});
