# Reuse first, and the project's rules

Asked for on 2026-12-07:

> "I want to have the smartest model I can run ... spend less time on technical decisions, simply do the work as well as
> it can, and have as much guardrails as it can to avoid having issues with tests and with architectural problems ...
> and have all the pre-made solutions directly available ... If there's a project that does it already, it should pull
> it in and use it ... If performance improvements are needed later, then we do it later. The goal is to have something
> that works as soon as possible with a model running entirely locally. And the harness should help enforce that."
>
> "If the project is new, or if the project already uses the stack that the harness knows, it should keep on using all
> those shortcuts ... If the project is already a legacy project, then it should spend the time to understand the tech
> and to actually follow the best practices of that particular project."
>
> "Every time there's a feature to be done, you should first look online if someone else did not solve it and get that
> solution, so it doesn't have to spend the tokens or the time thinking on that solution itself."

This builds on the Pi WorkStation work (pi-local-harness, October-November 2026), which taught small models a fixed
stack through kits. The model now is the smartest one that runs here; the kits stay, as shortcuts and guardrails.

## 1. The kind of project, decided by code (`lib/stack.mjs`)

| Kind | When | Rules for the model |
|---|---|---|
| **new** | no source files yet | start on the house stack, with every kit shortcut |
| **kit** | `.agentbox/stack.json`, or the house stack's shape: `app/main.py` + FastAPI + htmx (web), `js/app.mjs` + `index.html` with no framework (static), or the kits vendored | keep using the house stack and the kits |
| **legacy** | anything else | learn its tech first; follow its practices, its tests and its checks; add a library only when it has no equivalent; do not bring the house stack in |

The house stack: Python + FastAPI with server-rendered HTML and htmx partials (no SPA framework), SQLite; or a static app
of ES modules with no build step; pure functions for the logic (toolz / lodash/fp, coding-core's recipes), effects at the
edges, data validated at the boundaries; UI from the App Blocks and visual-core; tests from test-core (pytest, Vitest,
Playwright), test-first, one end-to-end test per scenario.

The rules (`policy()`) go into every session's system prompt (the `kits` part) and into build mode's prompts. Every
kind gets **REUSE FIRST** and **works first, faster later**.

## 2. The kits (`lib/kits.mjs`, `agentbox kits sync | list | search WORDS`)

The owner's kits, copied to `~/.local/share/agentbox-kits` (from `~/Code/<kit>` when there, else GitHub) and indexed
together: coding-core, test-core, visual-core, Pi WorkStation's kit (151 App Blocks, starters, pinned libraries such as
htmx and UI SDK), gaming-core, p2p-core, link-core, jp-core. 238 entries on 2026-12-07; 312 once the libraries' own
guides are indexed too (a library in `libraries.json` lists them in `upstream_guides` and `guide_folders`: htmx's skills,
UI SDK's agent skill and its component pages, each a `library guide` entry that `kit_search` finds).

A kit's open pull request can be used before it is merged: `agentbox kits sync --ref BRANCH` (or
`AGENTBOX_KITS_REF=BRANCH agentbox kits sync`) takes BRANCH for each kit that has it, from the local checkout's branch
first, else GitHub's, and the checkout's HEAD (or GitHub's default branch) for the others; `agentbox kits list` shows
`@BRANCH` beside each kit synced from one. A later `agentbox kits sync` with no ref goes back to HEAD. The 2026-12
library updates are on `libs-2026-12` in coding-core, test-core, visual-core, gaming-core and pi-local-harness.

## 3. The tools (`extensions/kits`, on for every model; `AGENTBOX_KITS=0` turns it off)

- `kit_search(need)`: the best kit entries for a need (English words).
- `kit_card(id)`: how to use the entry, and the files to copy.
- `prior_art(need, language)`: the kits, then GitHub (stars, licence, last push) and the web.
- `package_info(pypi|npm, name)`: licence and latest version, before adding a dependency.

The online tools need the network: `agentbox --net`, and in build mode the EXPLORE, REUSE and PLAN steps get it. Only
searches leave the Mac; the model runs locally.

## 4. Build mode: the REUSE step and the guards (`lib/build.mjs`)

EXPLORE -> **REUSE** -> PLAN -> per todo RED / GREEN / REFACTOR -> FINAL.

- **REUSE**: for each need of the request: kits, then online, then the project's own code; a choice per need in
  `.agentbox/build/reuse.json` (`kit`, `library`, `project`, `existing`, or `write` with a reason). Checked by code
  (every need searched, a library has a permissive licence) and by a judge (missing needs, re-invented wheels, a
  library that does not fit the project). The decisions go into the plan and every later step.
- **GREEN guards**, by code: a new dependency must have been chosen in REUSE with a permissive licence (MIT, BSD,
  Apache-2.0, ISC, 0BSD, MPL-2.0 ...); the project's own checks (lint, types) that passed before must still pass.
  Plus what was there: tests must fail in RED and pass in GREEN, test files untouched in GREEN.

## 5. `agentbox new KIND [DIR]` (`lib/new.mjs`)

Starts a project on the house stack from Pi WorkStation's kit (synced in `~/.local/share/agentbox-kits`, or
`AGENTBOX_KITS_DIR`): `web` (FastAPI + htmx + SQLite), `static` (ES modules, no build step) or `tui` (Textual). It does
what the kit's `new_project.py` does (the starter folder, test-core in `test-core/`, htmx and Basecoat as files, a git
repository with a first commit), with two differences:

