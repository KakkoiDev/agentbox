// agentbox new: a project from a fake kit (AGENTBOX_KITS_DIR), the way Pi WorkStation's kit/new_project.py lays it out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { newProject, newCmd, titleOf } from "../lib/new.mjs";
import { detect } from "../lib/stack.mjs";

const put = (root, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), t); } };
const read = (p) => readFileSync(p, "utf8");

/** A kits dir with pi-local-harness/kit: starters.json, a web and a static starter, test-core, htmx, Basecoat. */
function fakeKits() {
  const kits = mkdtempSync(join(tmpdir(), "agentbox-kits-"));
  const kit = join(kits, "pi-local-harness/kit");
  put(kit, {
    "starters.json": JSON.stringify({
      web: { identify: "app/main.py", sample_files: ["app/logic/notes.py", "tests/test_logic.py", "app/main.py", "app/templates/pages/index.html", "SCENARIOS.md"],
        skeleton: ["app/db.py", "static/sw.js", "test-core/"], rename: {} },
      static: { identify: "js/app.mjs", sample_files: ["js/logic/notes.mjs", "index.html", "js/app.mjs", "SCENARIOS.md"], skeleton: ["sw.js"], rename: {} },
    }),
    "libraries.json": JSON.stringify({ libraries: [
      { name: "htmx", folder: "vendor/htmx-4" }, { name: "basecoat", folder: "vendor/basecoat-1" }, { name: "test-core", folder: "vendor/test-core-x" }] }),
    "vendor/htmx-4/htmx.min.js": "/* htmx */", "vendor/htmx-4/LICENSE": "0BSD",
    "vendor/basecoat-1/css/basecoat.css": "/* basecoat */", "vendor/basecoat-1/js/basecoat.min.js": "/* js */", "vendor/basecoat-1/LICENSE.md": "MIT",
    "vendor/test-core-x/test-core/tools/e2e_coverage.py": "# the checker\n",
    // the web starter: the sample notes feature and the skeleton
    "starter/app/__init__.py": "", "starter/app/logic/__init__.py": "",
    "starter/app/logic/notes.py": "def check_title(t):\n    return t\n",
    "starter/app/main.py": "from app.logic.notes import check_title\n",
    "starter/app/db.py": 'import sqlite3\nfrom dataclasses import dataclass\nfrom pathlib import Path\n\nROOT = Path(__file__)\n\n\n@dataclass(frozen=True)\nclass Note:\n    id: int\n\n\ndef connect(path: Path) -> sqlite3.Connection:\n    return sqlite3.connect(path)\n\n\ndef notes(connection):\n    return []\n\n\ndef add_note(connection, title):\n    return None\n',
    "starter/app/templates/base.html": "<html>{% block content %}{% endblock %}</html>",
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

const target = (name = "my-shop") => join(mkdtempSync(join(tmpdir(), "agentbox-new-")), name);

test("new web: the skeleton without the sample, the name applied, the stack marked, a first commit", () => {
  const kits = fakeKits(), dir = target();
  const r = newProject({ kind: "web", dir, kits });
  assert.equal(r.name, "My Shop");
  // the sample feature is left out; the entry files are the skeleton's small app
  assert.ok(!existsSync(join(dir, "app/logic/notes.py")) && !existsSync(join(dir, "tests/test_logic.py")));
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
  assert.deepEqual(en, { "app.name": "My Shop", "language.en": "English" });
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
  assert.deepEqual(Object.keys(JSON.parse(read(join(dir, "messages/en.json")))), ["app.name"]);
  assert.doesNotMatch(read(join(dir, "js/store.mjs")), /'notes'/);
  assert.equal(detect(dir).stack, "static");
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
