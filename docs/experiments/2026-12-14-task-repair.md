# Targeted task repair, 2026-12-14

## Failure and diagnosis

The user's report was correct: live Nav was still stalled after the earlier repairs. Run `0cdb1baa-7e41-4271-81fc-afd95c0f0d0b` made 47 searches and 28 fetches without an edit or check. The scheduled supervisor reproduced unbounded research during request review and fixed it in `7d20234`. Its next live run, `b4f94a8d-4c9c-428d-87da-74879d5ed724`, stopped on the original specification blocker after malformed reconciliation updates, a `continue` decision, and exhausted full-task revisions. Preventing research loops did not establish useful implementation.

The repair interface demanded the whole task specification to add two scope paths. Three malformed full-task revisions had already exhausted its persisted allowance. Restarting did not restore the allowance or provide the source snapshots consumed by earlier sessions. The model also received instructions to use an exhausted operation. This was a reachable dead end, not a completed task or a process crash.

## Change

`task_patch(include_files, test_files, add_checks?)` makes a targeted, additive repair after a recorded specification blocker. It retains the original task identity, intent, acceptance criteria, baseline, existing files, tests and checks, along with all other roadmap tasks. It cannot remove an existing check or reset discovery/context/full-revision counters. It invalidates prior red/green evidence and still requires real red and green checks for code tasks.

Targeted repair now has a separate persisted maximum of three failed or non-progressing attempts per unchanged task artifact state. All attempts remain in an audit counter. A useful scope repair must strictly reduce actual out-of-scope drift; adding unrelated paths is rejected. Successful reductions retain the cumulative failure count rather than spending or resetting it. The existing 30-path and eight-check specification limits still apply. A successful repair returns a bounded source overview as part of its mutation result, including when general snapshots were previously exhausted. It does not reopen general discovery. This is an explicit additional, bounded recovery route; the full-revision allowance is not reset. An unresolved blocker, pending request review, or exhausted targeted allowance still prevents advancement.

Full `task_replan` is hidden when its own allowance is exhausted. Current errors, next-action guidance, the system prompt and supervisor instructions name the smaller repair route. The bounded overview implementation is shared with ordinary task context, preserving its size, scope and symlink restrictions.

## Validation

New host/extension regressions cover exhausted full revisions, original baseline and pending-task preservation, unchanged acceptance checks, persisted targeted limits, review gating, no manufactured artifact progress and source delivery after exhausted snapshots. A real Pi deterministic-provider test runs reconciliation, targeted repair, actual failing Node assertion, an edit and passing Node verification. It inspects provider-visible tools and verifies the retained scratch artifact.

The first fixture incorrectly expected scope checking without any scoped artifact change. The host correctly rejected that earlier with “No task artifact changed.” The fixture now changes the answer before reproducing the outside-scope drift. No guard was relaxed to satisfy the test.

## Live Flint trials

Run `node tools/bench-task-repair.mjs` for the guided experiment or add `--unguided` to ask for the outcome without prescribing tool calls. These are explicit inference experiments, outside `npm test`. Each saves its prompt, calls, host state, stdout/stderr and report in a private temporary directory. Success requires a verified task, exact output bytes, unchanged behavior test and scratch file, and the original baseline. Timeout is 180 seconds.

Both modes use the actual default Flint model through local Ollama, real Pi and real Node checks, with high thinking, a 32,768 context window and 8,192 output-token setting. Network research and other Agentbox extensions are excluded to isolate planning/repair dispatch. This is a small contract test, not a representative coding benchmark or proof that Nav is complete.

| Trial | Result | Duration | Observed behavior |
| --- | --- | --- | --- |
| Guided, `agentbox-live-repair-Pq93ZX` | Passed | 84.003 s | Four rejected reconciliation calls containing task changes under `continue`; then successful reconciliation, `task_patch`, real red, edit and green. Nine tool calls total. Test, scratch and baseline unchanged. |
| Unguided, `agentbox-live-repair-5YFFKE` | Failed | 25.449 s | Echoed the identical roadmap title under `continue`; the host rejected it as a change. Repeated status calls stopped with no implementation. |
| Unguided, `agentbox-live-repair-9QIwad` | Failed; stopped deliberately | 86.576 s | Echoed the unchanged task, then tried `update` with additions instead of replacements. A duplicate title without an ID was accepted as a new task. The isolated Pi was stopped after the invalid duplicate state was confirmed; artifacts retained. |
| Unguided after fixes, `agentbox-live-repair-a0wrQ8` | Passed | 92.292 s | Reconciled, used targeted scope repair, recorded red, edited to exact READY and verified green. A stale status call and short recovery write were rejected; four Bash probes followed the edit before final declared verification. Original test, scratch and baseline retained. |

## Additional fixes driven by the unguided failures

