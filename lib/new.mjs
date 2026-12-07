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

// web and static: the page's interactive part is UI SDK's web components (kit/cards/ui-sdk.md), so an agent can use it
// through the bridge (window.uiAgent) as well as a person through the page.
const GREET_SCENARIOS = `
### Scenario: Greet someone
- Given the app
- When I type a name in "Your name" and press "Greet"
- Then the page greets that name

### Scenario: An agent greets someone through the UI bridge
- Given the app
- When an agent reads the page with uiAgent.snapshot() and runs uiAgent.act() with "Your name" and "Greet"
- Then the snapshot lists the name field and the button, and the page greets that name
`;

const GREET_MESSAGES = {
  en: { "greet.name": "Your name", "greet.submit": "Greet", "greet.hello": "Hello, {name}!", "greet.empty": "Type a name first." },
  ja: { "greet.name": "お名前", "greet.submit": "あいさつ", "greet.hello": "こんにちは、{name}さん！", "greet.empty": "先に名前を入力してください。" },
};

// The page's import map: every entry of the vendored UI SDK (kit importmap.json), at the folder the project serves it from.
export function importMap(kitMap, prefix) {
  const lines = Object.entries(kitMap.imports).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(prefix + v)}`);
  return `<script type="importmap">\n{"imports": {\n${lines.join(",\n")}\n}}\n</script>`;
}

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
from app.logic import greeting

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

    @app.post("/greet", response_class=HTMLResponse)
    def greet(request: Request, name: Annotated[str, Form()] = "") -> HTMLResponse:
        """A fragment for htmx: the greeting, or (422) what to fix; htmx 4 swaps both into #greeting."""
        person = greeting.clean_name(name)
        return render(request, "fragments/greeting.html", status=200 if person else 422, person=person)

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
{# The interactive part is UI SDK's web components (static/ui.mjs), so window.uiAgent can use it; htmx does the
   server round-trip: the form posts to /greet and the answer is swapped into #greeting. #}
<form class="card" hx-post="/greet" hx-target="#greeting" hx-swap="innerHTML">
  <section class="grid gap-4">
    <ui-field class="grid gap-2">
      <ui-field-label class="label">{{ t("greet.name") }}</ui-field-label>
      <ui-input><input class="input" name="name" autocomplete="given-name" aria-label="{{ t("greet.name") }}"></ui-input>
    </ui-field>
    <ui-button><button type="submit" class="btn justify-self-start">{{ t("greet.submit") }}</button></ui-button>
  </section>
</form>
<p id="greeting" class="text-lg" aria-live="polite"></p>
{% endblock %}
`,
    "app/templates/fragments/greeting.html": `{% if person %}{{ t("greet.hello", name=person) }}{% else %}{{ t("greet.empty") }}{% endif %}
`,
    "app/logic/greeting.py": `"""The greeting's rule: pure functions, no I/O (the stack's convention), tested in tests/test_logic.py."""


def clean_name(name: str, longest: int = 60) -> str:
    """The name as typed, with its spaces tidied and cut to a sensible length; "" when nothing was typed."""
    return " ".join(name.split())[:longest]
`,
    "tests/test_logic.py": `from app.logic.greeting import clean_name


def test_a_name_is_tidied_and_cut() -> None:
    assert clean_name("  Ada   Lovelace ") == "Ada Lovelace"
    assert clean_name("x" * 100) == "x" * 60
    assert clean_name("   ") == ""
`,
    "static/agent.mjs": `// The agent bridge (UI SDK, kit/cards/ui-sdk.md): created before the page's components connect (ui.mjs imports this
// file first), so window.uiAgent sees every one of them. uiAgent.snapshot() lists them with their state and actions;
// uiAgent.act({ steps: [{ ref: 'Your name', action: 'setValue', args: ['Ada'] }] }) uses them.
import { createAgent } from '@ui-sdk/web/agent';

window.uiAgent = createAgent();
`,
    "static/ui.mjs": `// The page's web components (UI SDK): the bridge first, then one import per component the templates use.
import './agent.mjs';
import '@ui-sdk/web/field';
import '@ui-sdk/web/input';
import '@ui-sdk/web/button';

document.body.dataset.ready = 'true';  // the e2e tests wait for this before the first click (test-core NOTES.md 4)
`,
    "tests/test_app.py": `import json
import re
from pathlib import Path

from fastapi.testclient import TestClient

from app.main import create_app


def test_the_home_page_shows_the_app_name(tmp_path: Path) -> None:
    page = TestClient(create_app(tmp_path / "test.sqlite3")).get("/", headers={"accept-language": "en"})
    assert page.status_code == 200
    assert "<h1" in page.text
    assert "<ui-input>" in page.text and "<ui-button>" in page.text


def test_greet_answers_with_a_fragment(tmp_path: Path) -> None:
    client = TestClient(create_app(tmp_path / "test.sqlite3"))
    answer = client.post("/greet", data={"name": "  Ada  <b>"}, headers={"accept-language": "en"})
    assert answer.status_code == 200
    assert answer.text.strip() == "Hello, Ada &lt;b&gt;!"
    assert client.post("/greet", data={"name": " "}, headers={"accept-language": "en"}).status_code == 422


def test_every_ui_sdk_import_has_its_file() -> None:
    """The page's import map (base.html) points at the vendored UI SDK, and every module the page imports is mapped."""
    root = Path(__file__).resolve().parent.parent
    base = (root / "app/templates/base.html").read_text(encoding="utf-8")
    found = re.search(r'<script type="importmap">(.*?)</script>', base, re.S)
    assert found, "base.html has no import map"
    imports: dict[str, str] = json.loads(found[1])["imports"]
    assert [name for name, url in imports.items() if not (root / url.lstrip("/")).is_file()] == []
    for module in (root / "static").glob("*.mjs"):
        for name in re.findall(r"""^import (?:.+ from )?'([^'.][^']*)';""", module.read_text(encoding="utf-8"), re.M):
            assert name in imports, f"{module.name}: {name} is not in the import map"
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


def test_greet_someone(base: str, page: Any) -> None:
    # Given the app
    page.goto(base + "?lang=en")
    # When I type a name in "Your name" and press "Greet"
    page.get_by_label("Your name").fill("Ada")
    page.get_by_role("button", name="Greet").click()
    # Then the page greets that name
    page.get_by_text("Hello, Ada!").wait_for()


def test_an_agent_greets_someone_through_the_ui_bridge(base: str, page: Any) -> None:
    # Given the app
    page.goto(base + "?lang=en")
    page.locator('body[data-ready="true"]').wait_for()
    # When an agent reads the page with uiAgent.snapshot() and runs uiAgent.act() with "Your name" and "Greet"
    snapshot = page.evaluate("() => window.uiAgent.snapshot()")
    result = page.evaluate("""() => window.uiAgent.act({ steps: [
        { ref: 'Your name', action: 'setValue', args: ['Grace'] }, { ref: 'Greet', action: 'press' }] })""")
    # Then the snapshot lists the name field and the button, and the page greets that name
    assert {"component": "input", "label": "Your name"}.items() <= next(e for e in snapshot if e["component"] == "input").items()
    assert "press" in next(e for e in snapshot if e["label"] == "Greet")["actions"]
    assert result["ok"], result
    page.get_by_text("Hello, Grace!").wait_for()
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
<link rel="stylesheet" href="vendor/ui-sdk/core/dist/layer.css">
<link rel="stylesheet" href="static/app.css">
__UI_SDK_IMPORTMAP__
<script type="module" src="js/app.mjs"></script>
</head>
<body class="min-h-screen bg-background text-foreground">
<main class="mx-auto max-w-2xl p-4 grid gap-6">
  <header class="flex items-center justify-between gap-4">
    <h1 class="text-2xl font-semibold" data-t="app.name">App</h1>
  </header>
  <!-- The interactive part is UI SDK's web components, so window.uiAgent (js/agent.mjs) can use it too. -->
  <form id="greet" class="card">
    <section class="grid gap-4">
      <ui-field class="grid gap-2">
        <ui-field-label class="label" data-t="greet.name">Your name</ui-field-label>
        <ui-input><input class="input" name="name" autocomplete="given-name" aria-label="Your name" data-t-label="greet.name"></ui-input>
      </ui-field>
      <ui-button><button type="submit" class="btn justify-self-start" data-t="greet.submit">Greet</button></ui-button>
    </section>
  </form>
  <p id="greeting" class="text-lg" aria-live="polite"></p>
</main>
</body>
</html>
`,
    "js/app.mjs": `// The page: reads what the person does, calls the logic (js/logic/, pure functions), saves in the store (js/store.mjs).
// The agent bridge comes first, then the UI SDK components the page uses (kit/cards/ui-sdk.md).
import './agent.mjs';
import '@ui-sdk/web/field';
import '@ui-sdk/web/input';
import '@ui-sdk/web/button';
import { choose, load, translate } from './i18n.mjs';
import { greet } from './logic/greeting.mjs';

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
for (const element of document.querySelectorAll('[data-t-label]')) element.setAttribute('aria-label', t(element.getAttribute('data-t-label') ?? ''));

// A person's press and an agent's (uiAgent.act) both submit the form.
const form = /** @type {HTMLFormElement} */ (document.getElementById('greet'));
const greeting = /** @type {HTMLElement} */ (document.getElementById('greeting'));
form.addEventListener('submit', event => {
  event.preventDefault();
  greeting.textContent = greet(t('greet.hello'), t('greet.empty'), String(new FormData(form).get('name') ?? ''));
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
document.body.dataset.ready = 'true';  // the e2e tests wait for this before the first click (test-core NOTES.md 4)
`,
    "serve.py": `"""The app on http://127.0.0.1:8000 while you work on it: python3 -m http.server with a longer queue. The page loads
UI SDK as about 130 small modules at once, which overflows http.server's queue of 5 and resets connections.
Run: python3 serve.py [PORT]"""
import functools
import http.server
import sys
from pathlib import Path


class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 128


def main() -> None:
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(Path(__file__).resolve().parent))
    with Server(("127.0.0.1", port), handler) as server:
        print(f"http://127.0.0.1:{port}/", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
`,
    "js/agent.mjs": `// The agent bridge (UI SDK, kit/cards/ui-sdk.md): created before the page's components connect (app.mjs imports this
// file first), so window.uiAgent sees every one of them. uiAgent.snapshot() lists them with their state and actions;
// uiAgent.act({ steps: [{ ref: 'Your name', action: 'setValue', args: ['Ada'] }] }) uses them.
import { createAgent } from '@ui-sdk/web/agent';

window.uiAgent = createAgent();
`,
    "js/ui-sdk.d.ts": `// Types for the UI SDK entries the app imports: the kit vendors UI SDK without its .d.ts files (kit/cards/ui-sdk.md).
declare module '@ui-sdk/web/agent' {
  export interface AgentStep { ref: string; action: string; args?: unknown[] }
  export interface AgentResult { ok: boolean; error?: { message: string }; values?: Record<string, unknown> }
  export interface Agent {
    snapshot(): Array<{ ref: string; component: string; label?: string; actions: string[]; [key: string]: unknown }>;
    act(request: { steps: AgentStep[] }): Promise<AgentResult>;
    query(request: { text?: string; within?: string; kind?: string }): Promise<unknown>;
  }
  export function createAgent(options?: { allow?: (step: AgentStep & { confirm?: string }) => boolean | Promise<boolean> }): Agent;
}
declare module '@ui-sdk/web/field';
declare module '@ui-sdk/web/input';
declare module '@ui-sdk/web/button';

interface Window { uiAgent: import('@ui-sdk/web/agent').Agent }
`,
    "js/logic/greeting.mjs": `// The greeting's rule: a pure function (no DOM, no storage), tested in tests/greeting.test.mjs.

/**
 * The greeting for a name: the message with {name} filled in, or the empty message when no name was typed.
 * @param {string} message @param {string} empty @param {string} name
 */
export const greet = (message, empty, name) => {
  const clean = name.split(/\\s+/).filter(Boolean).join(' ').slice(0, 60);
  return clean ? message.replace('{name}', clean) : empty;
};
`,
    "tests/greeting.test.mjs": `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greet } from '../js/logic/greeting.mjs';

test('a name is tidied and greeted; no name asks for one', () => {
  assert.equal(greet('Hello, {name}!', 'Type a name first.', '  Ada   Lovelace '), 'Hello, Ada Lovelace!');
  assert.equal(greet('Hello, {name}!', 'Type a name first.', '   '), 'Type a name first.');
});
`,
    "tests/ui-sdk.test.mjs": `// The page's import map points at the vendored UI SDK, and every module js/ imports by name is mapped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');

test('every UI SDK import has its file', () => {
  const found = read('index.html').match(/<script type="importmap">([\\s\\S]*?)<\\/script>/);
  assert.ok(found, 'index.html has no import map');
  const imports = JSON.parse(found[1]).imports;
  assert.deepEqual(Object.entries(imports).filter(([, url]) => !existsSync(new URL(url, root))).map(([name]) => name), []);
  for (const file of readdirSync(new URL('js/', root)).filter(name => name.endsWith('.mjs')))
    for (const [, name] of read('js/' + file).matchAll(/^import (?:.+ from )?'([^'.][^']*)';/gm)) assert.ok(name in imports, file + ': ' + name);
});
`,
    "tests/e2e/app.e2e.test.mjs": `// The app in a real browser: one test per scenario in SCENARIOS.md, named exactly after its title. The app's files and
// the browser come from ./browser.mjs; with no Playwright or no browser set up, these tests are skipped and say so.
// Run: node --test 'tests/e2e/*.e2e.test.mjs'   (build static/app.css first)
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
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

test('Greet someone', { skip }, async () => {
  const page = await newPage(started.chromium);
  try {
    // Given the app
    await open(page, app.base + '?lang=en');
    // When I type a name in "Your name" and press "Greet"
    await page.getByLabel('Your name').fill('Ada');
    await page.getByRole('button', { name: 'Greet' }).click();
    // Then the page greets that name
    await page.getByText('Hello, Ada!').waitFor();
  } finally { await page.context().close(); }
});

test('An agent greets someone through the UI bridge', { skip }, async () => {
  const page = await newPage(started.chromium);
  try {
    // Given the app
    await open(page, app.base + '?lang=en');
    // When an agent reads the page with uiAgent.snapshot() and runs uiAgent.act() with "Your name" and "Greet"
    const snapshot = await page.evaluate(() => window.uiAgent.snapshot());
    const result = await page.evaluate(() => window.uiAgent.act({ steps: [
      { ref: 'Your name', action: 'setValue', args: ['Grace'] }, { ref: 'Greet', action: 'press' }] }));
    // Then the snapshot lists the name field and the button, and the page greets that name
    assert.ok(snapshot.some(entry => entry.component === 'input' && entry.label === 'Your name'), JSON.stringify(snapshot));
    assert.ok(snapshot.some(entry => entry.label === 'Greet' && entry.actions.includes('press')), JSON.stringify(snapshot));
    assert.ok(result.ok, JSON.stringify(result));
    await page.getByText('Hello, Grace!').waitFor();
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
    run: ["TAILWINDCSS_VERSION=v4.3.3 uvx --from pytailwindcss tailwindcss -i styles/input.css -o static/app.css --minify", "python3 serve.py   # http://127.0.0.1:8000 (not python3 -m http.server: its queue of 5 drops UI SDK's modules)"],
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
    if (!sample) t = t.replace(/python3 -m http\.server( *)/g, (all, pad) => "python3 serve.py" + pad.slice(Math.min(pad.length, 1)));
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
  write(dir, "SCENARIOS.md", head.trimEnd() + "\n\n" + SCENARIO(kind === "tui" ? "start it" : "open it") + (kind === "tui" ? "" : GREET_SCENARIOS));
  if (kind === "tui") return;
  const msgs = join(dir, "messages");
  if (existsSync(msgs)) for (const f of readdirSync(msgs).filter((f) => f.endsWith(".json"))) setJson(join(msgs, f), (v) => Object.assign(v, GREET_MESSAGES[f.replace(/\.json$/, "")] || GREET_MESSAGES.en));
  // the offline cache list: the new modules too (UI SDK's own modules are cached as they load)
  const sw = join(dir, kind === "web" ? "static/sw.js" : "sw.js");
  const more = kind === "web" ? ['"/static/ui.mjs"', '"/static/agent.mjs"'] : ["'js/agent.mjs'", "'js/logic/greeting.mjs'"];
  if (existsSync(sw)) writeFileSync(sw, readFileSync(sw, "utf8").replace(/\bSHELL\s*=\s*\[([\s\S]*?)\]/, (all, list) => all.replace(list, [list.trimEnd(), ...more].join(", "))));
}

// UI SDK (kit/cards/ui-sdk.md): its two packages' ES modules into the project, and the page's import map pointing at them
function uiSdk(dir, kind, folder) {
  const into = join(dir, kind === "web" ? "static/ui-sdk" : "vendor/ui-sdk"), prefix = kind === "web" ? "/static/ui-sdk/" : "./vendor/ui-sdk/";
  for (const f of ["LICENSE", "importmap.json", "core/dist", "core/package.json", "core/LICENSE", "web/dist", "web/package.json", "web/LICENSE"]) {
    mkdirSync(dirname(join(into, f)), { recursive: true });
    cpSync(join(folder, f), join(into, f), { recursive: true });
  }
  const tag = importMap(json(join(folder, "importmap.json")), prefix);
  if (kind === "static") {
    const page = join(dir, "index.html");
    writeFileSync(page, readFileSync(page, "utf8").replace("__UI_SDK_IMPORTMAP__", tag));
  } else {
    const base = join(dir, "app/templates/base.html");
    const head = `<link rel="stylesheet" href="/static/ui-sdk/core/dist/layer.css">\n${tag}\n<script type="module" src="/static/ui.mjs"></script>\n`;
    const text = readFileSync(base, "utf8");
    writeFileSync(base, text.includes("</head>") ? text.replace("</head>", head + "</head>") : head + text);
  }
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
  // the pinned libraries (kit/libraries.json); web and static pages need UI SDK
  const libs = existsSync(join(kit, "libraries.json")) ? json(join(kit, "libraries.json")).libraries : [];
  const lib = (n) => { const l = libs.find((x) => x.name === n); return l ? join(kit, l.folder) : null; };
  const ui = kind === "tui" ? null : lib("ui-sdk");
  if (kind !== "tui" && !sample && !(ui && existsSync(join(ui, "importmap.json"))))
    throw new Error(`no UI SDK in ${kit} (libraries.json "ui-sdk"): run agentbox kits sync (AGENTBOX_KITS_REF=libs-2026-12 until the kit's pull request is merged)`);
  name = name || titleOf(dir);
  mkdirSync(dir, { recursive: true });

  const left = new Set(sample ? [] : spec.sample_files);
  for (const f of files(starter)) if (!left.has(f)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); copyFileSync(join(starter, f), join(dir, f)); }

  // test-core, as its adopt kit lays it out, and the pinned libraries, as new_project.py does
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

  if (!sample) { skeleton(dir, kind, spec, starter); uiSdk(dir, kind, ui); }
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
  The page's interactive part is UI SDK's web components with the agent bridge (window.uiAgent), htmx for the
  server round-trip in web. --sample keeps the starter's sample notes feature instead. NAME (default: from the folder) goes into the messages,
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
