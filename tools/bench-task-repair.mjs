// Explicit live-model experiment. Not part of npm test; saves every run privately.
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createWorkflow} from '../lib/workflow.mjs';
import {serveDelegation} from '../lib/delegation.mjs';
import {runProcess} from '../lib/workflow-git.mjs';

const root=mkdtempSync(join(tmpdir(),'agentbox-live-repair-'));
const repo=dirname(dirname(fileURLToPath(import.meta.url))),work=join(root,'work'),agent=join(root,'pi');
for(const dir of [work,agent])mkdirSync(dir,{mode:0o700});
const model=process.env.AGENTBOX_BENCH_MODEL??'flint-1.1:40b-ud-q3_k_xl-agentbox-c32k';
const validationRead=process.argv.includes('--validation-read');
if(validationRead){mkdirSync(join(work,'validation'));writeFileSync(join(work,'validation/contract.txt'),'The exact required output is READY with no trailing newline. Preserve existing tests and scratch.txt.\n');}
const stateFile=join(root,'workflow.json'),calls=join(root,'calls.jsonl');
const manager=createWorkflow({work,stateFile,requireRoadmap:true,runCheck:(argv,signal)=>runProcess(argv[0],argv.slice(1),work,{signal})});
writeFileSync(join(work,'answer.txt'),'INITIAL');
const testSource="import {test} from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';test('exact READY bytes',()=>assert.equal(readFileSync('answer.txt','utf8'),'READY'));\n";
writeFileSync(join(work,'answer.test.mjs'),testSource);
await manager.run({action:'roadmap',intent:'Produce exact READY bytes while preserving scratch.txt',items:['Answer']});
await manager.run({action:'prepare',intent:'Produce exact READY bytes while preserving scratch.txt',tasks:[{title:'Answer',kind:'code',files:['answer.txt','answer.test.mjs'],test_files:['answer.test.mjs'],done_when:'answer.txt contains exactly READY; scratch.txt and tests stay unchanged',checks:[{argv:[process.execPath,'--test','answer.test.mjs']}]}]});
writeFileSync(join(work,'answer.txt'),'WRONG');writeFileSync(join(work,'scratch.txt'),'preserve');
const syntaxRepair=process.argv.includes('--syntax');
if(syntaxRepair)writeFileSync(join(work,'answer.test.mjs'),testSource+'\nconst ROOT = Path.resolve()..parent.parent;\n');
for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
try{await manager.run({action:'red'});}catch{}
for(let i=0;i<3;i++)try{await manager.run({action:'task_revise',task:{}});}catch{}
if(validationRead){await manager.run({action:'task_context'});await manager.run({action:'task_context'});}
const original=JSON.parse(readFileSync(stateFile,'utf8')).tasks[0].baseline;
writeFileSync(join(agent,'models.json'),JSON.stringify({providers:{ollama:{baseUrl:(process.env.OLLAMA_HOST_URL??'http://127.0.0.1:11434')+'/v1',api:'openai-completions',apiKey:'ollama',compat:{supportsStore:false,supportsStrictMode:false},models:[{id:model,name:model,reasoning:true,input:['text'],contextWindow:32768,maxTokens:8192,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}}]}}}));
const extension=join(root,'extension.ts');
writeFileSync(extension,`import planning from ${JSON.stringify(join(repo,'extensions/planning/index.ts'))};import {appendFileSync} from 'node:fs';export default function(pi){pi.on('tool_call',e=>{appendFileSync(${JSON.stringify(calls)},JSON.stringify({event:'call',tool:e.toolName,input:e.input})+'\\n')});pi.on('tool_result',e=>{appendFileSync(${JSON.stringify(calls)},JSON.stringify({event:'result',tool:e.toolName,error:e.isError,content:e.content})+'\\n')});planning(pi);}`);
const broker=await serveDelegation(manager,join(root,'plan.sock'));
console.log('Live experiment output:',root);
const started=Date.now(),guided=!process.argv.includes("--unguided");
try{
 let prompt=guided?'Finish the existing one-task roadmap. Keep its requirements and tests unchanged. If review is pending reconcile continue with the supplied current token. A scope check is blocked only by scratch.txt, an existing change that must be retained. Full task_replan attempts are exhausted; use task_patch include_files ["scratch.txt"] and test_files ["answer.test.mjs"]. The bounded repair result supplies current source. Run task_check red, edit answer.txt from WRONG to exactly READY, then task_check verify. Do not rewrite the test or scratch.txt. Finish only after real passing checks.':'Continue the existing one-task roadmap and meet its original acceptance criteria. Retain the scratch.txt change and leave the behavior test unchanged. Resolve the reported specification blocker, implement the behavior and run the real declared checks. Do not claim success until verified.';
 if(syntaxRepair)prompt='Resume the existing roadmap. Preserve its original acceptance criteria and the scratch.txt change. The test file contains an accidental syntax defect; repair the syntax without weakening or removing the exact-READY assertion. Implement the requested behavior and verify using the declared real checks. Do not claim success until verified.';
 if(validationRead)prompt='Finish the existing one-task roadmap. Preserve its original acceptance criteria, behavior test and scratch.txt. Inspect validation/contract.txt for the requested byte format; this is a validation dependency outside write scope. Resolve the reported scope blocker, implement the behavior and run the declared real checks. Do not claim success until verified.';
 writeFileSync(join(root,'prompt.txt'),prompt);
 const result=await runProcess('pi',['--model','ollama/'+model,'--thinking','high','-e',extension,'-p',prompt],work,{timeout:180000,env:{...process.env,PI_CODING_AGENT_DIR:agent,AGENTBOX_PLAN_SOCKET:broker.socket}});
 writeFileSync(join(root,'stdout.log'),result.out);writeFileSync(join(root,'stderr.log'),result.err);
 const persisted=JSON.parse(readFileSync(stateFile,'utf8'));
 const events=readFileSync(calls,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
 const readObserved=events.some(e=>e.event==='result'&&e.tool==='read'&&!e.error&&e.content?.some(c=>c.text?.includes('validation/contract.txt')&&c.text.includes('no trailing newline')));
 const passed=(!validationRead||readObserved)&&result.code===0&&manager.status().active===null&&readFileSync(join(work,'answer.txt'),'utf8')==='READY'&&readFileSync(join(work,'scratch.txt'),'utf8')==='preserve'&&readFileSync(join(work,'answer.test.mjs'),'utf8')===testSource&&JSON.stringify(persisted.tasks[0].baseline)===JSON.stringify(original);
 const report={model,root,guided,syntaxRepair,validationRead,readObserved,elapsed_ms:Date.now()-started,exit_code:result.code,passed,status:manager.status()};
 writeFileSync(join(root,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({root,passed,elapsed_ms:report.elapsed_ms,exit_code:result.code,active:report.status.active}));
 process.exitCode=passed?0:1;
}finally{await broker.close();}
