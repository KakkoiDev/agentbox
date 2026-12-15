# Checkpoint-worker recovery: implementation and experiments

Date: 2026-12-15 JST. Baseline `f9d7522`. This is a targeted implementation of the reliability review's recovery direction, not a claim that all 56 issues or model limitations are solved.

## Implemented

The existing host workflow remains the only owner of roadmap, tasks, scope, baselines, tests and publication. A failed exact edit, repeated tool loop, six blocked calls or output-limit recovery can now request a durable `worker_checkpoint`. The next provider request discards previous user/assistant/tool history and carried thinking, retaining higher-priority policy plus the host checkpoint. Pi, tmux and the model server stay alive; this resets conversation context without reloading model weights or creating stale SDK session callbacks.

A checkpoint carries the current task/acceptance/check state, original intent, current scoped source/hashes, actual diagnostics, failed operation's unverified replacement intent (never its stale oldText), and retry receipt. Code is supplied as literal text, not only an escaped JSON source string. Snapshot inventories are bounded to 80 paths and 40 file records, with actual totals; content retains the existing 18,000-character budget. Omitted or failed reads are not represented as successful source reads.

Once recovery is active, an edit/check/specification-repair boundary refreshes the worker checkpoint. The original six-call rotation was removed after the boundary-accounting incident below. Recovery is limited to three FAILED starts per unchanged task source and acceptance specification; the counter lives outside Pi and survives process replacement, status, continue and failure-wording changes. A legitimate changed task specification or changed artifacts gets a distinct key. Discovery, native-read, snapshot, revision, checkDue, red evidence and baseline state are not reset. A resumed implementation with exhausted source allowances receives its checkpoint before another model turn. Successful native-read receipts expose only already admitted path/offset/limit combinations after exhaustion; the host can return the same chunk without a new admission. New paths/chunks remain blocked. This repairs an extension/host mismatch that previously hid legitimate rereads. Failed recovery ends incomplete; it does not advance or republish a task.

`task_edit` provides an alternative to fragile oldText: path, exact SHA256, inclusive 1-based start_line/end_line and replacement lines. Empty replacement deletes; end=start-1 inserts. The host checks scope, prerequisite red, regular non-symlink file, UTF-8, current hash, range, size and no-op before applying. It preserves permissions and checks current bytes again immediately before atomic replacement. A repeated old hash cannot reapply an insertion/deletion. This does not provide locking against every possible external filesystem race or exactly-once external publication.

For the measured local Flint exact-match failure only, the checkpoint can use an explicit constrained JSON response instead of the broken native-call serialization path. The five-field schema and literal numbered source are stated in the active system response contract as well as the wire response_format. JSON is parsed strictly, authorized path/hash/ranges are validated, and a native task_edit proposal then passes normal tool/TDD guards. No prose scraping, fuzzy oldText matching or heuristic unescaping occurs. Unexpected native calls during this protocol are rejected without execution. Partial, invalid and no-op proposals remain failures. Accepted/rejected conversions and host checkpoint/line-edit events are traced.

Pi continuation must append a runnable custom message even when the provider hook supplies the fresh checkpoint. An early live trial exposed that requirement; real SDK regressions now cover invalid JSON and native-call escape attempts through a normal bounded stop.

## Controls

Planning recovery is on by default for native planned parents. Set `AGENTBOX_CHECKPOINT_WORKERS=0` for the legacy finite-stop comparison. `--no-plan` continues to bypass planning for quick tasks/benchmarks. Set `AGENTBOX_STRUCTURED_REPAIR=0` to compare recovery with native tools alone. These are process environment controls; an already running Pi must reload the extension or restart before new code applies.

The constrained adapter is limited to loopback OpenAI-compatible Flint models and a complete current failed-edit target. Other provider wire formats retain their existing stop paths. The adapter normalizes the local response cap to max_tokens, bounded to 2,048–4,096 tokens; this is not a global increase to the model context or an unlimited continuation allowance.

## Recorded experiments, including failures

Model: `flint-1.1:40b-ud-q3_k_xl-agentbox-c32k`, local Ollama. Read-only Nav replays never executed returned tools. Hybrid Pi tests execute only inside disposable fixture projects; they do not edit Nav.

| Trial | Result | Implication |
|---|---|---|
| Review A: continued history vs fresh checkpoint | Continued invalid edit 39.8 s; fresh timeout 120 s | Reset alone failed |
| Review B: explicit max_tokens and narrower worker | Continued invalid edit 3.1 s, warm cache; fresh malformed tool-like text 18.4 s | Smaller context alone did not produce a native action |
| Native tool_choice=required | 23.6 s; malformed text, no native call | Server/model did not fulfill the requested native-call contract |
| Constrained oldText/newText JSON | 33.4 s; JSON returned, but stale/double-escaped source | JSON validity is not edit correctness |
| Line JSON with schema only on wire | 39.6 s high and 36.0 s low effort; both used 2,048 tokens without a proposal | Model spent output reasoning about the unseen format |
| Explicit five-field schema in instructions; read-only Nav replay | 30.0 s; valid hash/range proposal deleting duplicate binding | Independent AST comparison passed; no unrelated AST changes; Nav untouched |
| First hybrid real-Pi/model trial | 13.3 s; no-op proposal rejected; then SDK reported continuation without runnable context | Discovered and repaired an integration bug, not task success |
| Hybrid retry with runnable-context fix | 33.1 s; no-op proposal rejected | Native-tool instructions in the base system prompt still conflicted with JSON protocol |
| Hybrid with active system response protocol | 36.0 s; actual red, model line repair, actual green; baseline/tests/user file preserved | One positive end-to-end mechanism trial, 2,609 prompt / 1,774 generated tokens |
| Hybrid with capped 2,048 tokens and red diagnostics included | 41.2 s; length stop with no proposal | A passing trial is not reliable completion; model still overthinks representation |
| Explicit no-newline/no-inspection protocol, hybrid 4,096-token fixture | 72.4 s; 70-second upstream deadline; task remained pending | More tokens alone failed; deadlines and incomplete state matter |
| Same hybrid with temperature 0 / seed 42 | 27.0 s; actual red → model line edit → actual green; 2,832 prompt / 1,227 generated tokens | Latest configuration passed one isolated integrated repair; not a reliability rate |
| Latest adapter, direct read-only Nav replay with 2,048 tokens | 40.3 s; used entire output budget without a proposal; source unchanged | The smaller-budget configuration remains unreliable |

