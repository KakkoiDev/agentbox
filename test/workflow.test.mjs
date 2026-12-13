import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,writeFileSync,readFileSync,symlinkSync} from "node:fs";
import {join} from "node:path";
import {createWorkflow,planningEnabled} from "../lib/workflow.mjs";
import {runProcess} from "../lib/workflow-git.mjs";
import {tempDir} from "./temp-dir.mjs";
function fixture(options={}) {
 const root=tempDir("ab-plan-"),work=join(root,"project"),stateFile=join(root,"host/state.json");mkdirSync(work);
 const runCheck=(argv,signal)=>runProcess(argv[0],argv.slice(1),work,{signal});
 return {work,stateFile,manager:createWorkflow({work,stateFile,runCheck,...options})};
}
const task={title:"Add answer",kind:"code",files:["answer.mjs","tests/"],done_when:"The exported answer equals 42",checks:[{argv:[process.execPath,"--test","tests/answer.test.mjs"]}]};
function code(work,value=42){mkdirSync(join(work,"tests"),{recursive:true});writeFileSync(join(work,"answer.mjs"),`export const answer=${value};`);writeFileSync(join(work,"tests/answer.test.mjs"),`import {test} from 'node:test';import assert from 'node:assert/strict';import {answer} from '../answer.mjs';test('actual answer',()=>assert.equal(answer,42));`);}
test("plan persists intent and ordered tasks; actual failed tests cannot advance; success survives restart",async()=>{
 const {manager,work,stateFile}=fixture();
 await manager.run({action:"request",text:"Build an answer"});
 await manager.run({action:"propose",intent:"Return 42",tasks:[task,{title:"Document answer",kind:"docs",files:["README.md"],done_when:"README describes 42",checks:[{argv:[process.execPath,"-e","if(!require('fs').readFileSync('README.md','utf8').includes('42'))process.exit(1)"]}]}]});
 assert.match(readFileSync(join(work,".agentbox/plan/INTENT.md"),"utf8"),/Build an answer/);
 await assert.rejects(manager.run({action:"verify"}),/No task artifact changed/);
 code(work,0);await assert.rejects(manager.run({action:"verify"}),/Verification failed/);assert.equal(manager.status().active,"001");
 code(work);let status=await manager.run({action:"verify"});assert.equal(status.active,"002");assert.equal(status.tasks[0].status,"done");
 writeFileSync(join(work,"README.md"),"Answer is 42");status=await manager.run({action:"verify"});assert.equal(status.active,null);
 assert.match(readFileSync(join(work,".agentbox/plan/ROADMAP.md"),"utf8"),/- \[x\]/);
 const resumed=createWorkflow({work,stateFile,runCheck:()=>{throw Error('should not execute');}});assert.equal(resumed.status().active,null);
});
test("zero tests, source mutation, scope drift and publication failure never advance the active task",async()=>{
 for(const mode of ["empty","mutation","scope","publish"]) {
  const {work,manager}=fixture({runCheck:async()=>{if(mode==="mutation")writeFileSync(join(work,"answer.mjs"),"changed during tests");return {code:0,out:mode==="empty"?"Ran 0 tests":"Ran 1 test",err:""};},publish:async()=>{throw Error("push failed");}});
  await manager.run({action:"propose",intent:"Return 42",tasks:[task]});code(work);
  if(mode==="scope")writeFileSync(join(work,"unrelated"),"outside task");
  await assert.rejects(manager.run({action:"verify"}));assert.equal(manager.status().active,"001",mode);
 }
});
test("online planning needs an observed search and a source, or an explicit failed search",async()=>{
 const {manager}=fixture({online:true});const propose={action:"propose",intent:"Return 42",tasks:[task]};
 await assert.rejects(manager.run(propose),/web_search/);
 await manager.run({action:"research",tool:"web_search",input:{query:"matching implementation"},ok:true,result:"https://example.org/docs"});
 await assert.rejects(manager.run(propose),/web_fetch/);
 await manager.run({action:"research",tool:"web_fetch",input:{url:"https://example.org/docs"},ok:true,result:"source"});
 await manager.run(propose);assert.equal(manager.status().active,"001");
});
test("planning flags isolate benchmarks and children; unsafe paths and planning symlinks are refused",async()=>{
 assert.equal(planningEnabled({},{},{}),true);assert.equal(planningEnabled({plan:false},{},{}),false);
 assert.equal(planningEnabled({plan:true},{},{AGENTBOX_DELEGATION_CHILD:"1"}),false);
 assert.equal(planningEnabled({},{},{AGENTBOX_TRACE_PHASE:"red"}),false);
 const {work,manager}=fixture();await assert.rejects(manager.run({action:"propose",intent:"x",tasks:[{...task,files:["../escape"]}]}));
 mkdirSync(join(work,".agentbox"));symlinkSync(tempDir("ab-plan-outside-"),join(work,".agentbox/plan"));
 await assert.rejects(manager.run({action:"propose",intent:"x",tasks:[task]}),/Unsafe planning directory/);
});