- the starter's sample feature (the notes app, `starters.json` `sample_files`) is left out unless `--sample`; the entry
  files it shares with the skeleton (`app/main.py`, the page, `js/app.mjs`, `app/tui.py`) become a small app that shows
  its name, with one scenario in `SCENARIOS.md` and its e2e test, so the skeleton's checks pass from the first commit
  (checked on the real starters: web `pytest` 8 passed + 1 e2e skipped without a browser; static `node --test` passes
  once `static/app.css` is built, as in the starter; tui's protocol checks pass);
- `.agentbox/stack.json` `{"stack": KIND, "from": "<kit commit>", "kit": "pi-local-harness", "sample": false}` marks the
  stack, so `lib/stack.mjs` sees the project as on the house stack and gives it the house checks.

### The UI: UI SDK web components with the agent bridge (owner, 2026-12-07)

> "for the ui in the base builds, I want add this: https://github.com/vercel-labs/ui no react, just the agent
> interaction enabled UI."

`web` and `static` build their page's interactive part from UI SDK (`@ui-sdk/core` + `@ui-sdk/web`, Apache-2.0, beta;
vendored in the kit at `vendor/ui-sdk-0.1.0-beta.24`, card `cards/ui-sdk.md`): `<ui-field>`, `<ui-input>` and
`<ui-button>` around native elements that Basecoat styles (the `<ui-*>` wrappers are `display: contents`, so
Basecoat's `.input` and `.btn` apply unchanged). No React and no build step: the packages' ES modules are copied
into the project (`static/ui-sdk/` for web, `vendor/ui-sdk/` for static, dist and licences only; the docs stay in the
kit) and the page carries an import map with every entry (`importMap()` in `lib/new.mjs`, from the kit's
`importmap.json`). The agent bridge is created before the components connect (`agent.mjs`, imported first) and
exposed as `window.uiAgent`: `uiAgent.snapshot()` lists every component with its label, state and actions, and
`uiAgent.act({ steps })` calls them.

The small app is a greeting: a name field and a Greet button. In web, htmx still does the server round-trip (the form
posts to `/greet`, which answers with a fragment; `app/logic/greeting.py` is the pure rule); in static, `js/app.mjs`
answers with `js/logic/greeting.mjs`. Three scenarios, each with its e2e test: open the app and see its name; greet
someone (a person types and presses); an agent greets someone through the UI bridge (the test reads
`uiAgent.snapshot()`, checks the field and the button are listed, runs `uiAgent.act()` with `setValue` and `press`,
and waits for the greeting). Also: `tests/test_app.py` / `tests/ui-sdk.test.mjs` check the import map points at files
that exist and that every module the page imports by name is mapped; static gets `js/ui-sdk.d.ts` (types for the
entries it imports, since the kit drops the packages' .d.ts files) so `tsc` stays strict, and `serve.py`, because
`python3 -m http.server` (a listen queue of 5) resets connections when the page loads UI SDK's ~130 modules at once.
A kit without UI SDK is refused for web and static (sync the kit's branch); `--sample` keeps the kit's own starter
page, which does not load UI SDK yet.

Checked 2026-12-07 on projects built from the synced `libs-2026-12` kits: web `pytest` 11 passed + 3 e2e skipped in
agentbench-ladder's runtime (no Playwright there), 14 passed in the project's own `uv` environment (Playwright 1.56, the
3 e2e tests included), pyright clean; static `node --test` 8 passed + 3 skipped, the 3 e2e tests passed with
test-core's Playwright (`NODE_PATH=~/Code/test-core/node_modules`), `tsc` clean; `agentbox check` clean on both.

`--name NAME` (default: from the folder) goes into the messages, the manifest, the README and the page title;
a non-empty folder is refused. It prints how to run the app and its tests.

## 6. The house checks, by code (`lib/house-checks.mjs`, `agentbox check [DIR] [--rule R] [--json] [--any]`)

For a project on the house stack (kind `kit`); exit 1 with a report: `file:line  rule  what`, and each rule's fix.

| Rule | What | From |
|---|---|---|
| `e2e-coverage` | every button, link and field on a page has an e2e step; no e2e step names a control that is gone (test-core's `tools/e2e_coverage.py`: the project's own copy, else the synced kit; templates read with their English texts, static pages with `--messages` and `data-t`); not run without e2e tests | test-core's E2E rule |
| `logic-effects` | the logic modules (`logic/` folders: `app/logic`, `js/logic`) do no I/O, clock, randomness, storage, network, DOM or environment (imports of fs/os/sqlite3/requests/the app's store; `Date.now()`, `datetime.now()`, `Math.random()`, `fetch`, `localStorage` ...) | coding-core AGENTS.md, recipes project-boundaries and injected-time |
| `logic-mutation` | functions in logic modules never change their arguments (JS: `p.x = `, `p.x += `, `push/splice/sort/...` on a parameter, `delete p.x`, `Object.assign(p, ...)`; Python, from the syntax tree: item/attribute assignment, `del`, `.append/.update/.sort/...`, `setattr`); a parameter rebound to a copy is not tracked | coding-core AGENTS.md ("new values instead of mutation") |
| `money-float` | no float money where the name says price/amount/cents/cost/fee/balance... (Python annotations, `float()`, decimal literals; JS `parseFloat`, decimal literals; SQL `REAL/FLOAT/NUMERIC/DECIMAL` columns) | coding-core recipe money |
| `no-framework` | no SPA or server framework or bundler beside the house stack (react, vue, svelte, angular, next, express, vite, webpack...; django, flask, streamlit...): in package.json, requirements/pyproject, a CDN `<script>`, an import | the house stack |

JavaScript is read with comments and strings blanked out (regular expressions on the code); Python with its `ast`
(`lib/house_checks.py`, standard library only). `detect()` adds one command per rule to a kit project's `checks`
(`node .../lib/house-checks.mjs --rule R`), so build mode's GREEN guard keeps each rule that passed before the build
passing, on its own (one rule already broken in a project does not switch the others off). The kit and new projects'
rules (`policy()`) tell the model to run `agentbox check` before it finishes.

## 7. REUSE on and off (a bench A/B)

`agentbox build --no-reuse`, or `AGENTBOX_BUILD_REUSE=0` (also read by `lib/build-main.mjs`, which a bench runs), skips
the REUSE step; without REUSE decisions the GREEN dependency guard is off too (nothing to hold a dependency to). The kits
tools and the REUSE FIRST rule in the prompt stay: only the step is measured. agentbench: `--harness
agentbox-build-noreuse` (agentbox-build with `AGENTBOX_BUILD_REUSE=0`), and `results/reuse_ab.py [MODEL]` (queued with
`results/bench_queue.py add script results/reuse_ab.py`; `--dry-run` prints the command lines) runs app-ladder's
01-todo (new project) and 06-legacy (legacy) in both arms with this branch's agentbox first on PATH, and writes
`results/reuse-ab.md` (hidden tests, milestones, wall time, what REUSE chose).

## 8. Next

- After the kits' `libs-2026-12` pull requests merge: `agentbox kits sync` with no ref. Pi WorkStation's own starters
  (`kit/starter*`) could load UI SDK the same way.

- Run `results/reuse_ab.py` (needs the GPU queue) and keep REUSE on only where it helps.
- A project that starts empty in build mode is "new" for the whole build (kind decided once): it gets the house
  rules in the prompt but not the house checks; re-detect after the first GREEN, or have build mode start a new
  project with `agentbox new`.
- The checks are patterns: watch the builds' GREEN refusals for false positives (a local named like a parameter,
  `amount` that is not money) and narrow the rules from them.
- ruff / coding-core's ESLint config as checks when the project has them installed (no downloads).
