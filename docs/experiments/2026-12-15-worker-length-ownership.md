# Invalid line edits and worker-length retry ownership

## Observed failure

The Nav session `01a2793a-3c3a-742e-8d89-34202a7e98db` ran on
December 15, 2026, from about 10:23 to 10:29 UTC. The installed Flint
prefill patch was present in final provider requests. That patch did not make
the run reliable.

Flint repeatedly proposed `task_edit` for lines 1–200 of `app/tui.py`, a file
shorter than 200 lines. The replacement also omitted the module imports.
The executor correctly rejected the range; no source changed. The worker had
been offered a hash line editor during ordinary resume, with no file-length
bounds in its schema. Repeating the same invalid edit consumed the remaining
host recovery allowance.

Next, Flint emitted 4,096 tokens of ordinary text and reached the deliberate
worker output cap. Pi classified the shorter-than-model-maximum response as a
recoverable length failure. Its automatic compaction runs before Agentbox's
settlement hook, so it issued another request before the exhausted host ledger
could stop work. An intentional output cap had accidentally introduced a second
retry controller.

The scheduled supervisor subsequently pressed Escape to stop this positively
identified stalled run. This produced the displayed `Operation aborted`.
The launcher exited with code 0. These records establish a stalled worker and
an interruption by the monitor, rather than a llama-server crash.

## Repair

* Offer `task_edit` only for an exact-edit mismatch with complete current source
  and a known hash. Ordinary implementation uses scoped native `edit`/`write`.
  Reject stale calls when the editor is absent from the current loadout.
* Bind line-edit schemas to the actual file/hash and maximum line numbers.
  Keep execution-time validation, including rejection of no-op edits. Schema
  bounds cannot establish semantic correctness or express every range relation.
* Cancel Pi's overflow compaction only when a checkpoint worker reached a
  deliberate cap at most 4,096 tokens, below the model maximum, and reported
  usage proves at least 4,096 tokens remain in the context window. Let the
  existing durable output-limit controller settle or recover the worker.
* Preserve manual compaction, threshold compaction, genuine context pressure,
  and uncertain cases without reliable usage. Preserve the actual `length`
  finish reason and every existing failure counter.

No Nav source, tests, task baselines or recovery ledger were reset.

## Validation and failed experiment

`test/worker-length-pi.test.mjs` runs the installed Pi lifecycle against a local
scripted provider, a real workflow broker and executed Python red/verify
checks. It enables automatic compaction and starts with three failed recovery
receipts for unchanged artifacts. The old planning module makes **three**
provider requests, failing the regression assertion. The repaired module makes
**two**: reconciliation and one capped implementation response. The overflow
hook is exercised, but no compaction request or extra worker follows. Source,
task evidence and the three-attempt ledger remain unchanged.

Focused tests also cover manual/threshold compaction, genuine pressure, missing
usage, file bounds, and legal insertion at EOF. The syntax-recovery test now
expects the narrowed native tool inventory. The full repository suite passes
**407 tests**.

A read-only real Flint replay with the narrowed native tool inventory took
**103.1 seconds**, exhausted its **4,096-token** cap, and produced **no tool
calls**. Nothing was executed. This is a failed model trial, not a successful
Nav repair. Its request/response were retained locally under
`/tmp/ab-native-tools-hh3y6_ui`; private trace artifacts are not published.
The earlier 15/19 Nav test result remains incomplete and is not acceptance.

## Lessons for future harness work

1. Trace the source of cancellation. A monitor's Escape, a host guard and a
   backend crash have different causes despite similar terminal messages.
2. Follow retry ordering through the real SDK. Unit tests of individual hooks
   miss a compaction controller running before the intended retry owner.
3. Constrain tools to the evidence currently available. Avoid advertising a
   specialized repair tool during unrelated phases; enforce the same boundary
   on stale calls and validate again at execution.
4. Prove the regression fails on the previous implementation. Test exhausted
   counters and unchanged artifacts, not just a fresh successful path.
5. Record failed live trials. Protocol correctness and bounded retries improve
   the harness; they do not establish that a model can complete the task.
6. Do not restart an unchanged exhausted task indefinitely. Preserve its source,
   checks and failure evidence, and report incomplete work honestly.
