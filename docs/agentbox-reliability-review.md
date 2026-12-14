# Agentbox reliability review and checkpoint-worker proposal

Date: 2026-12-15 (Asia/Tokyo). Source baseline: main `679ff63`. This inventories 56 distinct issues evidenced in this conversation, repository incident notes, experiments and implementation history. It is not a claim that all possible bugs are known. “Repaired” means a specific mechanism has a fix or regression; it does not mean the local model reliably completes coding tasks.

The central design problem is accumulated control logic around a long-lived model conversation. Planning, research, source access, test evidence, tool schemas, output-limit continuation, compaction and stopping all interact. Many guards correctly prevent bad actions but leave the model without a usable next action. Subsequent patches have sometimes corrected one transition while another remained broken. Narrow passing tests and tiny model trials repeatedly overstated coverage of the real long-running workflow.

Implementation follow-up: [bounded checkpoint recovery and measured failures](experiments/2026-12-15-checkpoint-workers.md) implements the failed-worker recovery slice. Statements below that describe an uninstalled proposal refer to this review’s original baseline; the full controller redesign and universal reliability remain unimplemented.

## Issue inventory

Evidence abbreviations: [P](planning.md), [T](experiments/2026-12-14-task-repair.md), [I](experiments/2026-12-14-implementation-drift.md), [R](experiments/2026-12-14-bounded-source-recovery.md), [C](experiments/2026-12-14-wire-budget.md), [S](experiments/2026-12-14-scope-stop.md), [M](majorana.md), [D](experiments/delegation-startup-2026-12-13/README.md), [L](experiment-logging.md).

### Runtime, models and process lifecycle

| ID | Issue observed | Status and evidence |
|---|---|---|
| 01 | VM teardown/private staging cleanup reported uncertain; resources could outlive failed runs. | Cleanup/relay ownership fixes committed; genuine VM teardown failures still require inspection. cd8fcc3, APPLE_CONTAINER.md. |
| 02 | Nested workspace/grants did not map consistently into the VM. | Repaired by shared mount/subfolder handling; `6bab2e5`. |
| 03 | Relay streaming lost bytes arriving after the end marker. | Repaired with real-VM isolation regression; `4e33bcf`. |
| 04 | Relay retention and broker authorization needed bounds and enforcement. | Hardened; `cd8fcc3`. A context restart cannot repair authorization. |
| 05 | Symlink/host-read and remote-image-fetch paths needed containment. | Hardened in `5cfd044`/`fa0ecd8`; retain OS boundary regardless of prompting. |
| 06 | Sandbox smoke tests redirected stdio to forbidden files and caused Node SIGABRT before inference. | Fixture issue isolated with pipe-versus-file comparison, corrected without widening grants. [D], [P]. |
| 07 | Staged source, installed package and custom checkout could differ; planning existed in source but was not loaded. | Selective byte-checked installs/backups now used. Preserve custom launcher. Operational risk remains. [P]. |
| 08 | Flint default used 131k context, hit Metal out-of-memory and repeated HTTP 500 Compute error from a wedged runner. | Recovered locally with 32k alias, smaller batch and competing-model removal; not proof 131k is universally impossible. [Memory incident](experiments/2026-12-13-flint-memory-recovery.md). |
| 09 | Plain default versus continued-session model/settings differed, requiring a long explicit command. | Saved default fixed; `-c` deliberately retains prior model unless overridden. Defaults and session inheritance must remain explicit. |
| 10 | Majorana integration required runtime/tool-grammar/adapter work; small direct-code speed tests did not prove agent competence. | Runnable integration and measured drafting gains; broad coding reliability remains unproven. [M]. |
| 11 | More parallel slots increased memory and reduced per-request speed; long-prefill requests could take minutes. | Measured capacity/latency limitation, not fixed by more processes. Peak RSS is not a guaranteed RAM ceiling. [M]. |
| 12 | Pi callbacks used an extension context after session replacement/reload. | Repaired with lifetime cancellation, stale-context detection and real SDK lifecycle tests. [P]. |
| 13 | Aborts during intentional stopping looked like spontaneous crashes; process alive did not mean inference active. | Normal bounded stop paths improved; logs must distinguish guard stop, cancellation, backend failure and idle UI. [P], [S]. |
| 14 | `pi update` cannot update the Nix-managed installation. | Packaging limitation: update the providing package/source, not Pi's npm self-updater. Separate from Nav failure. |

