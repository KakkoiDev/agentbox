// agentbox new KIND [DIR]: start a project on the house stack from the kit's starter (owner, 2026-12-07: "a new project
// starts on the house stack with every shortcut"). The same project Pi WorkStation's kit/new_project.py makes (its
// starter folder, test-core in test-core/, htmx and Basecoat as files), in Node, with two differences:
//   - the starter's sample feature (the notes app: starters.json "sample_files") is left out unless --sample; the
//     entry files it shares with the skeleton (app/main.py, the page, js/app.mjs, app/tui.py) become a small app that
//     shows its name, with one scenario and its e2e test, so every check of the skeleton passes from the first commit;
//   - the project carries .agentbox/stack.json {"stack": KIND, "from": "<kit commit>"}: lib/stack.mjs reads it, so the
//     harness keeps the house stack and its checks (agentbox check) for this project.
//
//   newProject({ kind, dir, name?, sample?, kitsDir?, git? }) -> { dir, name, kind, from, files, committed, run, tests }
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";

export const KINDS = { web: "starter", static: "starter-static", tui: "starter-tui" };
const kitsDir = () => process.env.AGENTBOX_KITS_DIR || join(homedir(), ".local/share/agentbox-kits");
const SKIP = new Set([".venv", "__pycache__", "node_modules", "data.sqlite3", "app.css", ".git", ".DS_Store"]);
const json = (p) => JSON.parse(readFileSync(p, "utf8"));

/** "my-shop" -> "My Shop" */
export const titleOf = (folder) => basename(folder).replace(/[-_.]+/g, " ").trim().replace(/\b\w/g, (c) => c.toUpperCase()) || "App";

function files(root, dir = root, out = []) {
  for (const n of readdirSync(dir)) {
    if (SKIP.has(n)) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) files(root, p, out); else out.push(relative(root, p));
  }
  return out;
}

function write(dir, rel, text) { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); }

// --- the skeleton's small app: what replaces the sample's entry files (no --sample) -----------------------------------

const SCENARIO = (how) => `## The app

### Scenario: Open the app and see its name
- Given the app
- When I ${how}
- Then the heading shows the app's name
`;

