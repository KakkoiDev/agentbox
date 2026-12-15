# Alternating cached reads after failed verification

## Evidence

Nav run `c7b94b92-f48f-45a0-b480-362c4565d73b`, Pi session
`01a2798d-de52-70b7-adb9-6b603acc740e`, made a source edit and executed
its declared check: 15 tests passed, four failed. It then requested the same
`app/tui.py` / `tests/test_tui.py` pair three times without another artifact
change or check. Returned bytes matched disk; the provider exposed writers.
The agent's claim that these were synthetic benchmark tests was unsupported.
The actual tests include a vacuous `assert ... if False else True` assertion.

At approximately 12:01:44 UTC on December 15, the supervisor pressed Escape
after preserving evidence. The displayed `Operation aborted` was caused by
this intervention. The launcher subsequently exited normally with code 0.
This incident does not establish an inference-server crash.

The controller gap: the immediate loop detector counts consecutive identical
calls. Alternating reads evade it. The host bounds distinct read chunks and
total completed calls, but cached reads previously had no individual delivery
limit. Reusing a read did not consume its admission or character allowance.
Thus these identical reads could continue until the broader 24-result bound
or a monitor interruption. The previous fixes did not address this path.

## Change

Recovery reads now permit two deliveries of the same canonical path, source
hash, offset, capped line limit and literal-search query. The first read plus
one reread remain possible. The third returns a normal tool error instructing
the model to reuse the source and edit, rather than delivering identical text.
Delivery counts persist in the host receipt across worker checkpoints, request
reconciliation and process restarts. Absolute and relative paths share a key.
Legacy receipts without a counter conservatively represent one known delivery;
we do not invent how often historical reads occurred.

Receipt status includes remaining deliveries. When new-read allowance is
exhausted, the provider advertises only reusable receipt paths; once none
remain, it hides readers. Execution still validates stale calls. New focused
chunks/searches and dependency evidence retain the existing eight-chunk and
32,000-character allowance. A real task artifact change resets read receipts
through the existing progress mechanism and enforces the pending check.
Checkpoints and blocked calls do not reset source, checks or recovery limits.
This bounds repeated evidence delivery; it does not force a correct edit.

The implementation handoff now explicitly says existing tests must be assessed
against user intent and done_when, not treated as unquestionable specifications.
It rejects the unsupported synthetic-benchmark assumption and asks for meaningful
behavior coverage in place of tautologies, with red rerun after test changes.
This is guidance, not an automated semantic proof of test quality.

## Verification

* A real Pi SDK integration test dispatches reconciliation, alternating source
  and test reads twice, a rejected third read, a scoped native edit, and an
  executed verification. The fixture reaches green without an abort, preserves
  its task baseline, and performs exactly the expected three Python checks
  (initial red, failed verification, successful verification).
* Replacing only the host workflow with the previous committed version makes
  that integration test fail: the third read is not rejected. Restoring the
  repair makes it pass. A separate host regression exercises checkpoint,
  restart, alias paths, missing dependency evidence and source progress.
* The full suite passes **409 tests**, including real Pi integrations.

No new autonomous Flint trial was run for this patch. The scripted provider
proves lifecycle reachability and bounded delivery, not model competence.
The previous real-model stall remains failed evidence. Nav source, tests,
workflow, baselines and counters were preserved; Nav remains incomplete.

## General principles

Count repeated evidence by stable content identity in the durable host, not
only adjacent tool names in an extension. Keep enough reread ability for exact
edits and allow genuinely missing evidence. Return actionable tool errors;
do not turn an ineffective read into an unexplained cancellation. Verify that
writers and checks remain reachable after a rejection through the actual SDK.
Distinguish supervisor intervention from backend failure. Do not equate green
counts with acceptance when the tests themselves fail to test the requested
behavior, and do not claim a prompt change proves live-model improvement.
