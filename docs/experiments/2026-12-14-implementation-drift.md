# Implementation drift despite a prepared roadmap

## Observed problem

Nav trace `8c4f4a64-2258-4405-8e95-6012f0464046` was formally in implementation, not planning: `needsReview=false`, roadmap/tasks prepared, and `plan` absent from the provider tool list. At the initial investigation it had 28 Bash calls and five write/edit attempts (including a failed exact edit). Later it spent multiple minutes rereading scenario tooling and requesting exhausted context instead of implementing. Its prose kept redesigning the whole feature and reasoning about how to satisfy red. This was an exploration/reasoning loop, not a spontaneous process crash.

The existing task is broad: filesystem logic, a Textual UI, multiple key behaviors, translation, cleanup, scenario tests and packaging. A prepared checkbox alone does not make that a small coding step. The model also wrote tests with persistent project scratch output, introduced another syntax error, and used too-large exact edits. These are model-quality failures as well as harness-design issues. No root-authored Nav implementation was substituted.

## Why previous controls were insufficient

1. An actual scoped edit reset discovery to zero and immediately restored Bash/read. That rewarded even a small correction with eight more exploration calls before any verification. This repeated edit/read pattern could continue indefinitely without green.
2. Refreshing the state did not remove earlier-stage instructions: the implementation system message still contained the roadmap/reconciliation manual, briefing choices, old review changes and assumptions. On a replay of the actual Nav state, owned planning content measured 12,915 characters; the phase-specific version measured 4,568 (whole system text 20,674 to 12,327). These are character counts, not token or speed measurements.
3. `red.recorded=true` represented historical evidence but did not say whether CURRENT test bytes matched it. The model oscillated between verify, recollecting tests, and planning a whole implementation before a meaningful red.
4. Telling the model the TDD order did not reliably enforce it. Two otherwise passing live trials first implemented READY, then restored WRONG to manufacture red. End-state verification alone missed this process failure.
5. `task_context` expected project-relative priorities while the model reused absolute paths from ordinary read calls. An in-workspace priority could therefore fall back to an overview, spend a snapshot, and prompt more reading.

## Changes

Implementation gets a short phase-specific contract and a compact view of the active task, original goal/user flow/acceptance criteria, roadmap and current execution state. Earlier planning/review instructions are omitted from that phase, not erased from persisted history. Genuine pending review and specification repair keep their own routes.

After discovery exhaustion, a scoped edit restores bounded current-source snapshots but sets persisted `checkDue`. General exploration remains paused until a declared check actually executes. Several small edits, status calls, reconciliation and restart cannot clear it. A scope-blocked check cannot count as execution. The next task does not inherit the previous task's pending check. This is a check-after-edit boundary, not a permanent ban on subsequent research or shell implementation.

`red.current` compares the recorded test snapshot to current test hashes. The provider advertises `red` when current tests lack evidence and `verify` after a recorded current-test red. Historical red remains available but cannot imply current tests were observed failing.

Before a first non-test source edit with no current red or prior check attempt for the current artifacts, the extension runs prerequisite red itself. Successful red precedes and admits the requested edit. Collection failures return diagnostics and block that edit once, allowing the concrete stub/source repair on retry. The attempt is fingerprinted against all scoped artifacts, so a repaired stub needs a fresh check before the next implementation edit. An attempt is not accepted red evidence; unchanged tests and real green remain required. A no-artifact check rejection does not forbid creating the first source artifact. No baseline or acceptance rule is relaxed. Tests can be written before this prerequisite. This protection covers edit/write tools; arbitrary Bash mutations remain a limitation.

Absolute in-workspace context priorities are normalized to relative paths. Paths outside the workspace retain existing rejection/fallback rules.

## Validation and live experiments

All 360 tests pass, zero skipped. Tests cover persisted checkDue across repeated edits and restart, real check admission before discovery reopens, historical versus current red, provider phase-contract contents, actual Pi tool/action schemas, absolute context priority, automatic red before a source mutation, and a real collection-error/stub/red/green cycle. Existing scope, lifecycle, publication, review and research checks still run.

