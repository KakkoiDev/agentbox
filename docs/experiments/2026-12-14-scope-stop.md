# Scope stop: inspection probes instead of a concrete syntax repair

## Evidence

Nav trace `5bfa8d32-f888-4ffa-b6a1-b066f95bbafb` settled normally at14:19:53UTC after six blocked calls. Its last action was write, content `x`, targeting `/Users/kakkoev/Code/nav/.venv/lib/python3.13/site-packages/textual/binding.py`. That is a misspelled home path and an installed dependency, not a writable task source. The model's immediately preceding reasoning said it wanted to *read* the library. Blocking this write was correct; expanding scope to permit it would make recovery worse.

The last executed check at14:15:09UTC had already identified `app/tui.py:66`: `def action_cursor_down(self) self.entries:` followed by `SyntaxError: expected ':'`. The model then used both snapshots, discussed rewriting files and inspected libraries instead of fixing that source line. It had spent the native-read allowance. The generic scope error suggested read/task_patch without establishing their availability. task_patch was unavailable because this was not a host-verified specification blocker. The stop is bounded model/tool-selection failure, not a server crash.

The previous budget fix did not establish model reliability. This run lasted107 provider requests and still made misspelled-path/library probes. Do not treat successful context recovery, readable source delivery or passing harness tests as proof that the model implemented Nav correctly.

## Repair

Source-check failures now persist a bounded diagnostic in the host. For a Python SyntaxError with a known scoped final traceback frame, status supplies the exact project-relative path, line, error and nearby current source. This is shown as a plain-text immediate repair in NEXT on every provider request, including after compaction/restart and with both source snapshots spent. The model is told to make the smallest exact edit and execute the declared check, rather than rewriting tests or inspecting a library for a parser error. A real artifact change clears the old focus and retains checkDue.

Existing failed-verification results provide a migration fallback for old live repair states that predate this field. Unknown, external and missing-name-import locations are not attributed to an earlier scoped test frame. No guessed target is emitted. The source excerpt is bounded, text-only, inside declared scope and tied to the current repair fingerprint.

Out-of-scope write/edit errors now explicitly identify the operation as a mutation. They supply available scoped project-relative targets and the active concrete repair when known. General guidance distinguishes remaining native-read allowance from exhausted inspection. task_patch is advertised only for an actual host specification blocker; otherwise the message states that it is unavailable. No write boundary, baseline, test assertion, stopped-loop limit or acceptance requirement is relaxed.

## Validation and intermediate failures

All373 tests pass, zero skipped (`/tmp/agentbox-scope-focus-final.log`). Real Pi replay covers both import and syntax failures, an installed-dependency probe rejected without mutation, host/Pi restart, the actual refreshed provider NEXT, minimal source repair and actual assertion-red/edit/green with original baseline/test bytes preserved. Host tests cover spent reads/snapshots, source-focus persistence/clearing and external/import-frame exclusion.

The initial focus test exposed macOS `/var` versus `/private/var` path aliases. Failure locations are now canonicalized before matching declared scope. An existing state-integrity assertion also needed to explicitly admit the newly persisted bounded diagnostic; it still compares the entire remaining state, baseline, budgets and task evidence unchanged. Neither failure was hidden by weakening scope or verification.

## Principles

- A read intention sent through write is not authorization to modify a dependency. Identify the operation mismatch and return a legal concrete next action.
- Distinguish typo paths, read dependencies and missing implementation scope. Scope expansion is not a universal recovery mechanism.
- Preserve the last actionable diagnostic across compaction and process reconstruction. Error text buried in a prior tool result or JSON overview is not equivalent to a clear current repair instruction.
- A parser error with a known source location needs a small source edit before API research. Do not rewrite tests to hide it or claim a collection failure as red evidence.
- Resolve real paths before comparing scope, and never blame an earlier test frame for an external or import error.
- Test provider payloads and native dispatch, not just host state. Evaluate a model's next proposed action as well as final artifacts. Keep unsuccessful probes and long-session outcomes in the report.
- Prefer project-relative paths. Compaction file inventories may contain attempted or misspelled reads; they are not authoritative evidence that a path exists or was successfully inspected.

