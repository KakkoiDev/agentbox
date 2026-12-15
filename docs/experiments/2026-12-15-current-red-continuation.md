# Current red evidence and one timeout continuation controller

## What stopped Nav

The Nav Pi process was deliberately stopped by the supervisor at 2026-12-14T23:17:35Z after repeated inspection. No Nav/Pi process remained when investigated on December 15. The visible `turn_end could not resolve the persisted assistant entry ID` appeared during shutdown; the retained trace ends at session_shutdown. This does not establish an inference-server crash, and this change does not claim to repair Pi's general shutdown boundary bug.

The preceding run wrote tests/test_tui.py, then its declared red check executed 19 tests (11 passed, eight failed), with RecursionError during app construction. No later repair or green occurred. Separate bounded task_context snapshots were still available after native-read exhaustion; their existence was not itself proof that the native-read counter had reset.

## Concrete defects

1. Worker checkpoints preferred task.results over task.red.results. Older verification results reported missing scenario tests, while the newer accepted red on the exact current artifact reported recursion. Subsequent fresh workers therefore reasoned about obsolete failures. Checkpoints now prefer accepted red when its artifact fingerprint matches the current scoped source. Diagnostics retain the beginning and end of bounded output so the first project frame is not discarded behind repeated dependency frames.
2. Keep-going's thinking timer aborted a request, then sent a user-message continuation carrying its thinking tail. Planning already owned persistent checkpoints, so the second controller reintroduced discarded thinking and could put its own nudge into the recorded request. Planning now registers ownership through Pi's extension event bus. In an active checkpoint task it owns the deadline continuation, persists an output-limit recovery, discards interrupted thinking and sends a custom checkpoint continuation. Keep-going defers its settle nudges to that owner. Outside an active planning worker, existing keep-going behavior remains available. The owner is removed when planning shuts down; late completion checks lifetime before enqueueing.

No retry counter, original task requirement, scope, baseline, red evidence or inspection allowance is reset. No Nav implementation was written by maintenance.

## Evidence and verification

Two real Pi/host regressions use actual Python unittest execution. They first record an assertion failure through verify, then change the source to recurse and record a newer accepted red, exhaust discovery/snapshot admissions, reconcile, repair and verify. The resumed provider request must contain RecursionError and exclude the old assertion diagnostic. Four real check invocations cover initial red, old failed verify, current red and green. Test bytes, baseline and unrelated work are preserved.

The second case adds real streamed thinking and a timer-triggered SDK abort with both planning and keep-going installed. Its next request must exclude the discarded thinking, keep the genuine request as `continue`, record the bounded host recovery, execute the repair and reach green without a boundary extension error. Restoring the previous keep-going implementation makes this regression fail because the next request contains the discarded thinking. Both cases pass with the corrected controller. Full suite: 391 passed, zero skipped.

A copied Nav workflow was independently replayed through worker_checkpoint without modifying original state or source. Its bounded diagnostic retains both RecursionError and app/tui.py:21. Temporary replay output and the before/after regression logs were preserved privately. These deterministic tests establish controller behavior, not autonomous Nav completion or model-quality improvement.

## Operating lessons

- Give a worker evidence from the current artifact. An older verification result is history even if a newer red did not replace its storage field.
- Keep the first project frame and final error when bounding a repetitive stack trace.
- One controller owns retries and continuation during a persistent task. Generic chat nudges must not become new user intent or undo checkpoint isolation.
- Stop an active UI generation gracefully before terminating its process. Recheck input/inference timestamps immediately; a supervisor stop is not a model-server crash.
- Require an actual edit followed by an executed declared check before reporting successful recovery. A restarted process or a passing fixture alone is insufficient.