These are sequential diagnostic ablations, often changing more than one factor, with cache differences. They are not controlled speed comparisons. The final protocol explicitly states that each replacement item has no newline and that the host performs inspection/checks after the proposal, removing two sources of ambiguity. The optional hybrid fixture allows a 4,096-token model output budget to assess that configuration separately.

Private temporary artifacts include `/tmp/agentbox-line-repair-explicit.json`, `/tmp/ab-live-repair-xZ86QY` (failed hybrid), `/tmp/ab-live-repair-nU0BLS` (passing hybrid) `/tmp/ab-live-repair-2JcAjn` (output-limit failure), `/tmp/ab-live-repair-yMRCAo` (deadline failure), `/tmp/ab-live-repair-p2qbi0` (latest passing hybrid) and `/tmp/agentbox-final-nav-replay.json` (latest direct length stop). These may be removed by OS cleanup; the repository retains results and a reproducible fixture. Early failed hybrid artifacts were removed by the test's normal disposable cleanup; later live runs save private captures outside it. Do not claim the missing raw captures can be reconstructed exactly.

Reproduce deterministic checks with `node --test test/worker-recovery.test.mjs test/worker-recovery-pi.test.mjs`. To exercise the real local model on the repair turn, run:

```sh
AGENTBOX_LIVE_REPAIR_MODEL=flint-1.1:40b-ud-q3_k_xl-agentbox-c32k node --test test/worker-recovery-pi.test.mjs
```

The hybrid fixture scripts reconciliation, initial bad edit and final check calls, while the actual model chooses the repair under the real Pi adapter. This validates model/protocol/dispatch integration, not autonomous planning or general Nav competence. Live captures are private temporary files; no credentials or user project are needed.

## Issue disposition and limits

This directly repairs recovery dead ends, stale patch/history reuse, source-refresh reachability, native-format handling for the measured Flint case, missing runnable continuation and unbounded source inventories. It strengthens issues 20–25, 32, 34, 42–45, 47 and 49 in the review; it does not establish those classes are universally solved. Tests retain explicit legacy-mode coverage rather than quietly changing its stop contract.

Previously repaired runtime/sandbox/publication/delegation mechanisms remain in place. Hardware capacity, broken inference backends, missing credentials/package ownership, semantic test adequacy, task decomposition, weak model code/research and multi-behavior requirement coverage remain separate limitations. The harness must stop honestly on them. It cannot prove requirements by counting tests or turn arbitrary small models into reliable programmers.

Before any broader reliability claim, run isolated multi-behavior application tasks with real UI/pilot coverage and matched total time/token budgets, as specified in the review. Retain failures and independently score delivered behavior. Do not silently expand scope, weaken checks, reset ledgers or restart an unchanged exhausted worker to manufacture a green result.

## Current recovery flow

```mermaid
flowchart TD
    P[Pi conversation and existing planning guards] --> F{Failure or exhausted output?}
    F -- No --> A[Normal scoped tools and declared checks]
    A --> P
    F -- Yes --> H[Host persists source/specification-keyed retry receipt]
    H --> L{Allowance remains?}
    L -- No --> S[Normal incomplete stop; retain diagnostic and task]
    L -- Yes --> C[Current source, task, checks, failure and intent]
    C --> W[Fresh provider conversation; weights and Pi stay loaded]
    W --> J{Local Flint exact-edit recovery?}
    J -- Yes --> Q[Constrained five-field JSON proposal]
    Q --> V[Validate schema, source hash, scope and TDD]
    V -- Invalid --> H
    V -- Valid --> E[Apply task_edit and run declared check]
    J -- No --> A
    E --> D{Actual verification result}
    D -- Green --> G[Existing host publication and advancement]
    D -- Failure --> H
```

Validation at deployment preparation: 383 deterministic tests passed, zero skipped, including actual Pi SDK valid/invalid/native-escape integration and persistent ledger/scope/source tests. The optional live hybrid and direct Nav replay are recorded separately above and are not counted as those 383 passing tests. This is a mechanism repair with bounded failure, not proof that Nav is finished or that all identified weaknesses are fixed.


Boundary-accounting correction: [incident, regression and trace-backed migration](2026-12-15-boundary-accounting.md). Routine resume/completed-action checkpoints do not consume failed retries. A separate persistent 24-tool-result limit closes inspection until an actual artifact changes; periodic read-only context resets were removed.


Follow-up: [Flint thinking-only worker investigation and prefill repair](2026-12-15-flint-worker-prefill.md). The local template ignored reasoning-effort changes; native failed-worker retries now use the measured prefill control, with grammar requests excluded. This is a liveness repair, not evidence that Nav is complete.
