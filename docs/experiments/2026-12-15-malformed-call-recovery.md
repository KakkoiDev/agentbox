# Malformed native tool calls under checkpoint ownership

## Regression and cause

The live Flint run ended with `llama-server returned invalid tool call arguments for "task_edit": unexpected end of JSON input`. The provider rejected the partial call before any task_edit execution. This is a tool-protocol error, distinct from a compute failure, scope rejection or process crash.

The prior change delegated keep-going's settle handling to the planning controller. Its early ownership check also suppressed the existing malformed-call retry. Planning handled completed and output-limited workers, but not an error outcome carrying a malformed tool call. That missing branch was introduced by the previous repair. Earlier passing tests exercised timeout ownership and malformed calls separately; they did not exercise this combination.

## Repair

Planning captures only known malformed-call error signatures and handles them at the error settle boundary. It persists a tool_protocol failure, replaces the failed worker's history with current source/check evidence, and resumes the same task. This uses the existing three-failed-attempt ledger; continue/reload cannot reset it. Unknown provider errors retain their error path.

After a tool-protocol failure, native repair mode survives routine checkpoints/restarts for unchanged artifacts. task_edit is removed from the advertised tools and blocked at the real tool-call boundary even if guessed by the model. Ordinary scoped edit/write and the declared check remain available according to existing phase guards. The rejected JSON is never scraped, completed heuristically or executed. Existing successful writes are kept; the controller does not replay them. Scope, red, baselines, checkDue and discovery counters remain independent.

## Verification

Real Pi tests install both planning and keep-going. They reproduce the exact HTTP error message before a repair and after an already successful edit, then require actual verification. The repeated-error case stops at the durable three-recovery limit with unchanged source and an incomplete active task. A separate compute-error case does not enter malformed-call recovery. Host coverage persists/reloads native mode and confirms attempts cannot replenish.

Restoring the prior planning controller makes the exact protocol regression fail: the first error ends the run rather than resuming to green. Corrected targeted suite: 23 tests passed. The full-suite result and live observations are recorded below after verification; fixture success is not autonomous Nav completion.

## Detection and prevention

- Test interacting controllers together. Ownership changes require coverage for every settle outcome: completed, length, protocol error, unrelated error, user cancellation and timer interruption.
- A known failed call is not permission to execute partial JSON. Retry through normal tool dispatch with fresh source and unchanged guards.
- Keep retry admission on the host and persist the changed strategy. A new process must not grant a new failure allowance.
- Include a failure after an accepted write to catch accidental replay. Include unrelated provider failures to catch overly broad recovery rules.
- Read the actual recorded error and tool execution events before calling a provider error a process crash.

Full suite: 396 passed, zero skipped. The idle failed Pi session exited normally through its UI before installation. The captured live protocol failure was recorded once through the host worker_checkpoint API against the unchanged artifact key; attempts became 1/3 and native mode persisted. Task specs, baseline, red and executionProgress remained JSON-equivalent before/after that admission. The malformed arguments were not executed. A verified-repair restart uses that existing allowance; live verification remains pending.
