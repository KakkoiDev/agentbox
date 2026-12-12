# Coding guidance at the model handoff

`coding-handoff` is loaded by default by the Agentbox launcher, independently of
the optional `coding-boost` extension. Native and VM sessions receive the same
extension; build and queue steps launched through Agentbox inherit it. The
direct `lib/build-main.mjs` runner also loads it for each Pi process.

The `before_agent_start` hook appends the guide to the existing system prompt,
so it reaches the model on new requests and resumed work. It preserves project
instructions and tells the model to follow the current phase's file and tool
restrictions. An identical guide already present is not appended again.

The guide covers seven habits drawn from the review:

1. State acceptance rules using the exact artifact, target, evidence source,
   outcome, and state transition.
2. Check all success paths, including cache hits, early returns, retries,
   recovery, and repeated invocations. Recheck acceptance when requirements change.
3. Keep artifact identity independent of evidence. Follow the artifact through
   creation, retention, verification, and publication across processes; consider
   every field contributing to commit identity, not just timestamps.
4. Distinguish evidence format, matching identity, success, required coverage,
   and trust. Determine required checks independently of supplied evidence.
   Make graders reject known-bad output; inspect the complete response and
   protocol rather than matching only a success substring or printed verdict.
5. Test the second update after prior success as well as a fresh workflow. Use
   fixtures that separate correct behavior from plausible wrong implementations,
   and ensure fixture objects exist where the check actually runs.
   For tools, check the call, result ingestion, and final answer together.
6. Use the normal test runner, preserve framework lifecycle methods, and show
   regressions fail for the intended reason before repair. Read exit status,
   executed counts, and output rather than inferring that tests passed.
7. Review the final diff against requirements, fix concrete in-scope defects,
   and report executed checks, limitations, and local versus live evidence.

The source text is `extensions/coding-handoff/handoff.mjs`. This is advisory
guidance, not an enforcement layer or an independent reviewer. Tests establish
that the prompt is delivered and preserved; they do not establish improved
model accuracy. The dependency-free CI job checks selection, the hook, and direct
build delivery. The real CLI integration test additionally runs when the private
`ai-core` runtime is installed; CI reports an explicit skip otherwise. No new wake-up loop or mandatory approval gate is introduced.

For A/B comparisons, set `AGENTBOX_CODING_HANDOFF=0` on the host before starting
Agentbox. An explicit `extensions: ["coding-handoff"]` selection still loads it
in the normal launcher. The direct build runner uses the environment switch.
Restart the launcher and resume with `agentbox -c` to pick up an installed update.