### Planning, scope and inspection

| ID | Issue observed | Status and evidence |
|---|---|---|
| 15 | Missing planning enforcement let work start without intent/tasks/verification. | Planning enabled in runtime; earlier source-only implementation was not proof. [P]. |
| 16 | Model did not clarify product goals, create roadmap first, or start implementation after preparation. | Roadmap/brief/task phases enforced; model can still overthink. [P]. |
| 17 | New sessions/new requests could ignore existing roadmap progress or duplicate/rewrite tasks. | Request reconciliation and immutable verified history added. Matching intent remains a model judgment. [P]. |
| 18 | Unchanged `continue` included invented changed specs; review IDs were malformed or stale. | Continue sanitized, short request IDs/current schemas and stale-token diagnostics added. [T]. |
| 19 | Command allowlist rejected legitimate compound discovery, Git/diff/dependency probes, prompting 79 `echo hi` attempts. | Replaced with read-only inspection sandbox; loop bounded. [P]. |
| 20 | Repeated plan status/reconcile calls prevented implementation. | Implementation transition/tool filtering added; stops contain loops but do not create useful work. [P]. |
| 21 | Varied Bash/read calls bypassed identical-call detection. | Progress-based discovery allowance added. Model can still waste the whole allowance. [P], [I]. |
| 22 | Online review research looped 47 searches/28 fetches without reconciling. | Persistent eight-attempt research allowance and SearXNG-first evidence handling. Failed retrieval is not successful research. [P]. |
| 23 | Tool schemas, base inventory, NEXT and workflow state contradicted one another after phase changes. | Provider payload refresh/narrowing added; all instruction sources must stay consistent. [T]. |
| 24 | Root/directory requests to task_context rejected useful recovery or wasted its quota. | Bounded scoped overview/fallback and absolute-path normalization added. [P]. |
| 25 | Restart with both snapshots spent left the model blind. | Real pending reconciliation supplies current source once without resetting budgets. [I]. |
| 26 | Full task revisions exhausted their allowance before a valid repair, e.g. missing test_files. | Additive task_patch and clearer bounded repair added. [T]. |
| 27 | Updated specs retained stale blockers/old-scope fingerprints. | Repaired while retaining baseline and unrelated history. [P], [T]. |
| 28 | Successful scope repair consumed failure allowance; status/revision/no-op changes could appear to refresh progress. | Artifact fingerprints and separate repair-failure accounting added. [T]. |
| 29 | Truncated removed-tree drift obscured scope repair; source words such as task/scope falsely classified ordinary errors. | Full drift totals/group suggestions and headline-only error classification added. [T]. |
| 30 | An 80-character recovery-write minimum rejected valid stubs and obscured the real scope error. | Removed; length is not evidence of implementation. [R]. |
| 31 | Read scope was conflated with write scope; validators outside write scope became inaccessible. | Separate bounded native reads added. [R]. |
| 32 | Required source reads disappeared after quotas, leaving writers and inducing probe-script writes. | Bounded reads and source snapshots improved reachability; interaction remains a design weakness. [R], [S]. |
| 33 | Model tried to write `x` into installed Textual libraries using misspelled absolute paths. | Correctly blocked; do not expand scope for inspection probes. Explicit mutation/availability guidance added. [S]. |
| 34 | Error messages recommended unavailable read/task_patch or irrelevant test writing. | Guidance corrected for known states; a single host-selected recovery action would be simpler. [R], [S]. |
| 35 | Broad prepared tasks bundled TUI, logic, translations, metadata and many checks; all task preparation delayed coding. | Open workflow/model-quality issue. Future tasks should represent one observable behavior; do not silently rewrite the existing task baseline. [I]. |

