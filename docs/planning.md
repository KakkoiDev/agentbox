# Planning, verification and recovery

Native parent sessions enable planning by default. Start `agentbox --net` to research with the existing SearXNG service before choosing an approach. Use `--no-plan` for quick tasks and benchmarks. Disposable children skip the parent workflow.

The `plan` tool writes `.agentbox/plan/INTENT.md`, `ROADMAP.md`, `SOURCES.md` and `tasks/001.md` onwards. The primary model must propose intent, ordered tasks, explicit file scopes, acceptance criteria and executable check argument arrays before implementation. It owns integration; children only accelerate bounded work. Existing scaffolding should be reused.

`plan verify` runs the declared checks in a separate sandbox. Failed checks, zero tests for code tasks, out of scope changes or source changes during verification prevent advancement. Positive test counts are recognized for Node, unittest and pytest output. Passing checks are evidence, not proof that the acceptance criteria cover every requirement. Review behavior and test boundary cases.

Use `--auto-git` to commit verified tasks and push with Git/GitHub CLI. The saved `autoGit` preference enables it by default. A new repository is private and belongs to the configured GitHub owner or authenticated account. Preexisting dirty work, unrelated staged files, foreign remotes and ambiguous push destinations stop publication. There is no force push. Use `--no-auto-git` to verify locally without publication. Failed publication leaves the task active.

Host workflow state is stored under `~/.local/state/agentbox/workflows`, keyed by workspace. The Markdown files are readable artifacts; editing checkboxes does not change host verification state. Workflow/check/publication events are recorded in the parent trace.

For small contexts, the launcher reserves compaction space and keeps at most 4096 recent tokens by default, preserving explicit per-model overrides. A generation budget below 512 tokens triggers abort and compaction with at most two recovery attempts per user input. Persistent exhaustion is reported as incomplete. `AGENTBOX_CONTEXT_SAFETY=0` disables this guard for controlled benchmarks.

SearXNG priority is `AGENTBOX_SEARXNG`, saved `searxng.url`, then the local service at http://127.0.0.1:8888. An existing healthy service is reused; otherwise Agentbox starts its shared container. Sessions no longer automatically stop it. VM users need a reachable container address or `searxng.vmUrl` for a configured loopback service.

## Failure investigation: nav, 2026-12-13

Run a02739d0-93bb-4bb1-9c23-7814873f8b67 loaded neither planning nor context safety. Its final assistant response ended with `length`, one output token and no content, after 29325 cached input tokens plus 71 new input tokens. Continuing in the same full context could not produce useful work. The preceding nav run showed the same starvation pattern. The source implementation of planning was still staged, so claiming it was active would have been incorrect.

Regression coverage exercises the no-plan write gate, missing-roadmap continuation, active file scope, failed/zero-test checks, source mutation, publication failure, persisted tasks, bounded compaction and Git publication policy. GitHub creation/push commands are mocked in publisher tests; they do not claim a live remote publication test. These changes do not implement the nav application itself.

The first live smoke test failed before Pi initialized because its stdout/stderr were redirected to an external temporary file denied by the sandbox. A standalone sandboxed `pi --version` passed. Retesting uses pipes rather than granting access to unrelated temporary files; this preserves the sandbox boundary.

Live installed Majorana smoke run `5e40ade6-e747-496c-9968-cf0f8c50c7e5` completed successfully: it created the intent, roadmap and one scoped task, wrote `answer.txt`, executed a Python byte-equality assertion through `plan verify`, and advanced the roadmap only after exit zero. Independent inspection confirmed exactly six bytes `READY\n` and no repository creation (`--no-auto-git`). The model incorrectly wrote “10 bytes” in its intent prose, while its acceptance check and final six-byte report were correct. This is a measured documentation defect; checks do not establish that every prose statement is accurate. The test does not demonstrate live context-exhaustion recovery; that path has deterministic hook regression coverage.

Validation: all 283 tests passed outside the outer tool sandbox, including macOS isolation tests. After tightening the continuation reset hook, all 14 focused workflow/context/search tests passed again.

## Blocked discovery and echo loop, 2026-12-13

User run `85c50322-a1bf-4066-86c2-b42c5ee9f8e2` attempted the same `bash` command, `echo hi`, 79 times. Each received the planning gate's identical denial. Before that, the gate rejected compound read-only discovery (`pwd && ls`, and `ls; cat`) because it accepted only a single command. No plan was proposed. This exposed an overly restrictive gate and a missing bound within the tool-use loop: settle-time continuation limits do not constrain an agent that keeps issuing tools.

The gate now recognizes a limited compound discovery grammar (read-only commands, pipes, separators, stderr discard/merge), while rejecting substitutions, write redirects and other executables. This is workflow guidance; the OS sandbox and verification scope remain necessary. Four consecutive identical tool calls abort the turn before the fourth executes. Six planning denials without successful plan progress also abort it, even when calls vary. Further provider requests are aborted until new user input; automatic continuation cannot restart the stopped loop. The UI reports incomplete work.

Regression tests replay repeated `echo hi` calls and varied blocked writes, check that stopped turns do not continue, that new user input resets the budget, and that compound discovery works while write/execution syntax remains blocked. General lesson: test recovery with repeated failure traces, place bounds inside the actual tool loop, and validate ordinary discovery patterns rather than only hand-picked successful requests.

Validation: all 286 tests passed, including native sandbox checks. An attempted live repetition test (`13541e18-dcbe-4686-8455-e070f8b58848`) was inconclusive: Majorana refused the artificial ten-call request, then the missing-roadmap continuation hook prompted an unnecessary follow-up. The disposable test was terminated; it does not count as a live circuit-breaker pass. Deterministic hook tests replay the observed echo loop and confirm abort before attempt four executes. A remaining limitation is that planning's missing-roadmap continuation can be over-eager for diagnostic/chat requests; `--no-plan` remains available for those.