const STUBS = {
  web: {
    "app/main.py": `"""Routes: each returns a page or a fragment, never both (the stack's convention)."""
import sqlite3
from pathlib import Path
from typing import Annotated

from fastapi import FastAPI, Form, Request
from fastapi.responses import HTMLResponse, Response
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates

from app import db, i18n

ROOT = Path(__file__).resolve().parent.parent


def create_app(database: Path = ROOT / "data.sqlite3") -> FastAPI:
    app = FastAPI()
    connection: sqlite3.Connection = db.connect(database)  # the features' data functions take it (app/db.py)
    templates = Jinja2Templates(directory=ROOT / "app" / "templates")
    app.mount("/static", StaticFiles(directory=ROOT / "static"), name="static")

    def render(request: Request, name: str, status: int = 200, **context: object) -> HTMLResponse:
        asked = request.query_params.get("lang")
        language = i18n.choose(request.cookies.get("lang"), request.headers.get("accept-language"), asked)
        def t(key: str, **values: str) -> str:
            return i18n.translate(language, key, **values)
        response = templates.TemplateResponse(request, name, {"t": t, "lang": language, **context}, status_code=status)
        if asked == language:  # ?lang= is remembered, so the app's next pages and requests keep it
            response.set_cookie("lang", language, max_age=60 * 60 * 24 * 365, samesite="lax")
        return response

    @app.get("/", response_class=HTMLResponse)
    def index(request: Request) -> HTMLResponse:
        _ = connection
        return render(request, "pages/index.html")

    @app.post("/language")
    def language(lang: Annotated[str, Form()]) -> Response:
        response = Response(status_code=204, headers={"HX-Refresh": "true"})
        if lang in i18n.LANGUAGES:
            response.set_cookie("lang", lang, max_age=60 * 60 * 24 * 365, samesite="lax")
        return response

    @app.get("/manifest.webmanifest")
    def manifest() -> Response:
        return Response((ROOT / "static" / "manifest.webmanifest").read_text(encoding="utf-8"), media_type="application/manifest+json")

    @app.get("/sw.js")
    def service_worker() -> Response:  # served from the root so it controls the whole app
        return Response((ROOT / "static" / "sw.js").read_text(encoding="utf-8"), media_type="text/javascript")

    return app


app = create_app()
`,
    "app/templates/pages/index.html": `{% extends "base.html" %}
{% block content %}
<header class="flex items-center justify-between gap-4">
  <h1 class="text-2xl font-semibold">{{ t("app.name") }}</h1>
</header>
{% endblock %}
`,
    "tests/test_app.py": `from pathlib import Path

from fastapi.testclient import TestClient

from app.main import create_app


def test_the_home_page_shows_the_app_name(tmp_path: Path) -> None:
    page = TestClient(create_app(tmp_path / "test.sqlite3")).get("/", headers={"accept-language": "en"})
    assert page.status_code == 200
    assert "<h1" in page.text
`,
    "tests/e2e/test_app_e2e.py": `# pyright: basic
"""The app in a real browser: one test per scenario in SCENARIOS.md, named after its title. The app and the browser
come from conftest.py; with no Playwright or no browser set up, these tests are skipped and say so.
Run: uv run --offline pytest -v tests/e2e"""
import json
from pathlib import Path
from typing import Any

NAME = json.loads((Path(__file__).resolve().parents[2] / "messages" / "en.json").read_text(encoding="utf-8"))["app.name"]


def test_open_the_app_and_see_its_name(base: str, page: Any) -> None:
    # Given the app
    # When I open it
    page.goto(base + "?lang=en")
    # Then the heading shows the app's name
    page.get_by_role("heading", name=NAME).wait_for()
`,
    "migrations/.gitkeep": "",
  },
  static: {
    "index.html": `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>App</title>
<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" href="static/icon.svg">
<link rel="stylesheet" href="static/app.css">
<script type="module" src="js/app.mjs"></script>
</head>
<body class="min-h-screen bg-background text-foreground">
<main class="mx-auto max-w-2xl p-4 grid gap-6">
  <header class="flex items-center justify-between gap-4">
    <h1 class="text-2xl font-semibold" data-t="app.name">App</h1>
  </header>
</main>
</body>
</html>
`,
    "js/app.mjs": `// The page: reads what the person does, calls the logic (js/logic/, pure functions), saves in the store (js/store.mjs).
import { choose, load, translate } from './i18n.mjs';

const english = await load('en');
const asked = new URLSearchParams(location.search).get('lang');
const language = choose(localStorage.getItem('lang'), navigator.languages, asked);
if (asked === language) localStorage.setItem('lang', language);  // ?lang= is remembered, like a choice
const messages = language === 'en' ? english : await load(language);
/** @param {string} key */
const t = key => translate(messages, english, key);

document.documentElement.lang = language;
document.title = t('app.name');
for (const element of document.querySelectorAll('[data-t]')) element.textContent = t(element.getAttribute('data-t') ?? '');

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
document.body.dataset.ready = 'true';  // the e2e tests wait for this before the first click (test-core NOTES.md 4)
`,
    "js/logic/.gitkeep": "",
    "tests/e2e/app.e2e.test.mjs": `// The app in a real browser: one test per scenario in SCENARIOS.md, named exactly after its title. The app's files and
// the browser come from ./browser.mjs; with no Playwright or no browser set up, these tests are skipped and say so.
// Run: node --test 'tests/e2e/*.e2e.test.mjs'   (build static/app.css first)
import { after, before, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { newPage, open, serve, startBrowser } from './browser.mjs';

const NAME = JSON.parse(readFileSync(new URL('../../messages/en.json', import.meta.url), 'utf8'))['app.name'];
const started = await startBrowser();
const skip = started.skip ?? false;
let app;
before(async () => { if (started.chromium) app = await serve(); });
after(async () => { await started.chromium?.close(); app?.close(); });

test('Open the app and see its name', { skip }, async () => {
  const page = await newPage(started.chromium);
  try {
    // Given the app
    // When I open it
    await open(page, app.base + '?lang=en');
    // Then the heading shows the app's name
    await page.getByRole('heading', { name: NAME }).waitFor();
  } finally { await page.context().close(); }
});
`,
  },
  tui: {
    "app/tui.py": `"""The terminal app (Textual): screens and keys only. Rules are in app/logic, data in app/db.py, words in messages/."""
import sqlite3
from pathlib import Path

from textual.app import App, ComposeResult
from textual.widgets import Footer, Header, Static

from app import db, i18n

ROOT = Path(__file__).resolve().parent.parent


class MainApp(App[None]):
    def __init__(self, database: Path = ROOT / "data.sqlite3", language: str | None = None) -> None:
        super().__init__()
        self.connection: sqlite3.Connection = db.connect(database)  # the features' data functions take it (app/db.py)
        self.language = language or i18n.choose()

    def t(self, key: str) -> str:
        return i18n.translate(self.language, key)

    def bind_keys(self) -> None:
        """The keys, with their names in the app's language (the footer shows them)."""
        for key, action, name in (("ctrl+l", "language", "keys.language"), ("ctrl+q", "quit", "keys.quit")):
            self.bind(key, action, description=self.t(name))
        self.refresh_bindings()

    def compose(self) -> ComposeResult:
        yield Header()
        yield Static("", id="name")
        yield Footer()

    def on_mount(self) -> None:
        self.translate_screen()

    def translate_screen(self) -> None:
        self.bind_keys()
        self.title = self.t("app.name")
        self.query_one("#name", Static).update(self.t("app.name"))

    def action_language(self) -> None:
        self.language = "ja" if self.language == "en" else "en"
        self.translate_screen()


def main() -> None:
    MainApp().run()


if __name__ == "__main__":
    main()
`,
    "app/logic/__init__.py": "",
    "tests/test_tui.py": `"""The app as a person uses it, through Textual's pilot: one test per scenario in SCENARIOS.md, named after its title.
Run: uv run --offline pytest -v tests/test_tui.py"""
import json
from pathlib import Path

from app.tui import MainApp

NAME = json.loads((Path(__file__).resolve().parent.parent / "messages" / "en.json").read_text(encoding="utf-8"))["app.name"]


async def test_open_the_app_and_see_its_name(tmp_path: Path) -> None:
    # Given the app
    app = MainApp(tmp_path / "test.sqlite3", language="en")
    # When I open it
    async with app.run_test():
        # Then the heading shows the app's name
        assert app.title == NAME
`,
    "migrations/.gitkeep": "",
  },
};

