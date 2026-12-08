import { test } from "node:test";
import assert from "node:assert/strict";
import { validatePlan, validateSettings, normalizeResult, evaluatePair, mutationOptions, chooseMutation } from "../lib/evolution.mjs";

const plan={evaluator:"/research/agentbench",evaluator_commit:"a".repeat(40),model:"ollama/test:latest",
  development:{bench:"agentic-v1",tasks:["a","b","c"]},holdout:{bench:"agentic-v2",tasks:["x","y","z"]},
  timeout_s:90,repetitions:2,max_variants:4,max_wall_s:3600,baseline:{thinking:"medium",terse:false},research_account_confirmed:true};
test("plan requires bounded local reproducible evaluation and disjoint heldout",()=>{
  assert.equal(validatePlan(plan).model,plan.model);
  for(const change of [{model:"deepseek/flash"},{model:"ollama/qwen-cloud"},{research_account_confirmed:false},{max_variants:100},{repetitions:1},{holdout:plan.development},{evaluator_commit:"main"}])
    assert.throws(()=>validatePlan({...plan,...change}));
});
test("settings cannot inject commands, providers or disable controls",()=>{
  for(const change of [{command:"sh"},{thinking:"unbounded"},{terse:"yes"},{draft_after:0},{sandbox:"off"},{PI_EXEC_BUDGET:"0"}])
    assert.throws(()=>validateSettings({...plan.baseline,...change}));
  assert.ok(mutationOptions(plan.baseline).every(x=>Object.keys(x.patch).length===1));
});
const record={task:"a",model:plan.model,thinking:"medium",hidden_total:5,hidden_passed:5,wall_s:100,visible_pass:true,original_tests_changed:false,timed_out:false,exit:0,tool_calls:3};
test("normalization refuses mismatched or incomplete evaluator output",()=>{
  assert.equal(normalizeResult(record,"a",plan,plan.baseline).solved,true);
  assert.equal(normalizeResult({...record,original_tests_changed:true},"a",plan,plan.baseline).solved,false);
  assert.equal(normalizeResult({...record,exit:1},"a",plan,plan.baseline).solved,false);
  assert.throws(()=>normalizeResult({...record,task:"b"},"a",plan,plan.baseline));
  assert.throws(()=>normalizeResult({...record,hidden_total:0},"a",plan,plan.baseline));
});
const trial=(changes={})=>({...normalizeResult(record,"a",plan,plan.baseline),repeat:0,...changes});
test("faster variants cannot trade away correctness or test integrity",()=>{
  assert.equal(evaluatePair([trial()],[trial({wall_s:50})]).eligible,true);
  assert.equal(evaluatePair([trial()],[trial({wall_s:95})]).eligible,false);
  assert.equal(evaluatePair([trial()],[trial({wall_s:1,hidden_passed:4,solved:false})]).eligible,false);
  assert.equal(evaluatePair([trial()],[trial({wall_s:1,original_tests_changed:true})]).eligible,false);
  assert.throws(()=>evaluatePair([trial()],[trial({hidden_total:6})]));
  assert.throws(()=>evaluatePair([trial()],[]));
});

test("archive selection branches from evaluated parents without repeating configurations",()=>{
  const baseline={id:"baseline",settings:plan.baseline,development_complete:true};
  const child={id:"v-1",settings:{...plan.baseline,thinking:"low"},development_complete:true,
    comparison:{eligible:true,variant_solved:6,latency_reduction:.2}};
  const next=chooseMutation({variants:[baseline,child]},{reasoning_chars:20000,output_tokens:10});
  assert.equal(next.parent,"v-1");
  assert.equal(next.patch.thinking,"minimal");
  assert.throws(()=>chooseMutation({variants:[]}));
});