## Installation

The two changed runtime files were installed only after matching prior bytes to main at7ef0836. Backup manifest, unchanged launcher hashes, previous trace and pane: `/tmp/agentbox-repair-focus-backup-_7k1siwt`. The halted Pi7299/parent7264 was positively identified by command and Nav cwd before intentional termination. No application code/test/baseline was changed by this maintenance agent. Nav remains unverified.

## Actual Flint comparison: wording failed; tool narrowing succeeded

A local-only replay used the actual final provider request, same high-thinking model, seed42 and requested2048 completion-token ceiling for each condition. Proposals were recorded without tool execution. `tools/bench-repair-focus.mjs` applies an edit proposal to an in-memory source string and runs Python AST parsing against that string; it never writes the application.

- Baseline, `/tmp/agentbox-repair-focus-Os9zH5`:85.825seconds,14913 prompt tokens,2742 reported completion tokens, chose write_task_test; no syntax repair.
- Focused NEXT wording with the same available tools, same experiment directory:74.008seconds,14968 prompt tokens,2237 reported completion tokens, also chose write_task_test; no syntax repair. This directly falsified a wording-only fix.
- Focused NEXT plus edit/write declarations narrowed to the exact parser-error path, `/tmp/agentbox-repair-focus-sTM0vU`:62.563seconds,14877 prompt tokens,1683 completion tokens. Chose edit on app/tui.py; the proposed edit produced syntactically valid Python in the isolated string check. No tool executed on Nav. This first narrowing replay changed declarations while leaving the old textual tool inventory; the runner was then corrected to refresh that inventory too, matching production. Keep that fixture limitation visible.

Reported completion usage exceeded the requested ceiling in the first two replays; the ceiling is a request parameter here, not a proven strict service limit. A single syntax-repair success is not a full coding benchmark or proof of Nav acceptance.

The final production recovery therefore has a narrow temporary substate: ONLY when a scoped parser location and current source are known, provider schemas expose edit/write with path fixed to that file. Stale test-writer/inspection/check attempts receive the concrete repair rather than executing. After an actual artifact change, that focus clears and the declared check is exposed through existing checkDue handling. Imports, unknown/external locations, ordinary behavior failures and normal implementation retain their existing bounded reads and task tools. This is not blanket closure of inspection or permission to rewrite validators. Real Pi and host tests cover the transition and original red/green requirements; all373 tests still pass after narrowing (`/tmp/agentbox-narrow-source-full.log`).

The corrected replay with both narrowed declarations and refreshed textual inventory also passed: `/tmp/agentbox-repair-focus-ve78Hx`,72.060seconds,14869 prompt tokens,2154 reported completion tokens, edit on the correct source and a valid AST after applying the proposal to a string. Thus two isolated narrow-tool trials passed while the baseline and wording-only trials failed. This remains a single-error proposal benchmark; none of these tool calls executed on Nav. The final real Pi replay additionally asserts the actual edit/write-only schema and exact source-path enum across restart (`/tmp/agentbox-narrow-source-schema.log`).

Final runtime narrowing was installed after exact checks against the prior installed repair-focus version; its bytes are preserved under the backup's pre-narrow directory. After the successful comparison, the saved Nav roadmap was resumed once with plain agentbox --net continue. Observe its real edit/check sequence before claiming this fixes the broader task.

## Live result after installation

Trace `0636a8d4-de4c-4c80-8488-9cf4d2dbe23f` reconciled the existing roadmap and advertised only edit/write, each with path enum app/tui.py. The actual provider NEXT included line66 and nearby source. At14:40:12UTC, Flint successfully edited action_cursor_down into valid Python. At14:40:30UTC, task_check verify executed the declared pytest command and reached the scenario/test-name assertion instead of the parser error. This establishes an actual source repair -> real check transition, not just a proposal benchmark. Nav is still unfinished; the productive session was left running with the20-minute supervisor restored.
