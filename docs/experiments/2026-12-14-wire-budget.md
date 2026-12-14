# False context exhaustion immediately after compaction

## What failed and why previous validation missed it

Nav trace `d8e185ee-aca7-4882-b9a3-ca0e8b4aaea3` successfully compacted repeatedly while Flint continued reading, editing and thinking. At11:51:44 UTC, a successful compaction was immediately followed by request40 with `max_tokens:1`. The context-safety extension aborted that request and requested another compaction. Pi returned `Nothing to compact (session too small)`, ending recovery. This was an extension-induced abort, not an inference-server crash.

The previous367-test/tiny-Flint validation covered write/read reachability and real red/green, but did not exercise the default32k session after long thinking and successive compactions. Treating that narrow pass as evidence that the whole live recovery path worked was insufficient. The bounded-read repair did execute in production:36 read events, three scoped artifact-progress events and three declared checks. None establishes Nav green.

Pi's SDK clamps generation tokens before provider hooks finalize the request. Its internal estimator counts thinking blocks which the OpenAI converter can omit from the wire request. A retained thinking-only response therefore consumes estimated context even when it is not sent. Refreshing/filtering the prompt and tool schemas later can widen the mismatch. The safety hook assumed every tiny generation budget proved a full context and tried compaction, including immediately after compaction had exhausted eligible history.

## Fix and boundaries

For a starved generation budget below512 tokens, context safety now considers the FINAL provider payload. Only loopback OpenAI-completions text requests with a4k–64k model window qualify. The estimate includes messages, function schemas and response format, uses UTF-8 bytes divided by two (more conservative than Pi's3.5 chars/token heuristic), retains4096 tokens of safety margin, and requires at least1024 tokens of available output. The result is capped by the configured model maximum. It changes only the output budget; messages, source, test assertions and task state are retained. The recovery emits a trace decision with original/recovered budgets.

This is an estimate, not an exact tokenizer. Images/audio, unsupported message fields, remote endpoints, non-OpenAI APIs, genuinely large payloads and ordinary useful budgets retain the existing bounded abort/compaction behavior. If no compactable history remains under genuine pressure, the message explains that the current prompt must be reduced; it does not claim another unchanged fresh session will solve it. No automatic retry is queued for that failure.

## Reproduction and evidence

- A real Pi SDK test seeds retained unsigned thinking plus user continuation, with automatic compaction disabled to isolate budgeting. It observes Pi produce limit1 without injecting a fake limit, then verifies one real HTTP dispatch with a useful output budget, absent thinking on the wire, a returned assistant response and zero compactions. This demonstrates the estimator/converter mismatch. It does not simulate the full Nav task or prove productive coding.
- The initial SDK-test assertion looked only at max_tokens; this SDK fixture used max_completion_tokens. The fixture now handles both wire fields and still requires the original clamp to equal1. This test setup failure is preserved here rather than counted as a production failure.
- All370 tests pass, zero skipped: `/tmp/agentbox-wire-budget-full.log`. After adding trace instrumentation, the seven context unit/real-SDK tests pass again: `/tmp/agentbox-wire-budget-traced.log`.
- Actual Flint replay: `node tools/bench-context-budget.mjs /path/to/pi-trace.jsonl`. The runner selects the last starved request, recalculates its budget and replays it ONLY to local Ollama. Tool calls are recorded, never executed. Artifacts: `/tmp/agentbox-wire-budget-TjLtBC`.
- That exact Nav wire request had original limit1, computed ceiling12330, diagnostic limit2048. Ollama returned HTTP200 in17.578seconds with7640 prompt tokens and201 completion tokens; finish_reason tool_calls, proposing two edit calls. It did not hit the diagnostic output limit. A usable request was incorrectly being aborted. This is evidence for budget recovery, not evidence that either proposed edit is correct or that Nav passes acceptance checks.

## Prevention and next observations

Trace the full ordering: internal messages -> budget clamp -> provider conversion -> extension filtering -> final request -> safety decision -> compaction callback. Record actual input/output tokens and compare them with the budget that caused the abort. Never infer context fullness or compactability from a one-token ceiling alone. Retain a conservative fallback for genuinely oversized prompts.

Test this interaction with the real SDK and model endpoint, including retained thinking, new summaries, default model window, both budget fields and tools. Unit tests that call onComplete on an imaginary compaction do not establish real compactability. Keep long-session regressions distinct from tiny behavior benchmarks; record failed fixtures, rejected calls and unverified application outcomes.

The user's task is broad, and Flint still makes inefficient choices and overthinks. Correcting budgeting removes this abort; it does not make every model decision reliable. Continue measuring actual scoped changes, real pilot behavior and declared checks. Preserve the roadmap, tests and baseline; never manufacture green to hide a harness failure.

## Installation

Only lib/context-safety.mjs was installed in the package and custom checkout after matching prior bytes to main at7aee204. Backup, launcher hashes, previous live trace and pane: `/tmp/agentbox-wire-budget-backup-kfy9ha_i`. Both launchers are unchanged. Positively identified halted Pi93241, parent93213, cwdNav was stopped intentionally. The saved roadmap was resumed once with plain `agentbox --net continue`. No application source/tests/baseline were edited by this maintenance agent. Nav remains unverified.
