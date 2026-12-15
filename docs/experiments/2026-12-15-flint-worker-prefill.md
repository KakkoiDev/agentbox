# Flint worker stalls: controls, failed approaches and deployed repair

Baseline: `688a952`, 2026-12-15. No benchmarks or Nav agent were running when
maintenance started. The latest Nav trace ended normally after supervisor
interruption, with two thinking-deadline recoveries and no edits. The retained
UI said “Operation aborted”; that alone was not evidence of an inference crash.

## Root cause established by the trace

Fresh checkpoints discarded old conversational history but retried the same
Flint implementation with `reasoning_effort: high`. Later requests still carried
roughly 25 KB checkpoint content plus a 12 KB developer message. Discovery was
exhausted, but writers were present. This was not another absent-writer defect.
The model repeatedly reconsidered the whole task without issuing an edit.

The installed stack was Ollama 0.40.22 and Flint 1.1 40B Q3, 32K context. The
underlying llama-server `/props` reported `supports_reasoning_effort: false`.
Its template does not read that variable. Both the OpenAI `reasoning_effort:none`
and native `think:false` controls still produced reasoning. A lower SDK thinking
level cannot be assumed to change a model whose template ignores the setting.

The direct backend honors `reasoning_budget_tokens:0`, but Ollama discarded that
field. We did not bypass the scheduler, hardcode its temporary backend port,
replace the runtime, change weights, or alter global model configuration.

## Read-only experiments on the saved failed request

All proposal trials retained the response and used seed 42; tools were not run
against Nav. These are diagnostics, not broad model-quality benchmarks. The
machine was busy, cache warmth differs, and timings must not be called a
controlled end-to-end speedup. Trials used explicit `max_tokens`, because the
existing structured-repair investigation already found inconsistent behavior
with the SDK's `max_completion_tokens` alias.

| Trial | Output cap | Outcome |
| --- | --- | --- |
| Original checkpoint, effort none | 3072 | 84.06 s; all 3072 tokens spent reasoning; no call |
| Original checkpoint, effort high | 3072 | 61.38 s; all 3072 tokens spent reasoning; no call |
| Extra “first failure only” instruction | 3072 | 61.90 s; reasoning only; no call |
| Remove duplicate host planning state | 3072 | 72.29 s; reasoning only; no call |
| Compact prompt plus forced edit tool choice | 3072 | 59.44 s; reasoning only; no call |
| First pytest failure, three source files | 4096 | 29.40 s; invalid placeholder task_edit (`.` and placeholder hash) |
| Same slice with one native edit tool | 4096 | 15.34 s; invalid `/app/tui.py` path |
| Slice, explicit workspace/path enum, temperature zero | 4096 | 82.23 s; reasoning only; hit cap |
| Original full checkpoint, closed thinking prefill, temperature zero | 4096 | 4.70 s; zero reasoning; real scoped edit, 228 output tokens |

The successful trial reused 10,245 cached prompt tokens out of 10,255. Its native
edit's oldText matched the current file exactly after ordinary JSON decoding.
An earlier suspicion that escaped arrows/newlines were themselves invalid was
wrong; decode the wire representation before diagnosing text mismatch.

The attempted context slicing/tool restriction is **not deployed**. It did not
produce a valid repair and would risk withholding source the worker needs.

## Implemented change

Only a checkpoint implementation worker on local Ollama's default loopback port, model
`flint-1.1`, OpenAI chat protocol, receives a final assistant prefill containing
`<think></think>` and a newline. The measured backend continues that assistant
message without opening another thinking block. This is a wire-only inference
control, not a fabricated tool result, persisted message, edit, or success claim.

Routine resume/edit/check boundaries keep this inference strategy; they do not
switch back to ineffective thinking simply because a successful edit created
a new source fingerprint. Each application is logged as a `worker_prefill` harness
decision. This does not charge or replenish a failed retry.

Recovery also sets temperature zero and caps the actual `max_tokens` field at
4096, preserving any smaller positive SDK budget and keeping an existing alias
in agreement. Ordinary turns outside checkpoint workers, planning, other models/providers,
remote endpoints, invalid context budgets and existing assistant tails are left
alone. `AGENTBOX_WORKER_PREFILL=0` disables it for comparisons.

Scope, source hashes, red/green evidence, host checks, three-failure recovery
limits, and publication remain enforced. Restarting does not reset their ledger.

### Compatibility failure caught before installation

Assistant prefill combined with constrained JSON produced HTTP 400,
`Failed to initialize samplers`. The exact structured repair without prefill
worked in 4.03 s and proposed a valid return-42 line edit. The deployed code
therefore excludes response-format/grammar requests and forced tool choices.
Existing constrained repair keeps its original path. It never receives this
prefill. Regression tests cover that exclusion and consecutive assistant tails.

## Validation and limits

A new behavioral test first failed because the recovery kept high thinking
without a prefill. Unit tests cover provider/model/port boundaries, budget
preservation, policy preservation, idempotence, grammar exclusions and invalid
budgets. A planning-hook test reloads a failed host receipt and checks that the
provider request changes while task evidence and discovery counters do not.

The successful native proposal was executed in a separate complete Nav copy
through the actual Pi SDK edit tool and planning tool_call/tool_result guards.
The original host ledger required reconciliation for that copy; continue was
recorded there without replacing scope or evidence. The declared uv/pytest
check then ran through task_check. Its result remained **15 passed, four failed**:
adding the helper removed the missing-method error but exposed an object-equality
failure in the same test. The task correctly stayed pending. Original Nav source
and its host-state bytes were unchanged throughout the replay.

This establishes recovery from thinking-only inactivity to a real edit and a
real failed check. It does **not** establish a solved Nav task, meaningful Pilot
coverage, or a general quality improvement from disabling thinking. The model's
first proposal still favors a helper over the requested test redesign. Preserve
that failure; do not equate tool activity with useful completion.

Full repository tests after the final guards: **405 passed**, including real Pi
fixture regressions. Those fixtures are protocol tests, not autonomous live-model
success evidence. Raw model requests/responses and clone receipts remain local
under `/tmp/agentbox-*`; source/private traces are not published.

## Principles for future repairs

1. Inspect the actual final provider payload and tool inventory, not only SDK
   settings or the UI's error label.
2. Test whether a control changes inference. A parameter can be accepted and
   ignored. Verify backend capabilities and actual reasoning/output fields.
3. Change a failed strategy on retry. Sending the same model the same thinking
   request with a fresh label is not a different recovery strategy.
4. Preserve a failure matrix. Faster invalid calls, placeholder hashes and
   malformed paths are failures. Cached latency is not cold latency.
5. Execute proposals through normal guards in a copy, then run real checks.
   A valid patch is not necessarily the correct patch, and a green count alone
   does not establish the requested behavior or meaningful tests.
6. Check interaction effects: the prefill worked for native tools but broke
   constrained JSON. Keep narrow boundaries and an explicit disable switch.

## Subsequent live failure

The next Nav session confirmed this prefill was loaded, but repeated invalid
line edits and then stalled at the output cap. See
[worker-length retry ownership](2026-12-15-worker-length-ownership.md) for the
observed failure, the real Pi regression and the failed native-tool replay.
