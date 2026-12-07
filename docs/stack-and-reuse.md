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
htmx), gaming-core, p2p-core, link-core, jp-core. 238 entries on 2026-12-07.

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

## 5. Next

- `agentbox new`: start a project from a kit starter (writes `.agentbox/stack.json`).
- Architecture checks for the house stack, run like the project's checks: functional-style lint rules (coding-core's
  ESLint config, ruff rules), test-core's end-to-end coverage checker (every control has an e2e step).
- Measure it: agentbench's build-mode bench with and without REUSE, on new and legacy projects.
