import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { validatePlan, validateSettings, normalizeResult, evaluatePair, mutationOptions, chooseMutation, initCampaign, propose, archiveStatus, selectFinalist, runEvaluation } from "../lib/evolution.mjs";
import { tempDir } from "./temp-dir.mjs";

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

test("campaign archive preserves lineage, limits, and refuses unverified promotion", async t=>{
  const tmp=realpathSync(tempDir("evolution-test-"));
  t.after(()=>rmSync(tmp,{recursive:true,force:true}));
  const evaluator=join(tmp,"evaluator"),harness=join(tmp,"harness"),archive=join(tmp,"archive");
  mkdirSync(evaluator);mkdirSync(harness);
  writeFileSync(join(evaluator,"agent_bench.py"),"# fake evaluator; never executed\n");
  const git=(...args)=>execFileSync("git",["-C",evaluator,...args],{encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
  git("init");git("add",".");git("-c","user.name=Regression Test","-c","user.email=test@example.invalid","commit","-m","fixture");
  for(const dir of ["bin","lib","extensions"])mkdirSync(join(harness,dir));
  writeFileSync(join(harness,"package.json"),"{}");
  initCampaign(archive,"study",{...plan,evaluator,evaluator_commit:git("rev-parse","HEAD"),max_variants:1},harness);
  const id=await propose(archive,"study","baseline",{thinking:"low"},"Lower effort for equivalent work");
  const state=archiveStatus(archive,"study");
  assert.equal(state.variants.find(v=>v.id===id).parent,"baseline");
  await assert.rejects(()=>propose(archive,"study",id,{terse:true},"Too many variants"),/budget exhausted/);
  await assert.rejects(()=>selectFinalist(archive,"study",id),/development gate/);
  await assert.rejects(()=>runEvaluation(archive,"study",id,"holdout",harness),/preselected finalist/);
  await assert.rejects(()=>runEvaluation(archive,"study",id,"development",harness),/baseline first/);
});