An older mock emitted only `1 failed`, which is not the host's required behavior assertion evidence; its output now includes an assertion failure. A resumed workflow fixture needed an actual runCheck executor once the test began executing checks. The real Pi fixture now attempts red after writing its test, observes the missing stub, then creates it and proceeds. These fixture changes exercise the new contract instead of granting an unchecked reading window.

| Actual default Flint trial | Outcome | Notes |
| --- | --- | --- |
| `I1RdmN`, intermediate phase contract | Runner passed, 133.363 s | Implemented before red, then restored WRONG before reimplementing. Process-quality failure retained. |
| `gs3SF5`, state-specific action guidance | Runner passed, 102.292 s | Still implemented before red and restored WRONG. Instructions alone were insufficient. |
| `gLPq6t`, prerequisite-check version | Passed, 99.557 s | Real red preceded READY edit, then green; exact test, scratch and original baseline retained. Duplicate concurrent reconcile calls produced errors before successful continuation. |

These are small network-off real-Pi/Flint contract experiments with high thinking, not representative coding scores or proof of Nav completion. Durations are individual observations, not a statistically established speedup. The final tiny attempt fingerprint refinement was additionally validated in the full suite and the collection/stub regression.

## Principles for future agents

Inspect actual outgoing instructions, tool schemas, host state, artifact changes and executed checks together. Formal implementation mode does not imply useful implementation behavior. Keep each active handoff focused on the next observable behavior/error, not the entire workflow manual. After a code change, obtain evidence before buying another discovery window. Separate historical check evidence, current test identity, a check attempt and accepted red/green. Test intermediate event order, not merely final files. Run the necessary prerequisite automatically when a local model repeatedly fails to schedule it. Use temporary fixtures and meaningful assertions. Prepare future roadmap items around single behaviors; do not silently replace this session's broad existing task or adopt a new baseline to make the harness look successful.

## Restart source delivery

Before resuming Nav, inspection confirmed its two old context snapshots were spent. A new Pi session needs the actual current files, not just a task list. Successful reconciliation of a real pending review now includes one bounded current-source overview when implementation is forced, including checkDue. It neither resets nor consumes the persisted general discovery/context counters. Another reconcile without a real pending request fails; status and task_context cannot regenerate this review snapshot. This extends the earlier syntax-repair reconciliation delivery to the observed general exhausted-resume case. A regression starts with both snapshots spent and confirms source delivery with the counters still at eight/two and further context calls still blocked.

Validation after this addition: 361 tests, zero skipped (see final run log). The recurring supervisor was paused during repair to avoid concurrent edits and will be restored after the authorized single restart. The old 42-minute Nav run was intentionally terminated by the root after the exploration loop was confirmed; the boundary error printed during termination is not classified as a spontaneous model/server crash.

## Live import loop after the first restart

Trace232fe705-6e93-463b-a050-e1ba73d3ea17 correctly received the short implementation contract and fresh source after r35. It nevertheless alternated red and verify against exactly the same collection failure: `ImportError: cannot import name read_file from app.logic`. This falsified the idea that concise instructions and action schemas alone guaranteed an edit. After several checks it finally proposed a source write, but the repeated-loop stop had already latched. The root stopped that identified session for the additional concrete repair.

The edit-required checkpoint now covers deterministic source/test failures from both red rejection and failed code verification: syntax errors, missing-name imports, missing Python modules whose paths are declared in the active task scope, and executed assertion failures. Unchanged red/verify calls are hidden and guarded until a real scoped artifact changes. Diagnostics include bounded current source. Missing external dependencies, missing commands and missing-file infrastructure failures are excluded from the assertion classifier; non-code verification is unchanged. A check attempt or collection error still cannot become accepted red. Tests cover local import failures through both red and verify, and a real failed green -> edit -> passing green cycle. This is one source-repair category rather than treating every new exception as another planning operation.