const HOW = {
  web: {
    run: ["uv sync --frozen", "TAILWINDCSS_VERSION=v4.3.3 uv run tailwindcss -i styles/input.css -o static/app.css --minify", "uv run uvicorn app.main:app --reload   # http://127.0.0.1:8000"],
    tests: ["uv run --offline pytest", "python3 -m unittest tests.test_base tests.test_protocol   # the base check, Python alone", "agentbox check   # the house stack's architecture checks"],
  },
  static: {
    run: ["TAILWINDCSS_VERSION=v4.3.3 uvx --from pytailwindcss tailwindcss -i styles/input.css -o static/app.css --minify", "python3 -m http.server   # http://127.0.0.1:8000"],
    tests: ["node --test", "agentbox check   # the house stack's architecture checks"],
  },
  tui: {
    run: ["uv sync --frozen", "uv run python -m app.tui   # Ctrl+L switches English / 日本語, Ctrl+Q quits", "uv run python serve.py 8000   # in a browser"],
    tests: ["uv run --offline pytest", "agentbox check   # the house stack's architecture checks"],
  },
};

// --- applying the name, and taking the sample out ----------------------------------------------------------------------

function setJson(p, fn) {
  if (!existsSync(p)) return;
  const v = json(p);
  fn(v);
  writeFileSync(p, JSON.stringify(v, null, 1) + "\n");
}