The host now accepts exact roadmap/task echoes under `continue` as a no-op, without applying any of their fields. Actual changed files, checks, criteria or unknown task fields still require `update`; regressions assert the persisted tasks remain byte-for-byte equivalent. An unfinished task title cannot be appended as new work even when the model omits its ID, preventing an accidental new baseline. Completed tasks can still receive genuinely new follow-up tasks. During review the provider schema omits unrelated briefing fields and todo-only fields after task preparation; their registered legacy dispatch remains compatible.

Validation after these changes: all 349 harness tests pass, zero skipped. This includes the actual Pi deterministic red/edit/green path and the previously required lifecycle and research-dispatch tests.

## Lessons

Test the actual stuck persisted state, including spent allowances, rather than starting each regression with fresh budgets. Give narrow repair operations narrow arguments; repeating a complete specification creates opportunities to lose IDs, tests or requirements. Match model-visible tools and all instruction sources to the legal next action. A successful repair must supply enough current source to implement after a restart, while retaining bounded admission. Count real edits and verification evidence separately from normal guard stops, test-suite passes and model statements of intent. Record failed model calls even in an ultimately successful trial.

## Nav integration and the removed-tree case

After fce8a8b, live Nav run 20548f77-d882-42da-bee0-5fbbce1bf52a reconciled successfully and invoked task_patch. It first adopted only the ten scope paths in the check error. The next check reported more removed nested scaffold files. Enumerating another ten exceeded the 30-path scope limit, but the error only said paths must be project-relative. The model then correctly used nav/ and retained the original baseline. The scope overview still reported a separate scratch_hc/app/logic/probe.py change, so further real checks and legitimate artifacts remain necessary. No task completion is claimed.

The root assistant mistakenly interrupted inference immediately after that successful nav/ repair while checking remaining attempts; this was an intentional UI cancellation caused by the assistant, not another harness crash. The same Pi session was resumed with its preceding source context and instructions to write actual behavior tests before proceeding.

Scope validation now distinguishes the 1–30 path bound from invalid paths and explains trailing-slash directory scopes. Bounded overviews report drift_total across ALL out-of-scope changes and up to 16 grouped scope_suggestions, alongside the first 60 detailed entries. This avoids treating a clipped manifest as complete or spending attempts enumerating a removed tree. Suggestions do not change scope; the model must explicitly request the repair. A 75-file removed-tree regression verifies the total, bounded details, directory suggestion, explicit over-limit error, successful directory repair and real verification. All 350 tests pass, zero skipped. The current live session was kept running while the guidance was installed for future sessions.

Mid-session follow-up evidence: after resuming the interrupted Pi, Flint copied r23 from older tool results while the current provider schema and system workflow correctly required r24. The stale-token error instructed it to call status but omitted the replacement token, adding another round trip and triggering compaction. Stale-token errors now include the actual current token directly; they still reject the stale operation and require the model to reconcile the latest request. The review-ID regression asserts both the corrective token and that review remains pending. This is corrective feedback, not automatic acceptance of a new user request.

## Successful repair was incorrectly consuming the stop budget

The resumed Nav run then hit a remaining added scratch_hc/app/logic/probe.py path. Its two successful partial scope repairs and one failed over-limit repair had spent all three original targeted attempts, so even the correct final repair was stopped. This reproduced a second recovery dead end. Three useful configuration corrections are not equivalent to three non-progressing calls.

The guard now counts failed/non-progressing targeted attempts, retaining an audit of every attempt. For scope blockers, valid patches must strictly decrease the actual out-of-scope change count before any candidate state is applied; irrelevant path additions fail. Useful reductions neither increase nor clear the failure count, and all general discovery/context/full-revision counters remain unchanged. Original task requirements, checks, paths and baseline still cannot be removed by this route. The 30-path/eight-check bounds remain. Old total-attempt state migrates once to the separate failure-counter format because it did not record which attempts succeeded; the previous total remains in state and a migration event records it. This one-time migration is explicit, not evidence that older failed calls never happened.

A regression starts with a legacy spent total, rejects an unrelated scope addition, then performs four useful scope reductions while preserving the one failure and original baseline, and finally verifies. The earlier three-invalid-attempt/restart test still stops. All 351 tests pass, zero skipped. The current stopped Nav session requires the updated host to make its remaining correct repair; no manual Nav artifact or baseline change is supplied.

## Recorded red followed by repeated checks

Live Nav trace ff2e7f3f-c389-47b5-9e8c-198d4825c317 successfully reconciled and repaired the last scratch path. It then submitted two red checks in a single provider batch: one failed against the host's busy-operation guard while the other recorded a real failing assertion. Flint submitted more reds without editing and stopped. Neither the successful scope repair nor a valid red is an implemented behavior; no new Nav source/test artifact was observed.