A unit fixture had incorrectly marked every verification failure as a specification blocker; it now marks only the explicit scope error, matching the real host. Full validation after these changes: 363 tests pass, zero skipped. The earlier tiny live-model pass is retained as limited evidence; this Nav outcome is documented as a failed live integration, not hidden behind that pass.

## Current live checkpoint after source-failure gating

Trace441dd66d-ac40-4748-86d0-f23904707e9d reconciledr37 and ran verification. The missing local read_file import paused checks and left edit/write/test-writer tools available. Flint attempted to send a read-only print script through write_task_test; the existing named-test/assertion guard rejected it and did not write that script. It then wrote a larger pilot-test file, used the two refreshed bounded snapshots, and ran red. This is actual test-file work and check execution, but NOT proof of the missing implementation repair or Nav completion. No new app-module repair was yet observed at this checkpoint. The model still spends long periods reasoning about a broad task.

Remaining uncertainty: these experiments do not isolate whether model precision, high thinking, the breadth of the existing task, escaped JSON source views, or some combination explains the remaining weak choices. Do not blame a particular quantization or claim the harness can manufacture coding competence without an ablation. Useful next comparisons are one-behavior tasks versus the same broad task, and readable source blocks versus JSON snapshots, with model/settings/checks held fixed. Measure verified behavior and correct event order, not the amount of reasoning or a single successful final artifact. Leave a productive run alone; a return to unchanged check loops must be diagnosed from trace/state before restarting.

The final implementation/source-failure fixes are installed in both runtime copies and pushed through2267504. The launchd supervisor is restored at1200seconds. Current broad Nav task remains unfinished.


## Supervisor: source repair reopened discovery below the threshold

Live trace `441dd66d-ac40-4748-86d0-f23904707e9d` made 35 tool attempts at the supervisor checkpoint: 16 Bash, five checks, five bounded-context calls, five writes, two test-writer attempts, one edit and one reconciliation. Three host artifact-progress events corresponded to repeated changes to the same test file, not three implemented behaviors. Verification and two subsequent red executions all failed collection on the same missing `read_file` import; concurrent competing check actions were separately rejected/coalesced. No accepted red or green was produced in this run; both roadmap tasks remained pending.

The persisted source-repair fingerprint hid checks, but `forceEdit` considered only discovery exhaustion and checkDue. A test edit reset discovery, the next failed check consumed checkDue, and general Bash discovery reopened despite source repair still being required. Provider requests advertised Bash/read and actual Bash calls executed. This is a host control gap, not absence of a writer: edit/write were available. After repeated requirement/source inspection without repairing the import, the supervisor preserved the trace/pane and terminated positively identified Nav Pi66808 (parent66780, cwd Nav). No new user input had arrived since `continue` at10:05:34 UTC. The boundary persistence error printed during termination is not evidence of a spontaneous crash.

Source repair now forces bounded implementation independently of the eight-call counter. A real edit of that repair state persists checkDue, so the edit must reach an executed declared check before discovery can reopen. Existing budgets, original baselines and specification-repair rules are retained. The regression failed before the change because provider-visible read/bash remained present below eight calls.

The actual Pi CLI/dispatch/restart regression exposed an additional admission defect: Python unittest reports `Ran 1 test` and `FAILED (errors=1)` for an import collection error. This was accepted as red by the broad failure matcher. ImportError is now excluded from accepted red, while local missing-name failures retain the source-repair fingerprint. The replay executes a real Python import failure, rejects six varied hidden Bash calls without creating their marker files, stops normally, reconstructs the host and starts a new Pi process, repairs a minimal stub, rejects discovery before the next declared check, then executes assertion red, implementation edit and green. It asserts the original baseline and exact test bytes remain unchanged. The first intermediate replay failed on the incorrectly accepted import; the final replay passes. This is deterministic provider/tool-dispatch evidence, not evidence that Flint will repair Nav autonomously. No Nav source or test changes were authored by the supervisor.

Validation for the supervisor repair: all 364 tests pass, zero skipped, including real Pi lifecycle and tool-dispatch/restart integration. Nav itself has no green verification.