### Verification, editing and model behavior

| ID | Issue observed | Status and evidence |
|---|---|---|
| 36 | Syntax/import/collection errors, missing commands/dependencies or zero tests could be mistaken for useful red evidence. | Detection tightened, including unittest import errors with Ran 1 test/FAILED. Runner-output recognition remains heuristic. [I], [P]. |
| 37 | Rejected red lost actual check diagnostics at the host boundary. | Bounded per-check diagnostics returned. [T]. |
| 38 | Unchanged red/verify calls repeated without source changes; concurrent duplicate checks raced. | Edit-required fingerprint and check coalescing added. [T], [I]. |
| 39 | Minor edits reopened exploration before the next declared check; source repair reopened Bash below the eight-call threshold. | Persistent checkDue and source-repair gating added. [I]. |
| 40 | Tests changed between red and green; a model could manufacture red or weaken assertions. | Test-byte evidence enforced; semantic adequacy still needs real behavior review. [I]. |
| 41 | Logic-only/placeholder tests omitted promised pilot behavior; invented `./agentbox check` did not prove acceptance. | Open task/test-quality issue. Host test counts cannot prove requirement coverage. [P], [S]. |
| 42 | Last source diagnostic was lost/diluted after resume or compaction; model rewrote tests instead of a parser fix. | Persisted path/line/error/source focus, then parser-specific edit/write schemas. Wording alone failed both replay conditions. [S]. |
| 43 | Exact edit used stale source AND literal backslash-n sequences, then repeated the same bad edit four times. | Latest unresolved live stop; safe rejection worked, recovery did not. Current source differs from the quoted BINDINGS. See evidence below. |
| 44 | Long thinking, planning, library inspection and output-only reasoning consumed time without artifacts. | Bounded nudges/turn cuts exist; underlying model precision and broad-task reliability remain open. [I]. |
| 45 | Compaction/read-file inventories preserved failed/misspelled path attempts as apparently useful memory. | Open memory-quality issue; an attempted read is not proof a file exists or was read successfully. [S]. |
| 46 | Tiny fixture success and hundreds of deterministic tests were treated too confidently as evidence of full Nav success. | Validation/reporting failure acknowledged; retain failed trials and require long-session application checks. [I], [S]. |

### Context, children, publication and monitoring

| ID | Issue observed | Status and evidence |
|---|---|---|
| 47 | Output truncation ended work; carrying stopped thinking could reproduce the same stale reasoning. | keep-going resumes boundedly; accumulated reasoning/compaction can still reinforce loops. [P], [I]. |
| 48 | Internal estimator counted thinking omitted from the final wire request, producing a one-token ceiling after compaction. | Final local-text payload rebudgeting added; actual failed wire prompt was 7640 tokens. [C]. |
| 49 | Safety immediately compacted freshly compacted history and failed with Nothing to compact. | False-pressure path repaired and real no-history errors explained; no universal compaction guarantee. [C]. |
| 50 | Liquid child returned a shell command instead of requested file bytes and claimed success. | Parent artifact rejection worked; model delivery reliability remains open. [D]. |
| 51 | Child timeout plus clean parent exit could be mistaken for delivered work. | Strong artifact/receipt/hash grader added; recorded final file trials still failed. [D]. |
| 52 | Child traces/session/workspace cleanup erased launch and execution history. | Child traces mirrored/linked before disposable cleanup. Earlier lost logs cannot be recreated. [L]. |
| 53 | Shared model startup/tmux monitor lifecycle required locks, owner-specific cleanup, deadlines and fallback. | Mechanisms tested; stale locks and actual backend failures still need inspection. [D]. |
| 54 | Automatic Git/gh publication has separate repo-root, command, permission and failure conditions. | Host publisher prevents advancing on failed publication; mocked tests are not live remote proof. Do not republish blindly on restart. [P]. |
| 55 | Twenty-minute monitoring repeatedly observed the same stopped UI without restoring useful model progress. | Scheduler/telemetry worked; it is maintenance, not an in-run recovery controller. It deliberately avoids unchanged restarts. [Supervisor](supervisor.md). |
| 56 | Performance, process exit, artifact delivery, test evidence and requirement correctness were conflated. | Keep separate measurements and verdicts. A faster response or successful restart is not task completion. [M], [D], [I]. |