The host now fingerprints scoped artifacts when recording red. The extension hides checks while that fingerprint is unchanged, and guards stale red/verify calls with an instruction to edit. Actual scoped changes restore checks; polling does not. Red results include bounded current source, so a resumed model retains an implementation path after its earlier context snapshots were spent. Identical concurrent checks share one execution; different concurrent checks are rejected pending completion. Reconciliation synchronizes real external changes before presenting the tool loadout. No baseline, acceptance check, test immutability rule or completion criterion is relaxed.

All 352 tests pass, zero skipped. The real Pi regression emits parallel identical reds, another stale red, a real edit and green; only two check processes execute, and provider schemas hide/restore checks around the edit. This scripted dispatch test proves guard behavior, not Flint's ability to choose an edit.

Actual unguided Flint trial agentbox-live-repair-jP3gFj failed in 31.947 seconds before reaching this transition: it repeatedly supplied a changed intent and task checks under decision continue. The host correctly rejected the changes; the model did not correct its call. This failure remains open and is retained alongside the previous successful trial. One success does not establish reliability.

The guided post-fix trial agentbox-live-repair-FYOwjW passed in 104.056 seconds with exit zero and no active task. It made five reconciliation attempts before succeeding, then task_patch, real red, edit and green. The report confirms exact output, original baseline, unchanged behavior test and retained scratch. Thus the red-to-edit transition works with actual Flint in this small guided case; reconciliation remains unreliable without guidance.

Installed dbb2ac6 into both local runtime copies after verifying their previous bytes against 3f96987 and backing them up privately at /tmp/agentbox-red-edit-backup-h7cpyaq5. The custom launcher was preserved. Halted Nav Pi 42371 was positively identified by parent and working directory and stopped before one restart. New trace 14334bd2-7c02-4d87-a4d4-139a15a08ca5 successfully reconciled r28; its next advertised tools are edit, write, task_check and write_task_test. Existing legacy red lacks the new fingerprint until rerun; that first new red will provide source and activate the edit-only transition. No new Nav source artifact had been observed at this checkpoint.

## Continuation paraphrases and syntax-repair loops (latest investigation)

Trace 6599a08e-608f-4140-b842-b688fcdcd335 shows the same failure after a real `continue`: Flint repeatedly selected decision continue but supplied paraphrased task titles, shortened criteria/scope, and a different check executable. The generic error told it to choose update; that then required unrelated fresh web research. This is a protocol mismatch compounded by model instruction-following errors, not evidence that the requested Nav behavior was ambiguous. The broad multiaction tool schema encourages copying optional task specs even when the intended operation is non-mutating.

The extension now sends only action/request_id/decision/summary for an explicit continue. It reports extra discarded fields to the model. The host's strict direct API remains unchanged, including stale-token checks and explicit update/import handling. This cannot replace task specs, adopt a new baseline, clear a scope blocker or spend/replenish discovery/revision budgets. New requirements still use update. A real Pi replay submits contradictory complete task fields and proceeds through the original task; a persisted-state regression compares tasks, intent, roadmap and counters before/after.

Earlier trace 14334bd2 wrote tests but introduced `Path(__file__).resolve()..parent.parent`, then retried red. The supervisor's d9d7214 correctly restored missing check diagnostics, but a rejected syntax check still left checks advertised. Recorded-red gating did not apply because invalid syntax never records red. Syntax rejection now persists a fingerprinted repair condition and returns the diagnostic plus up to 20,000 characters of current scoped source. Checks are paused until a real scoped edit; the condition survives restart and polling, and resets only when scoped content changes. Automatic settling also respects this edit requirement instead of rerunning a hidden check. Ordinary failing assertions, dependency failures and scope blockers keep their existing distinct handling. The regression runs syntax failure, exact repair, meaningful red, implementation and green through real Pi.

All 355 tests pass, zero skipped. An initial run caught an expected contract change in the old diagnostic-bound test; it now checks a bounded combined diagnostic/source response and permits only the new repair field to change in persisted state. Another fixture initially emitted an incomplete replacement task and failed Pi schema validation before execution; the corrected fixture uses complete, valid contradictory fields so it exercises the actual continuation boundary.

The code handoff now asks for the first concrete diagnostic to be repaired with a small edit, rather than rewriting the whole suite, and explicitly rejects vacuous assertions in its guidance. Existing Nav tests contain an `or True` clause; this investigation did not silently rewrite them or count them as accepted evidence. Model code quality still requires behavioral review even when protocol recovery succeeds.

General prevention: test failed as well as successful transitions, replay the exact optional fields emitted by the local model, distinguish a spec mutation from a non-mutating continuation, expose source together with actionable diagnostics, and make every automatic continuation follow the same check/edit state as model-visible tools. Preserve failed live trials; deterministic guard tests cannot establish model reliability.
