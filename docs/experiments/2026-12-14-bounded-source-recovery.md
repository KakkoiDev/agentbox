# Recovery must permit reading the evidence needed for an edit

## Incident and diagnosis

Nav trace `7720eda7-a3dd-4216-8e8e-d72f2e33f68d` stopped normally, rather than suffering a server/process crash. The model wanted `test-core/tools/scenarios.py`, a validator dependency. General reads had been hidden, both task snapshots were spent, and the snapshots only covered writable task files. The model attempted a probe write to `task_context_scenarios.py`. Recovery rejected its length before reporting its out-of-scope target. Repeating this six times stopped the turn.

The earlier source-repair gate correctly prevented unchanged check loops, but made recovery too restrictive. This is a harness defect as well as poor model tool selection: there was no direct legal read of the required checker. More instructions to implement could not supply that missing capability. An 80-character heuristic also rejected legitimate small stubs without proving anything about behavior.

## Repair

The production Pi entry point wraps native `read`. During implementation recovery and verified scope-blocker repair, an explicit workspace text file can be read independently of write scope. Output contains actual source lines, rather than JSON-escaped source. Line offsets are one-based. Each chunk is capped at 200 lines/12000 characters; eight distinct file-version/range admissions and 32000 characters persist per unchanged scoped artifact state. Repeating an admitted range reuses its original character allowance, without increasing its excerpt. Ordinary duplicate-call stopping still applies. General Bash/search remain closed.

The host rejects external symlink targets, Git/planning/cache files, directories, binary/non-UTF-8 content and files over 128000 bytes. Request reconciliation and clarification gates still apply. Reads preserve baseline, discovery/context budgets, source-repair fingerprints and checkDue. Only an actual scoped artifact change resets the source allowance; status/restarts and successful no-op tool calls do not.

Core scoped writes/edits no longer have the 80-character/placeholder heuristic. Out-of-scope probes receive the actual scope error and advice to use read. The separate behavior-test writer still requires a named test and assertion. Source edits retain prerequisite red, collection-error repair, unchanged-test red/green evidence, real acceptance checks and host-owned advancement/publication. Allowing a short write is not evidence of completion.

## Experiments and limitations

- Initial unit replay failed because the test fixture introduced its validation dependency after task preparation. That correctly triggered drift detection during prerequisite red. Moving this pre-existing dependency before the baseline fixed the fixture; production drift enforcement was retained.
- An initial absolute-path replay exposed macOS `/var` versus `/private/var` aliases. Read admission now resolves the actual file before comparing it to the canonical workspace, while still rejecting forbidden/escaping targets.
- All 367 tests pass, zero skipped (`/tmp/agentbox-recovery-final.log`). Real Pi dispatch reads an out-of-write-scope validator after exhaustion and completes actual red/green. Host/extension regressions cover spent snapshots, budgets across restart, source-repair/checkDue preservation, symlinks, content bounds, short scoped writes and accurate rejection of probes.
- Actual Flint, same default model and high thinking, ran `node tools/bench-task-repair.mjs --validation-read`. Private artifacts: `/tmp/agentbox-live-repair-RUkNNQ`. Both old snapshots, eight discovery calls and three full revision attempts were spent. Flint read `validation/contract.txt` through native read, repaired scope with task_patch, wrote exact READY, and passed the real Node test. Prerequisite red ran automatically before the source write. Test bytes, unrelated scratch and original baseline were retained. Exit 0; elapsed 94.534 seconds; benchmark passed.
- That successful trial still attempted a planning-directory read and unnecessary shell checks after verification. Those calls failed without altering acceptance. This is one tiny success, not proof of reliable broad Nav implementation, absence of model loops or optimal latency. Preserve these failures in comparisons rather than reporting only final success.

## Principles for the local agent and harness

1. Separate read scope from write scope. A task often needs to inspect validators and dependencies it must not modify. Narrow writes and bounded direct reads can coexist.
2. Audit reachability at every phase: given the exact diagnostic and remaining persisted allowances, can the model legally read the relevant evidence, edit its source, and execute verification? A stop message naming an unavailable tool is a dead end.
3. Validate behavior, not text length. A long placeholder can pass a length threshold; a valid stub may be short. Use actual file changes, tests and scope checks to judge progress.
4. Exercise actual native tool schemas and the production entry point. Mock-only tests that omit the read wrapper cannot establish the model's available actions. Include spent allowances and process reconstruction.
5. Treat probes as evidence of a missing inspection path before adding another denial rule. Prefer one bounded familiar capability over growing collections of recovery-only tools.
6. Distinguish ordinary assertion failures, collection/source errors, specification drift and infrastructure failures. Fix the first concrete diagnostic; never edit a checker or remove assertions to manufacture green.
7. Preserve failed experiments and fixture mistakes. Measure verified behavior, original requirements/test integrity, real red-before-edit ordering, wall time and post-verification waste. A tiny benchmark pass cannot establish success on Nav's broad task.
8. Read the validator's format, update the requested scenarios and implement real pilot behavior tests. Keep pre-existing tests and checker dependencies intact unless requirements explicitly call for their change. A passing logic test alone does not prove a working TUI.

## Installation and live handoff

The three changed runtime files were installed in the package and custom checkout only after matching their prior bytes to main at9447511. Backup/launcher hash manifest: `/tmp/agentbox-bounded-read-backup-pcwvj2iz`; both launchers were preserved. The old halted trace and pane were copied there before terminating positively identified Pi73003 (wrapper72975, cwd Nav). A single `agentbox --net continue` started trace `d8e185ee-aca7-4882-b9a3-ca0e8b4aaea3`, reconciledr41, and advertised bounded read with scoped writers. No Nav source/test/baseline changes were authored by this maintenance agent. Nav has not reached verified completion at this handoff; observe actual tool results and checks before making that claim.
