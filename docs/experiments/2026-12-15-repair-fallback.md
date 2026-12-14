# Rejected structured repairs: bounded native fallback

## Observed failure

Nav's retained Flint worker ended with `Line edit has no effect; unchanged files are not progress.` The rejection was correct: its proposed line replacement changed no bytes. The host had already spent three failed recovery attempts for the unchanged task, but had no alternate path after rejecting this response. The UI settled with the task unfinished.

The source of confusion predates that reply. A stale-hash edit had proposed escaped Python and placeholder `pass` tests. `recover()` carried that unverified replacement forward into subsequent fresh checkpoints and recursively appended output-limit failures. The protocol asked for the failed edit's intent while the checkpoint contained a bad proposal alongside current source and real test diagnostics. This is contradictory task guidance, not evidence of a server crash.

## Change

Exact-edit recovery retains the actual tool error, current source, task acceptance criteria and recorded check diagnostics; it discards the failed replacement text. Output-limit/no-action recovery no longer recursively repeats that proposal.

A no-op or malformed constrained JSON response can switch once to ordinary scoped native edit/write tools within the already charged recovery attempt. The host persists `repairFallback` against the same task/artifact/acceptance key, prioritizes the failed file in current source, exposes only native writers for that path until an actual artifact change, and disables the constrained adapter for that key. Restarting cannot repeat this fallback or replenish the three failed attempts. The failed-attempt count is preserved, including an already exhausted count. A later unsuccessful worker still stops normally. Unexpected native/embedded calls during the constrained protocol do not receive this fallback.

Scope, hash checks, no-op rejection, TDD evidence, checkDue, read allowances, baselines and publication guards remain in force. No-op output never becomes a successful edit. Real implementation remains the model's responsibility.

## Verification

A real Pi SDK regression performs an actual failing assertion, a stale exact edit, a constrained no-op rejection, a native scoped repair and an actual passing assertion. It leaves unrelated work and test bytes intact. Host regression checks the one-time fallback at three failed attempts, persists/reloads it, rejects a second fallback, retains attempts and acceptance data, and disables constrained repair. Invalid JSON and native tool escape regressions retain bounded incomplete stops. Full suite: 389 passed, zero skipped.

This proves controller behavior with deterministic responses. It does not establish autonomous success on Nav or a general model-quality gain. Follow-up live observations belong below, including failures.

## Principles

- Treat a failed patch as rejected data, not the next worker's specification.
- Retry with a changed, bounded strategy. A fresh context with the same contradictory guidance is not a new strategy.
- Separate protocol rejection, no artifact change, failing checks and process failure in both logs and UI.
- Test the full lifecycle with deliberately invalid replies. Verify real bytes and executed checks, not a model's claim or a tool's successful return alone.
- Keep retry limits durable; preserve safety boundaries while offering an actionable fallback.

## Live follow-up

The original Nav process was idle after the rejected no-op. After backing up its workflow and installed modules, the recorded rejection was transitioned once to native fallback through the host API. Attempts remained 3/3; task specs, baselines and executionProgress were byte-equivalent JSON before/after. No Nav implementation was edited by the maintainer.

The first live fallback resumed bounded reads, attempted an out-of-scope `ls_tools.txt` probe, then tried to inspect the scenario checker. It did not demonstrate useful implementation. This failed live trial prompted a narrower fallback: prioritize the failed file in checkpoint source and expose only scoped writers for that file until an actual artifact change. An additional SDK assertion caught an initial missing loadout refresh; that was corrected before the final full-suite run (389 passed). Ordinary tools/checks become available again after a real change. Final live behavior must be read from traces, not inferred from those fixture results.

The narrowed live worker also tried `task_edit` with a `REPLACE_HASH` placeholder against a task spec. It was blocked without execution. Native fallback now exposes only ordinary edit/write, removing the hash-line protocol that caused the confusion. The SDK regression deliberately attempts the placeholder-hash tool before the successful native repair and confirms it cannot execute. This targets tool selection; autonomous test quality still needs actual check evidence.

The live worker ultimately wrote a changed `tests/test_tui.py`; the host refreshed its checkpoint against the changed artifact (new retry key, rather than a ledger reset). This establishes an actual write after the no-op stall, not verified Nav correctness. The final tool-filter change also blocks hidden task_edit calls at the SDK event boundary, not merely in the provider's advertised tools. The regression confirms a placeholder-hash call does not execute or consume another recovery attempt before native edit and actual red/green. Final full suite: 389 passed, zero skipped.
