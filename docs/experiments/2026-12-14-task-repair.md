# Targeted task repair, 2026-12-14

## Failure and diagnosis

The user's report was correct: live Nav was still stalled after the earlier repairs. Run `0cdb1baa-7e41-4271-81fc-afd95c0f0d0b` made 47 searches and 28 fetches without an edit or check. The scheduled supervisor reproduced unbounded research during request review and fixed it in `7d20234`. Its next live run, `b4f94a8d-4c9c-428d-87da-74879d5ed724`, stopped on the original specification blocker after malformed reconciliation updates, a `continue` decision, and exhausted full-task revisions. Preventing research loops did not establish useful implementation.

The repair interface demanded the whole task specification to add two scope paths. Three malformed full-task revisions had already exhausted its persisted allowance. Restarting did not restore the allowance or provide the source snapshots consumed by earlier sessions. The model also received instructions to use an exhausted operation. This was a reachable dead end, not a completed task or a process crash.

## Change

`task_patch(include_files, test_files, add_checks?)` makes a targeted, additive repair after a recorded specification blocker. It retains the original task identity, intent, acceptance criteria, baseline, existing files, tests and checks, along with all other roadmap tasks. It cannot remove an existing check or reset discovery/context/full-revision counters. It invalidates prior red/green evidence and still requires real red and green checks for code tasks.

Targeted repair has a separate persisted maximum of three attempts per unchanged task artifact state. Invalid attempts count. A successful repair returns a bounded source overview as part of its mutation result, including when general snapshots were previously exhausted. It does not reopen general discovery. This is an explicit additional, bounded recovery route; the full-revision allowance is not reset. An unresolved blocker, pending request review, or exhausted targeted allowance still prevents advancement.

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
