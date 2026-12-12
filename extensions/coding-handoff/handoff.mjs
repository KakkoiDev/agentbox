import {join} from "node:path";

// Short guidance at the actual model handoff, independent of optional coding-boost.
export const CODING_HANDOFF = `## Coding handoff

For coding work, use these habits within the task's scope and the current phase's file/tool restrictions:

1. Before editing, state acceptance rules: the exact artifact, branch or path, required outcome, evidence source, and allowed state transition. Find the code that establishes each rule.
2. Trace every success path, including cache hits, early returns, retries, recovery, and repeated invocations. Changed requirements must invalidate or recheck cached acceptance; a historical receipt does not prove current policy.
3. Keep artifact identity separate from evidence about it. Follow create, retain, verify, and publish across processes. For Git commits, identity includes tree, parents, author/committer metadata, dates, and message; verification results must not change the commit being verified.
4. Check evidence separately for format, matching identity, successful outcome, required coverage, and trusted source. Missing, pending, unknown, or empty filtered evidence must not count as success. Define required checks independently of supplied results. Make success checks reject known-bad outputs; inspect the complete response and protocol, not only an expected substring or a printed "passed" line.
5. Exercise both a fresh success and the next update after prior success, plus changed inputs, failure, and relevant recovery paths. For tool workflows, verify the call, result ingestion, and final answer together. Use distinguishing fixtures: a real commit on the wrong branch must be available to the checking repository, not just missing like a zero SHA.
6. Use the standard test runner and avoid overriding framework lifecycle methods with helpers. For a defect, reproduce it, then show a regression fails for the intended reason before repair and passes afterward. Inspect exit status, executed test count, and output; collecting or compiling tests is not running them.
7. Review the final diff against the acceptance rules. Fix concrete in-scope defects and rerun affected checks after code changes. Report exact checks and outcomes, remaining limitations, and local versus live verification honestly. Passing narrow tests is not proof that the full workflow works.`;

export function installCodingHandoff(pi) {
  pi.on("before_agent_start", event => {
    if (typeof event?.systemPrompt !== "string" || event.systemPrompt.includes(CODING_HANDOFF)) return;
    return {systemPrompt: event.systemPrompt + "\n\n" + CODING_HANDOFF};
  });
}

export function defaultCodingHandoff(pkg, extra = [], env = process.env) {
  if (env.AGENTBOX_CODING_HANDOFF === "0" || extra.includes("coding-handoff")) return [];
  return [{part:"coding-handoff",path:join(pkg,"extensions/coding-handoff/index.ts"),
    why:"coding handoff: acceptance rules, lifecycle checks, distinguishing fixtures and honest verification"}];
}
