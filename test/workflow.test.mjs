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
 await manager.run({action:"request",text:"Build an answer",userInput:true});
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
test('clarification persists questions, blocks implementation progress and only accepts a genuine new user reply',async()=>{
 const {manager,work,stateFile}=fixture();
 await manager.run({action:'request',text:'Make a file browser',userInput:true});
 await manager.run({action:'clarify',questions:['Read-only browsing, or also rename/delete?','What should opening a file do?']});
 assert.equal(manager.status().clarification.waiting,true);
 assert.match(readFileSync(join(work,'.agentbox/plan/BRIEF.md'),'utf8'),/Read-only browsing/);
 await assert.rejects(manager.run({action:'propose',intent:'Browser',tasks:[task]}),/Waiting for the user/);
 await assert.rejects(manager.run({action:'verify'}),/Waiting for the user/);
 await assert.rejects(manager.run({action:'clarify',questions:['Different question']}),/Already waiting/);
 const resumed=createWorkflow({work,stateFile,runCheck:async()=>({code:0,out:'Ran 1 test',err:''})});
 await resumed.run({action:'request',text:'Continue using sensible defaults',userInput:false});
 assert.equal(resumed.status().clarification.waiting,true,'extension notes cannot answer questions');
 await resumed.run({action:'request',text:'Read-only, preview text in place.',userInput:true});
 assert.equal(resumed.status().clarification.waiting,false);
 assert.equal(resumed.status().clarification.reply,'Read-only, preview text in place.');
 assert.match(readFileSync(join(work,'.agentbox/plan/BRIEF.md'),'utf8'),/Read-only, preview text in place/);
 await resumed.run({action:'propose',intent:'Read-only browser with text preview',tasks:[task]});
 await resumed.run({action:'clarify',questions:['Should hidden files be visible?']});
 await assert.rejects(resumed.run({action:'verify'}),/Waiting for the user/);
});
test('first roadmap requires a brief; clear requirements can proceed without unnecessary questions',async()=>{
 const {manager}=fixture({requireBrief:true});assert.equal(manager.status().needsBrief,true);
 await assert.rejects(manager.run({action:'propose',intent:'Return 42',tasks:[task]}),/plan brief/);
 await manager.run({action:'brief',intent:'Return exactly 42',user_flow:'Caller imports answer',success:'Export equals 42, tested',assumptions:[],questions:[]});
 assert.equal(manager.status().needsBrief,false);assert.equal(manager.status().clarification,null);
 await manager.run({action:'propose',intent:'Return 42',tasks:[task]});
});
test('an answered briefing question still requires reviewing the actual reply before unlocking implementation',async()=>{
 const {manager}=fixture({requireBrief:true});
 await manager.run({action:'brief',intent:'File browser',user_flow:'Navigate and open files',success:'User can browse files',questions:['Read-only or editing?']});
 assert.equal(manager.status().needsBrief,true);assert.equal(manager.status().clarification.waiting,true);
 await manager.run({action:'request',text:'Read-only previews.',userInput:true});
 assert.equal(manager.status().needsBrief,true,'receiving a reply does not establish a complete scope');
 await manager.run({action:'brief',intent:'Read-only browser',user_flow:'Navigate and preview in place',success:'Read-only preview works',questions:[]});
 assert.equal(manager.status().needsBrief,false);
});

test('roadmap precedes preparation, every todo has a task, and real red/green cycles advance in order',async()=>{
 const {manager,work,stateFile}=fixture({requireRoadmap:true,requireBrief:true});
 assert.equal(manager.status().phase,'roadmap');
 await assert.rejects(manager.run({action:'brief',intent:'42',user_flow:'import',success:'42',questions:[]}),/Start with plan roadmap/);
 await manager.run({action:'roadmap',intent:'Provide a tested answer and docs',items:['Add answer','Document answer']});
 assert.match(readFileSync(join(work,'.agentbox/plan/ROADMAP.md'),'utf8'),/Add answer — task not prepared/);
 assert.equal(manager.status().phase,'brief');assert.equal(manager.status().active,null);
 await manager.run({action:'brief',intent:'Return 42',user_flow:'Import answer',success:'42 and usage documented',questions:[]});
 assert.equal(manager.status().phase,'prepare');
 const codeTask={...task,test_files:['tests/answer.test.mjs']},docsTask={title:'Document answer',kind:'docs',files:['README.md'],done_when:'Describe 42',checks:[{argv:[process.execPath,'-e',"if(!require('fs').readFileSync('README.md','utf8').includes('42'))process.exit(1)"]}]};
 await assert.rejects(manager.run({action:'prepare',intent:'42',tasks:[codeTask]}),/one task per roadmap/);
 await assert.rejects(manager.run({action:'prepare',intent:'42',tasks:[task,docsTask]}),/test_files/);
 await manager.run({action:'prepare',intent:'42',tasks:[codeTask,docsTask]});
 assert.equal(manager.status().phase,'red');assert.match(manager.status().nextAction,/Start immediately/);
 code(work);await assert.rejects(manager.run({action:'verify'}),/plan red first/);
 await assert.rejects(manager.run({action:'red'}),/Red requires/,'passing tests are not red');
 code(work,0);await manager.run({action:'red'});assert.equal(manager.status().phase,'implement');
 const resumed=createWorkflow({work,stateFile,requireRoadmap:true,requireBrief:true,runCheck:(argv,signal)=>runProcess(argv[0],argv.slice(1),work,{signal})});
 assert.equal(resumed.status().phase,'reconcile');
 await resumed.run({action:'reconcile',request_id:resumed.status().review.request_id,decision:'continue',summary:'Existing tasks still cover the requested answer and docs; task 001 has red evidence and is unfinished.'});
 assert.equal(resumed.status().phase,'implement','red evidence survives restart and request review');
 code(work);await resumed.run({action:'verify'});assert.equal(resumed.status().active,'002');
 writeFileSync(join(work,'README.md'),'42');await resumed.run({action:'verify'});assert.equal(resumed.status().phase,'complete');
 assert.match(readFileSync(join(work,'.agentbox/plan/ROADMAP.md'),'utf8'),/\[x\].*002/);
});
test('red rejects infrastructure failures, detects source mutation and green rejects changed tests',async()=>{
 const {manager,work}=fixture({requireRoadmap:true});
 await manager.run({action:'roadmap',intent:'42',items:[task.title]});
 await manager.run({action:'prepare',intent:'42',tasks:[{...task,test_files:['tests/answer.test.mjs']}]});
 code(work,0);writeFileSync(join(work,'tests/answer.test.mjs'),"import './missing.mjs';");
 await assert.rejects(manager.run({action:'red'}),/Red requires/);
 code(work,0);await manager.run({action:'red'});
 writeFileSync(join(work,'tests/answer.test.mjs'),readFileSync(join(work,'tests/answer.test.mjs'),'utf8')+'\n// changed expectation context');
 await assert.rejects(manager.run({action:'verify'}),/Tests changed after red/);
});
test('online roadmap is immediate; research is required before task preparation, not before the todo list',async()=>{
 const {manager}=fixture({requireRoadmap:true,online:true});
 await manager.run({action:'roadmap',intent:'42',items:[task.title]});
 await assert.rejects(manager.run({action:'prepare',intent:'42',tasks:[{...task,test_files:['tests/answer.test.mjs']}]}),/web_search/);
 assert.equal(manager.status().phase,'prepare');
});