function rename(dir, name, sample) {
  for (const m of ["manifest.webmanifest", "static/manifest.webmanifest"]) setJson(join(dir, m), (v) => { v.name = name; v.short_name = name.slice(0, 12); });
  const msgs = join(dir, "messages");
  if (existsSync(msgs)) for (const f of readdirSync(msgs).filter((f) => f.endsWith(".json"))) setJson(join(msgs, f), (v) => {
    v["app.name"] = name;
    if (!sample) for (const k of Object.keys(v)) if (/^(notes|backup)\.|^error\.title_/.test(k)) delete v[k];
  });
  const readme = join(dir, "README.md");
  if (existsSync(readme)) {
    let t = readFileSync(readme, "utf8").replace(/^# .*$/m, `# ${name}`);
    if (!sample) t = t.replace(/\nThe notes feature is a sample[\s\S]*?(\n\n|$)/, "\nThe project starts from the house stack's skeleton (agentbox new): add each feature with its scenario, its\n" +
      "tests and its logic in the logic folder, as pure functions.\n$1");
    writeFileSync(readme, t);
  }
  const index = join(dir, "index.html");
  if (existsSync(index)) writeFileSync(index, readFileSync(index, "utf8").replace(/<title>[^<]*<\/title>/, `<title>${name}</title>`)
    .replace(/(data-t="app\.name">)[^<]*</, `$1${name}<`));
}

function skeleton(dir, kind, spec, starter) {
  // the data module keeps its migrations runner; the sample's records and their functions go
  const db = join(dir, "app/db.py");
  if (existsSync(db)) {
    let t = readFileSync(db, "utf8");
    t = t.replace(/\n\n@dataclass\(frozen=True\)\nclass \w+:[\s\S]*?(?=\n\n\ndef )/, "").replace(/\n\n\ndef (?!connect\b)\w+\([\s\S]*$/, "\n");
    if (!/@dataclass/.test(t)) t = t.replace(/^from dataclasses import dataclass\n/m, "");
    t = t.replace(/\n{4,}/g, "\n\n\n");
    writeFileSync(db, t);
  }
  // the static app's store: one generic object store named after the app's records ("items"), not the sample's notes
  const store = join(dir, "js/store.mjs");
  if (existsSync(store)) writeFileSync(store, readFileSync(store, "utf8").replace(/\/\*\* @typedef \{import\('\.\/logic\/notes\.mjs'\)\.Note\} Note \*\//, "/** @typedef {{ id: string }} Note */")
    .replace(/'notes'/g, "'items'"));
  // the offline cache list: nothing the sample had
  for (const sw of ["sw.js", "static/sw.js"]) {
    const p = join(dir, sw);
    if (!existsSync(p)) continue;
    writeFileSync(p, readFileSync(p, "utf8").replace(/\bSHELL\s*=\s*\[([\s\S]*?)\]/, (all, list) =>
      all.replace(list, list.split(",").filter((x) => !spec.sample_files.some((f) => x.includes(f) && !STUBS[kind][f] && f !== "index.html")).join(","))));
  }
  for (const [rel, text] of Object.entries(STUBS[kind])) write(dir, rel, text);
  const scen = join(starter, "SCENARIOS.md");
  const head = existsSync(scen) ? readFileSync(scen, "utf8").split(/\n## /)[0].replace(/\n[^\n]*starter's sample[^\n]*\n/, "\n") : "# Scenarios\n";
  write(dir, "SCENARIOS.md", head.trimEnd() + "\n\n" + SCENARIO(kind === "tui" ? "start it" : "open it"));
}

// --- the project ----------------------------------------------------------------------------------------------------

export function kitCommit(root) {
  try { return execFileSync("git", ["-C", root, "log", "-1", "--format=%h"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return "unknown"; }
}

export function newProject({ kind, dir, name, sample = false, kits = kitsDir(), git = true }) {
  if (!KINDS[kind]) throw new Error(`unknown kind "${kind}": web, static or tui`);
  dir = resolve(dir);
  if (existsSync(dir) && readdirSync(dir).length) throw new Error(`${dir} is not empty; choose a new folder`);
  const repo = join(kits, "pi-local-harness"), kit = join(repo, "kit");
  const starter = join(kit, KINDS[kind]);
  const starters = existsSync(join(kit, "starters.json")) ? json(join(kit, "starters.json")) : null;
  if (!starters?.[kind] || !existsSync(starter)) throw new Error(`no ${kind} starter in ${kit}: run agentbox kits sync`);
  const spec = { sample_files: [], skeleton: [], ...starters[kind] };
  name = name || titleOf(dir);
  mkdirSync(dir, { recursive: true });

  const left = new Set(sample ? [] : spec.sample_files);
  for (const f of files(starter)) if (!left.has(f)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); copyFileSync(join(starter, f), join(dir, f)); }

  // test-core, as its adopt kit lays it out, and the pinned libraries (kit/libraries.json), as new_project.py does
  const libs = existsSync(join(kit, "libraries.json")) ? json(join(kit, "libraries.json")).libraries : [];
  const lib = (n) => { const l = libs.find((x) => x.name === n); return l ? join(kit, l.folder) : null; };
  const tc = lib("test-core");
  if (tc && existsSync(join(tc, "test-core"))) cpSync(join(tc, "test-core"), join(dir, "test-core"), { recursive: true, force: false, filter: (s) => !s.includes("__pycache__") });
  const htmx = lib("htmx"), basecoat = lib("basecoat");
  const cp = (a, b) => { if (a && existsSync(a)) { mkdirSync(dirname(b), { recursive: true }); cpSync(a, b, { recursive: true }); } };
  if (kind !== "tui" && basecoat) { cp(join(basecoat, "css"), join(dir, "vendor/basecoat/css")); cp(join(basecoat, "LICENSE.md"), join(dir, "vendor/basecoat/LICENSE.md")); }
  if (kind === "web") {
    cp(htmx && join(htmx, "htmx.min.js"), join(dir, "static/htmx.min.js"));
    cp(htmx && join(htmx, "LICENSE"), join(dir, "static/htmx.LICENSE"));
    cp(basecoat && join(basecoat, "js/basecoat.min.js"), join(dir, "static/basecoat.min.js"));
  }

  if (!sample) skeleton(dir, kind, spec, starter);
  rename(dir, name, sample);
  const from = kitCommit(repo);
  write(dir, ".agentbox/stack.json", JSON.stringify({ stack: kind, from, kit: "pi-local-harness", sample }, null, 1) + "\n");

  let committed = false;
  if (git && spawnSync("git", ["--version"]).status === 0) {
    const g = (...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const who = spawnSync("git", ["-C", dir, "config", "user.email"], { encoding: "utf8" }).stdout.trim() ? [] : ["-c", "user.name=agentbox", "-c", "user.email=agentbox@localhost"];
    if (!existsSync(join(dir, ".git"))) {
      g("init", "-q", "-b", "main");
      // interpreter caches and build state stay out of the history (not a visible starter file)
      appendFileSync(join(dir, ".git/info/exclude"), "\n**/__pycache__/\n.agentbox/build/\n");
    }
    g("add", "-A");
    execFileSync("git", ["-C", dir, ...who, "commit", "-q", "-m", `Start from the house ${kind} starter (agentbox new, kit ${from})`], { stdio: ["ignore", "pipe", "pipe"] });
    committed = true;
  }
  return { dir, name, kind, from, sample, files: files(dir).filter((f) => !f.startsWith(".git/")).length, committed, run: HOW[kind].run, tests: HOW[kind].tests };
}

export const NEW_HELP = `agentbox new KIND [DIR] [--name NAME] [--sample] [--no-git]

  Start a project on the house stack from the kit's starter (Pi WorkStation's kit, synced by agentbox kits sync):
    web      Python + FastAPI, server-rendered HTML with htmx, SQLite (the starter's app/, templates, migrations)
    static   no server, no build step: ES modules, IndexedDB, a service worker (GitHub Pages)
    tui      a Python terminal app (Textual), also in a browser through textual-serve
  DIR (default: the current folder) must be new or empty. The project gets the skeleton (storage, i18n, test setup,
  test-core, htmx and Basecoat as files) with a small app that shows its name, one scenario and its e2e test;
  --sample keeps the starter's sample notes feature instead. NAME (default: from the folder) goes into the messages,
  the manifest and the README. .agentbox/stack.json marks the stack, so agentbox and agentbox build keep using it
  (and its checks: agentbox check). A git repository with a first commit, unless --no-git or git is missing.`;

/** The command: agentbox new KIND [DIR] [--name NAME] [--sample] [--no-git]; returns the exit code. */
export function newCmd(argv, { log = console.log, err = console.error } = {}) {
  const rest = [...argv];
  const take = (f, v = true) => { const i = rest.indexOf(f); if (i < 0) return undefined; const x = v ? rest[i + 1] : true; rest.splice(i, v ? 2 : 1); return x; };
  const name = take("--name"), sample = !!take("--sample", false), noGit = !!take("--no-git", false);
  const [kind, dir = "."] = rest;
  if (!kind || kind === "help" || !KINDS[kind]) { (kind && kind !== "help" ? err : log)(NEW_HELP); return kind && kind !== "help" ? 1 : 0; }
  let r;
  try { r = newProject({ kind, dir, name, sample, git: !noGit }); } catch (e) { err(`agentbox new: ${e.message}`); return 1; }
  const rel = relative(process.cwd(), r.dir).startsWith("..") ? r.dir : relative(process.cwd(), r.dir) || ".";
  log(`${r.name}: a new ${kind} project in ${r.dir} (kit ${r.from}${r.sample ? ", with the sample notes feature" : ""}; ${r.files} files${r.committed ? ", first commit made" : ""})

Run it:
${[...(rel !== "." ? [`cd ${rel}`] : []), ...r.run].map((l) => "  " + l).join("\n")}
Test it:
${r.tests.map((l) => "  " + l).join("\n")}`);
  return 0;
}