## Latest exact-edit evidence

Live trace 0636a8d4-de4c-4c80-8488-9cf4d2dbe23f stopped normally at 2026-12-14 14:46:09 UTC, not a backend crash. Supervisor checks found it unchanged/idle afterward. Original parser repair did execute, followed by a declared check with 9 passed/2 failed; both roadmap tasks remain pending.

The final four edit attempts used identical oldText describing four BINDINGS entries with action_language/action_quit. The actual file had three entries with language/quit. Their oldText also contained literal `\\n` sequences instead of line breaks. An exact editor must reject this. Whitespace fuzzing, expanding write scope or repeatedly retrying that stale patch is not a correct recovery. The file hash at inspection was 310f849ab8b9e1d39839bbeac13778e26a7910100e1600c242893e668a7589e8.

The model asked to inspect exact bytes, but its source allowances were spent; then it issued the same invalid edit. A useful recovery must provide current exact source without preserving the failed patch as the authoritative next action.

## How normal Agentbox works now

This diagram describes the installed normal path, not the proposed replacement. Some extensions are model/config dependent. The normal session is long-lived; the build runner separately already uses fresh Pi children per phase.

```mermaid
flowchart TD
    U[User request or continue] --> L[Launcher: defaults, runtime, sandbox, traces]
    L --> H[Host workflow: durable task state and baseline]
    L --> P[Long-lived Pi conversation]
    P --> G{Review, roadmap and brief ready?}
    G -- No --> R[Clarify or reconcile; bounded research]
    R --> H
    H --> G
    G -- Yes --> F[Refresh NEXT, workflow and tool schemas]
    F --> M[Flint or configured model]
    M --> T{Tool guard}
    T -- Allowed --> A[Read, scoped edit/write, or host check]
    A --> H
    A --> P
    T -- Repeated or blocked --> X[Normal incomplete stop]
    M -- Output limit or long thinking --> K[Keep-going carries thinking tail]
    K --> P
    M -- Tiny context budget --> C[Rebudget final payload or compact]
    C --> P
    C -- Cannot recover --> X
    H -- Real green --> V[Host Git/gh publication]
    V -- Success --> N[Advance task]
    V -- Failure --> X
    N --> P
    S[20-minute external supervisor] -. inspect logs and idle state .-> X
    S -. tested harness repair and one restart .-> L
```

Network research uses SearXNG/web tools when enabled. Optional child work goes through the delegation broker, sandbox, verifier, tmux view and retained linked traces. Neither subsystem replaces the parent host's acceptance decision.

## Simplest coherent direction: durable controller, disposable conversations

The user's restart idea addresses the main loop/context class. Keep the model server/weights resident; discard a worker's conversation at useful boundaries. Restarting Ollama/llama-server for every step adds cold-load cost and does not improve model reasoning. Reserve runner recreation for an actually unhealthy backend.

Move phase ownership into ONE host controller. Keep intent, roadmap, task state, scope, baseline, red/green hashes, last error and retry counts outside the conversation. A worker gets a compact checkpoint and proposes a bounded action. The controller executes/validates, journals the outcome and either continues a short episode or creates a fresh conversation. A restart must not reset progress, source allowances, failure limits or verification obligations.

