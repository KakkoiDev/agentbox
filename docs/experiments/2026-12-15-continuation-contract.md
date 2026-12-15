# Continuations must retain the current execution contract

## Observed failure

The user saw Flint consider Bash and local test execution, then “Operation aborted”, despite a narrower active tool set. The retained Nav run is `08c8eac8-e5fc-4451-93ab-ad5b0a435894`. Its final abort followed the supervisor's deliberate interruption and normal UI exit; it is not evidence of a new inference-server crash.

The actual wire requests establish a separate, reproducible harness defect. Early requests included `## Project planning`. Later requests contained only Pi's generic developer preamble, advertising Bash, kit search and web tools. Actual tools were scoped writers/readers, and the last two constrained repair requests had no native tools. The old per-request refresh returned immediately unless the planning marker survived inside the very same text block. Thus it corrected neither a bare continuation preamble nor a separate base text block. The model's reasoning explicitly relied on that stale inventory.

Pi's displayed 146% context usage measures internal history, not just the final replaced wire payload. The final captured request was approximately 30,000 characters. Do not infer a model context overflow from the UI percentage alone.

## Repair

Refresh the high-priority tool inventory independently of planning-marker detection. Restore a missing planning section from the host's current state on every provider request. Keep normal rules, active scope, original requirements, current red/verification evidence and retry accounting. Keep user messages untouched. Support string and text-block instructions across the existing OpenAI, Anthropic and Gemini payload shapes. Append restoration to an existing instruction message where possible so it does not shift the checkpoint tail offset.

A JSON-only repair request also refreshes both system and developer inventories to say no native tools are available, and removes the generic Bash instruction. Its explicit schema protocol and validation remain authoritative. No malformed JSON is guessed, scraped or executed.

No new retry allowance, ledger reset, baseline adoption, discovery reopening or Nav implementation patch is part of this repair.

## Validation and failed experiments

- New unit regression removes the planning section completely, and separately splits the base tools and planning into text blocks. It checks current execution instructions, exact visible inventory, no duplicate planning section and untouched user content. Previous implementation fails.
- Real Pi regression deliberately supplies a bare SDK preamble, then exercises the thinking-deadline continuation with both planning and keep-going installed. It must retain the implementation contract and reach a real scoped edit and declared green. Previous implementation fails the host-contract assertion; repaired implementation passes.
- Constrained-repair regression covers a developer text-block preamble and verifies that the no-tool protocol does not alter user data.
- Full suite: 398 passed, zero skipped. Targeted planning/recovery suites: 49 passed.
- Initial isolated live benchmark setup used legacy `propose`, which does not prepare TDD tasks; host correctly rejected red. The benchmark was corrected to roadmap/prepare. This was a benchmark setup failure, not a model result.

`tools/bench-continuation-repair.mjs` is a separate live-model experiment: construct a small Textual app, record real assertion red, introduce the same kind of title/property collision seen in Nav, record failed verification, exhaust discovery and snapshots, then let the real local Flint repair it through real Pi/host dispatch with the planning section removed before the refresh. It retains requests, source, output, checks, baseline comparison and receipts in a new private temporary directory. It never touches or resets an existing workflow. Run from this repository with an absolute Python executable having Textual installed. This tests one repair scenario, not the full Nav specification or general coding reliability.

## Principles for future changes

1. Build the execution contract at the final provider boundary from current host state and the actual tool declarations. Startup prompts are not a durable state store.
2. Test missing instructions and split blocks, not only stale instructions containing a convenient marker. Exercise real extension composition and continuation.
3. Treat tool availability, read allowances, edit obligations and recovery limits as distinct state. A checkpoint changes context; it does not grant capabilities or prove progress.
4. Inspect actual requests, executed actions, artifact hashes and declared checks before diagnosing a model failure. Distinguish host interruption, protocol rejection, server failure and model non-progress.
5. Preserve unsuccessful live trials. Deterministic providers prove dispatch mechanics; they do not prove that Flint can diagnose and implement the repair autonomously.

## Live follow-up: dependency inspection was blocked

The first real Flint trial (`agentbox-live-continuation-E5bycc`, private artifacts retained) restored the contract but did not repair the app. It attempted to read Textual's `app.py` and `timer.py`; recovery rejected dependency directories. The four-minute benchmark timeout stopped it with exit 143, task pending, two checks (setup red and failed verification), no source changes, tests and baseline preserved. This is a failed autonomous repair, not a passing reliability result.

That exposes a second harness mismatch: instructions permit explicit validation dependencies while `task_read` categorically rejected `.venv` and `node_modules`. Bounded reads now accept UTF-8 source/documentation files inside those workspace directories. They retain the existing eight-chunk/32000-character allowance and receipt accounting. Dependency source files may be up to 2 MiB, because Textual's app module exceeds the project-source 128000-byte cap; only the same bounded chunk reaches the model. Git, planning, generated caches, binary files and real-path escapes remain blocked. No dependency write capability is granted. The regression covers a large module, receipt reuse, unchanged counters, persistent allowances, symlink rejection and denied writes.

The live benchmark now copies Textual and Rich source into its own isolated workspace and uses that copy for its declared checks. This makes dependency trace paths representative of Nav's local `.venv` and readable without granting access outside the fixture. A second live trial evaluates the combined changes separately; do not compare its wall time as a controlled throughput benchmark.

Final deterministic suite after this follow-up: 399 passed, zero skipped.

Benchmark layout correction: using Nav's external Python executable in the fixture's declared argv caused Flint to infer paths beside that interpreter, and it later guessed the Python version in a relative path. The benchmark now creates its own `.venv/bin/python` and copies source into the actual versioned site-packages directory. Auxiliary dependencies are reused through a local `.pth` file. This corrects the fixture layout without supplying the application fix. Keep the earlier trials separate; they do not establish a regression in the new workspace dependency-read support.
