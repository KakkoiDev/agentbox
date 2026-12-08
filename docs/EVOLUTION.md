# AgentBox Evolution

DGM-inspired experiment archive, not a self-deploying agent. The evaluator and promotion policy remain outside candidate control. Model weights are frozen during each campaign. Research only: dedicated unprivileged macOS account, no production credentials/data, reviewed AgentBench checkout and local-only Ollama. AgentBench executes task outputs during tests; use a disposable research VM/account and keep cloud inference disabled. Never point this at a production workspace.

## Plan

Use a canonical absolute path and real commit from a clean AgentBench checkout (the evaluator attestation/test-integrity update is available from commit `1fdbb3a1fd6e7ac52663da8d7f02fe7568aa6d11`). Pick at least three known task IDs per split from its reviewed agentic suites. Use disjoint development and held-out tasks, and avoid showing held-out cases to the candidate proposer. Example (replace placeholders):

```json
{
  "evaluator": "/Users/research/agentbench",
  "evaluator_commit": "REPLACE_WITH_FULL_COMMIT",
  "model": "ollama/YOUR_INSTALLED_MODEL",
  "development": {"bench": "agentic-v1", "tasks": ["TASK_A", "TASK_B", "TASK_C"]},
  "holdout": {"bench": "agentic-v2", "tasks": ["TASK_D", "TASK_E", "TASK_F"]},
  "timeout_s": 120,
  "repetitions": 2,
  "max_variants": 4,
  "max_wall_s": 18000,
  "baseline": {"thinking": "medium", "terse": false},
  "research_account_confirmed": true
}
```

```sh
agentbox evolve init local-study plan.json
agentbox evolve run local-study baseline development
agentbox evolve suggest local-study baseline
# mutation.json contains e.g. {"thinking":"low"}
agentbox evolve propose local-study baseline mutation.json "Reduce unproductive reasoning"
agentbox evolve run local-study CANDIDATE_ID development
agentbox evolve status local-study
# Optional: run up to three additional single-setting candidates, selected
# from the evaluated archive and prioritized using recent matching trace metrics.
agentbox evolve cycle local-study 3
# Select ONE finalist from development; this seals the campaign.
agentbox evolve finalist local-study CANDIDATE_ID
agentbox evolve run local-study baseline holdout
agentbox evolve run local-study CANDIDATE_ID holdout
agentbox evolve approve local-study CANDIDATE_ID "Reviewed results and isolation; request human-reviewed promotion"
```

The independent evaluator must return complete paired results, identical hidden-test denominators, unchanged original tests, and no correctness regression. The gate requires more solved trials or at least 10% aggregate time reduction at equal solved counts. A clean process exit is not sufficient. The gate is deliberately conservative and not a statistical significance test. Keep failed candidates and branch from any archived parent before sealing. The archive reserves budget for both held-out evaluations and rechecks source-result hashes and metric identity before comparison. Keep AgentBench result files backed up with the archive. No automatic deployment; approval writes only a local proposal, which an operator reviews and applies separately. No held-out feedback is used to generate new candidates within a sealed campaign.

Per-variant settings: thinking, terse, draft_after, edit_hint_after (the latter two require evaluator manifest support for their exact env values). No free-form code or command execution is allowed through candidate configuration. The evaluator is invoked with fixed arguments, a reduced environment, a bounded wall-time allocation, and local model checks. Recent matching trace summaries prioritize hypotheses and are linked by run ID; their contents are not passed to the evaluator or a model. Bounded cycles select from the whole evaluated archive and periodically explore a different parent. This first version does not guarantee perfect isolation from malicious benchmark-generated code, prove model locality beyond local Ollama metadata, automatically rewrite source code, or statistically establish model gains. Use the archive for empirical iteration, not unsupervised promotion.