```mermaid
flowchart TD
    U[User request or update] --> H[Durable host controller]
    H --> Q{Requirements clear?}
    Q -- No --> Ask[Ask user and wait]
    Ask --> U
    Q -- Yes --> C[Checkpoint: one task, current source, evidence, last error]
    C --> W[Fresh bounded worker conversation; model stays loaded]
    W --> A[Propose one scoped action]
    A --> V[Host checks scope, source hash, edit and actual tests]
    V --> J[Persist receipt, artifacts, evidence and failure]
    J --> D{Outcome}
    D -- Verified --> N[Publish once and advance]
    N --> H
    D -- New actionable failure --> C
    D -- Stale edit --> S[Refresh exact source once]
    S --> C
    D -- Same failure without progress --> B[Bounded fresh retry, then escalate or stop]
    B -- Retry remains --> C
    B -- Exhausted --> Report[Report specific blocker]
```

A checkpoint must contain:

- Request/version and task ID; original intent and acceptance rules; unresolved user questions.
- Active scope and a single host-selected next action; related checks as real argv arrays.
- Exact current project-relative file paths, hashes and bounded source with actual newlines. A file inventory is not its contents.
- Last attempted operation, exact returned error, relevant check output, exit status and executed-test count. Distinguish an edit-match failure from a test failure.
- Red evidence for current test bytes, outstanding checkDue, verified/publication receipts and prior completed work.
- Retry key and used allowance. No raw thinking, repeated failed tool transcript, invalid oldText, fabricated read receipt or credentials.

### Recovery policy, deliberately small

1. **Progress:** allow a short action episode. Checkpoint after a meaningful edit/check boundary or a bounded action/time budget. “Six calls/two minutes” would be a starting hypothesis, not a measured optimum.
2. **Exact edit mismatch:** never fuzzy-apply or unescape speculative text. Return current hash/source, invalidate the old patch and allow one corrected attempt. If it repeats, use a fresh worker checkpoint. Check the hash immediately before applying any edit; refresh on concurrent user changes.
3. **Test failure:** checkpoint the real diagnostic and relevant source; repair or implement, then rerun the declared checks. A parser error is not assertion red. Preserve red hashes across workers and repeat red only when its test evidence becomes invalid.
4. **Plan/scope issue:** host resolves a distinct revision transition. New requests update unfinished tasks or append work; routine recovery does not replan. Dependency inspection is separate from write authorization.
5. **Repeated no-progress failure:** persist a small retry count keyed by request, task, source hash and failure/action. A new process cannot replenish it. After the allowance, ask a necessary question or use an explicitly configured escalation model; otherwise stop honestly. Endless fresh sessions are another loop.
6. **Side effects:** persist operation IDs and receipts. Reconcile checks/Git/gh/child status after a crash before retrying; exactly-once execution across external systems cannot be assumed. Never automatically roll back unrelated dirty user files.

Do not choose a fresh process after every token/tool call. That discards useful local continuity and increases prompt-prefill overhead. Compare short episodes versus fresh-after-failure/boundary scheduling with matched tasks and total token/time limits.

### Reuse existing machinery; do not build another parallel planner

lib/build-main.mjs already starts a fresh Pi child per build step, with deadlines and parent/child tracing. lib/workflow.mjs already owns durable task/baseline/check/publication state. Use those foundations to converge normal mode on the same controller. Do not directly transplant build snapshot rollback into a user's dirty interactive workspace.

Automatic worker rotation must be distinguished from real new user input: retain request identity and do not force new reconciliation/research on every worker. The controller, network service, model server and outer tmux session stay alive. Abort/wait for the old worker before spawning its replacement; preserve old trace and child cleanup receipts. Existing stale-context protection remains necessary at boundaries.

An opt-in checkpoint-worker mode with a legacy comparison path should precede changing the default. No such runtime mode is installed by this review. Retire redundant planning/continuation/compaction heuristics only after the controller covers their safety/progress obligations; do not add a new restart loop beside all the old loops.

## What this will and will not fix