test('eight discovery calls without implementation force editing and restarts/status/revisions cannot refresh the budget',async()=>{
 const {manager,work,stateFile}=fixture({requireRoadmap:true});await manager.run({action:'roadmap',intent:'42',items:[task.title]});await manager.run({action:'prepare',intent:'42',tasks:[{...task,test_files:['tests/answer.test.mjs']}]});
 for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
 assert.equal(manager.status().forceEdit,true);assert.equal(manager.status().executionProgress.calls,8);assert.equal(manager.status().executionProgress.fingerprint,undefined,'source hashes stay in host state');
 await manager.run({action:'status'});assert.equal(manager.status().forceEdit,true);
 await manager.run({action:'revise',intent:'42',tasks:[{...task,test_files:['tests/answer.test.mjs']}]});assert.equal(manager.status().forceEdit,true);
 const resumed=createWorkflow({work,stateFile,requireRoadmap:true,runCheck:(argv,signal)=>runProcess(argv[0],argv.slice(1),work,{signal})});await resumed.run({action:'reconcile',request_id:resumed.status().review.request_id,decision:'continue',summary:'Same task; resume implementation.'});assert.equal(resumed.status().forceEdit,true);
 writeFileSync(join(work,'unrelated.txt'),'not implementation');await resumed.run({action:'progress',discovery:false});assert.equal(resumed.status().forceEdit,true);
 code(work,0);await resumed.run({action:'progress',discovery:false});assert.equal(resumed.status().forceEdit,true,'a forced edit must be checked before reopening discovery');assert.equal(resumed.status().executionProgress.calls,0);assert.equal(resumed.status().executionProgress.checkDue,true);await assert.rejects(resumed.run({action:'red'}),/Changes outside/);assert.equal(resumed.status().executionProgress.checkDue,true,'a blocked check is not executed evidence');await resumed.run({action:'task_patch',include_files:['unrelated.txt'],test_files:['tests/answer.test.mjs']});await resumed.run({action:'red'});assert.equal(resumed.status().forceEdit,false);
});

test('rejected red bounds diagnostics for every check and preserves persisted task and recovery state',async()=>{
 const events=[];
 const {manager,work,stateFile}=fixture({requireRoadmap:true,onEvent:(event,data)=>events.push({event,data}),runCheck:async argv=>({code:2,out:'x'.repeat(20000),err:'SyntaxError: '+argv[1]})});
 await manager.run({action:'roadmap',intent:'42',items:[task.title]});
 await manager.run({action:'prepare',intent:'42',tasks:[{...task,test_files:['tests/answer.test.mjs'],checks:Array.from({length:8},(_,i)=>({argv:['runner','CHECK_'+i,'a'.repeat(6000)]}))}]});
 code(work,0);for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
 const before=readFileSync(stateFile,'utf8');
 await assert.rejects(manager.run({action:'red'}),e=>{
  assert.ok(e.message.length<29000,'bounded diagnostics plus bounded repair source');
  for(let i=0;i<8;i++){assert.ok(e.message.includes('SyntaxError: CHECK_'+i));assert.ok(e.message.includes('Check '+(i+1)+':'));}
  return true;
 });
 const after=JSON.parse(readFileSync(stateFile,'utf8'));assert.ok(after.executionProgress.checkRepair);delete after.executionProgress.checkRepair;assert.equal(after.executionProgress.repairFailure.code,2);assert.ok(after.executionProgress.repairFailure.out.length<=5000);assert.match(after.executionProgress.repairFailure.err,/SyntaxError: CHECK_0/);delete after.executionProgress.repairFailure;delete after.tasks[0].redAttemptedFingerprint;assert.deepEqual(after,JSON.parse(before),'invalid red can record repair state but cannot refresh budgets, create a specification blocker, change baseline or record red');
 assert.equal(events.at(-1).event,'task_red_rejected');assert.equal(events.at(-1).data.results.length,8);
});