This architecture directly targets planning loops, stale prompts/paths, exact-edit retries, missing source/diagnostics, compaction dependence and guard dead ends. It makes progress and retry ownership testable in one place.

It does not fix GPU memory limits, a wedged backend, unsafe grants, model inability to implement a feature, wrong acceptance tests, failed search service, slow prefill, broken package updates or unavailable GitHub credentials. Those need separate bounded recovery and honest failure reporting. No design guarantees all coding tasks will succeed.

## Acceptance before promoting the design

Replay the actual latest edit failure; import/syntax rejection; assertion-red/edit/green; both source snapshots spent; new user input during a check; scope repair; a worker killed mid-action; context pressure immediately after compaction; a broken child artifact; and publication failure. For each, preserve baseline/scope/evidence across at least two worker rotations and require a reachable next action or an honest bounded stop.

Run representative multi-behavior Nav tasks in an isolated copy, including real Textual pilot coverage, with the same model/settings/budget across legacy and checkpoint modes. Score completed behaviors and artifact integrity, not process exits, test counts or successful restarts. Record total time, prompt/generated tokens, cold versus warm model state, worker starts, wrong actions, repeated errors and unverified claims. Retain failures. A one-edit replay is useful mechanism evidence, not a release gate.

## Read-only prototype experiment

`tools/bench-checkpoint-recovery.mjs PI_TRACE WORKSPACE` compares the captured continued history with a fresh host-built checkpoint, using the same exposed tools, model, high thinking, seed and requested output ceiling. The checkpoint contains the real active task, current target source/hash and last match failure; it does not carry the stale oldText or thinking tail. Tools are never executed. Proposed edits are applied only to strings and independently AST-checked for the requested BINDINGS change with no unrelated AST changes. Project source and durable workflow bytes must remain unchanged.

This jointly tests fresh context plus authoritative refreshed source/next-action data; it does not isolate each component. The continued condition runs first and can include cold-start costs, so latency differences are not a controlled throughput claim. No new default or automatic restart is deployed by this prototype.

### Recorded results (2026-12-15 JST)

Both trials used `flint-1.1:40b-ud-q3_k_xl-agentbox-c32k` via the local OpenAI-compatible endpoint. No returned tools were executed; source and durable workflow bytes were unchanged in both trials.

| Trial | Continued history | Fresh checkpoint | Verdict |
|---|---|---|---|
| A: original output-budget field, 2048 requested tokens | 39.8 s; native edit returned, but failed exact-match/AST grading; 16,315 prompt / 135 generated tokens | Timed out at 120 s | Neither condition passed |
| B: explicit `max_tokens=2048`, narrower worker instruction | 3.1 s; same invalid edit; 16,315 prompt / 135 generated tokens, 16,310 prompt tokens cached | 18.4 s; 1,594 prompt / 906 generated tokens; no native tool call | Neither condition passed |

In B the fresh response reasoned about the correct two-entry binding list, but emitted malformed tool-like text in assistant content instead of a native call. The text also referred to a stale binding description. Do not execute it by scraping assistant prose. This exposes tool-format reliability and source fidelity problems even after a much smaller prompt.

Trial B changed both the output-budget field and the fresh worker instruction relative to A. It does not isolate either change. The committed script reproduces B with `--max-tokens`; its default uses the original budget-field selection with the updated instruction, so it does not reproduce A's exact prompt. Private request/response captures preserve the actual trials. Their directories are `/tmp/agentbox-checkpoint-recovery-SQHhlV` (A) and `/tmp/agentbox-checkpoint-recovery-IuDk3M` (B); these are temporary local artifacts, not portable repository evidence. The table retains their outcomes.

These are single, ordered, one-edit trials with cache differences, not a throughput benchmark or proof of Nav completion. Fresh context alone did not solve this failure. The next implementation should first demonstrate valid native actions and exact-source fidelity in isolated replay, then test durable recovery across real multi-step tasks. No runtime files, model defaults, Nav files or task state were changed by this review; automatic worker rotation remains a proposal.
