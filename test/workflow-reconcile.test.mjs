import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createWorkflow} from '../lib/workflow.mjs';
import {runProcess} from '../lib/workflow-git.mjs';
import {tempDir} from './temp-dir.mjs';
const spec=(title,file,expected=title)=>({title,kind:'docs',files:[file],done_when:'Exact requested content',checks:[{argv:[process.execPath,'-e',`if(require('fs').readFileSync(${JSON.stringify(file)},'utf8')!==${JSON.stringify(expected)})process.exit(1)`]}]});
function fixture(){const root=tempDir('ab-reconcile-'),work=join(root,'project'),stateFile=join(root,'state.json');mkdirSync(work);const make=()=>createWorkflow({work,stateFile,requireRoadmap:true,runCheck:(argv,signal)=>runProcess(argv[0],argv.slice(1),work,{signal})});return {work,stateFile,make,manager:make()};}
const reconcile=(manager,rest)=>manager.run({action:'reconcile',request_id:manager.status().review.request_id,summary:'Compared the latest request with existing intent, task specifications and observed progress.',...rest});
async function prepare(manager,tasks){await manager.run({action:'request',text:'Write the requested documents',userInput:true});await manager.run({action:'roadmap',intent:'Requested documents',items:tasks.map(t=>t.title)});await manager.run({action:'prepare',intent:'Requested documents',tasks});}
test('mid-session changes update unfinished specs and append tasks without losing completed work or dirty progress',async()=>{
 const {manager,work}=fixture();await prepare(manager,[spec('First','first.md'),spec('Second','second.md')]);
 writeFileSync(join(work,'first.md'),'First');await manager.run({action:'verify'});
 writeFileSync(join(work,'second.md'),'in progress');
 await manager.run({action:'request',text:'Change second to revised and also add third',userInput:true});
 assert.equal(manager.status().phase,'reconcile');assert.equal(manager.status().review.progress[0].evidence,'unchanged_since_verification');
 assert.deepEqual(manager.status().review.progress[1].changedFiles,['second.md']);
 await assert.rejects(manager.run({action:'verify'}),/Reconcile/);
 await assert.rejects(manager.run({action:'reconcile',request_id:'old',decision:'continue',summary:'Stale'}),/Stale/);
 await assert.rejects(reconcile(manager,{decision:'update',intent:'New intent',updates:[{...spec('First','first.md'),id:'001'}]}),/completed work/);
 await assert.rejects(reconcile(manager,{decision:'update',intent:'New intent',updates:[{...spec('Replacement','other.md'),id:'002'}]}),/orphan/);
 await reconcile(manager,{decision:'update',intent:'First, revised second and third',updates:[{...spec('Revised second','second.md','revised'),id:'002'}],tasks:[spec('Third','third.md')]});
 assert.deepEqual(manager.status().tasks.map(t=>[t.id,t.title,t.status]),[['001','First','done'],['002','Revised second','pending'],['003','Third','pending']]);
 const roadmap=readFileSync(join(work,'.agentbox/plan/ROADMAP.md'),'utf8');assert.match(roadmap,/\[x\].*001/);assert.match(roadmap,/002: Revised second/);assert.match(roadmap,/003: Third/);
 writeFileSync(join(work,'second.md'),'revised');await manager.run({action:'verify'});
 writeFileSync(join(work,'third.md'),'Third');await manager.run({action:'verify'});assert.equal(manager.status().phase,'complete');
});
test('new sessions review completed roadmaps, detect changed verified artifacts and accept follow-up tasks',async()=>{
 const {manager,make,work}=fixture();await prepare(manager,[spec('First','first.md')]);writeFileSync(join(work,'first.md'),'First');await manager.run({action:'verify'});
 writeFileSync(join(work,'first.md'),'external edit');const resumed=make();assert.equal(resumed.status().needsReview,true);
 await resumed.run({action:'request',text:'Add a second document',userInput:true});
 assert.equal(resumed.status().review.progress[0].evidence,'changed_since_verification');
 await reconcile(resumed,{decision:'update',intent:'Keep historical first and add second',tasks:[spec('Second','second.md')]});
 assert.equal(resumed.status().tasks[0].status,'done');assert.equal(resumed.status().active,'002');
 writeFileSync(join(work,'second.md'),'Second');await resumed.run({action:'verify'});
 const again=make();await again.run({action:'request',text:'What is the status?',userInput:true});await reconcile(again,{decision:'continue'});assert.equal(again.status().tasks.length,2);assert.equal(again.status().phase,'complete');
});
test('extension continuations cannot replace the latest user request or answer its review',async()=>{
 const {manager}=fixture();await prepare(manager,[spec('First','first.md')]);await manager.run({action:'request',text:'Also add a second document',userInput:true});
 const pending=manager.status().review;
 await manager.run({action:'request',text:'Automatic keep going: old task',userInput:false});
 assert.deepEqual(manager.status().review,pending);
 await manager.run({action:'request',text:'Actually add a third document too',userInput:true});
 assert.notEqual(manager.status().review.request_id,pending.request_id);
 await assert.rejects(manager.run({action:'reconcile',request_id:pending.request_id,decision:'continue',summary:'Old queued review'}),/Stale/);
});
test('a copied Markdown roadmap is preserved and imported checkboxes require real verification',async()=>{
 const {work,stateFile}=fixture();mkdirSync(join(work,'.agentbox/plan/tasks'),{recursive:true});
 const original='# Roadmap\n\n- [x] [001: Existing answer](tasks/001.md)\n';writeFileSync(join(work,'.agentbox/plan/ROADMAP.md'),original);writeFileSync(join(work,'.agentbox/plan/INTENT.md'),'# Intent\nReturn 42');writeFileSync(join(work,'.agentbox/plan/tasks/001.md'),'# Existing answer\nStatus: verified');
 writeFileSync(join(work,'answer.mjs'),'export const answer=0;');writeFileSync(join(work,'answer.test.mjs'),"import {test} from 'node:test';import assert from 'node:assert/strict';import {answer} from './answer.mjs';test('answer',()=>assert.equal(answer,42));");
 const manager=createWorkflow({work,stateFile,requireRoadmap:true,runCheck:(argv,signal)=>runProcess(argv[0],argv.slice(1),work,{signal})});
 assert.equal(manager.status().review.reason,'import_existing_plan');await manager.run({action:'request',text:'Continue this project',userInput:true});assert.equal(readFileSync(join(work,'.agentbox/plan/ROADMAP.md'),'utf8'),original);
 await assert.rejects(reconcile(manager,{decision:'continue'}),/Import/);
 await reconcile(manager,{decision:'import',intent:'Return 42',tasks:[{title:'Existing answer',kind:'code',files:['answer.mjs','answer.test.mjs'],test_files:['answer.test.mjs'],done_when:'42',checks:[{argv:[process.execPath,'--test','answer.test.mjs']}]}]});
 assert.equal(manager.status().tasks[0].status,'pending');await assert.rejects(manager.run({action:'verify'}),/Verification failed/);
 writeFileSync(join(work,'answer.mjs'),'export const answer=42;');await manager.run({action:'verify'});assert.equal(manager.status().phase,'complete');
});
test('unprepared roadmaps can be reconciled before creating task specs',async()=>{
 const {manager}=fixture();await manager.run({action:'roadmap',intent:'One doc',items:['First']});
 await manager.run({action:'request',text:'Also make a second doc',userInput:true});await reconcile(manager,{decision:'update',intent:'Two docs',items:['First','Second']});
 assert.equal(manager.status().phase,'prepare');assert.equal(manager.status().roadmap.length,2);
 await manager.run({action:'prepare',intent:'Two docs',tasks:[spec('First','first.md'),spec('Second','second.md')]});assert.equal(manager.status().active,'001');
});

test('a new user request interrupts obsolete verification and is retained instead of rejected as busy',async()=>{
 const {work,stateFile}=fixture();let started,checksStarted=new Promise(resolve=>{started=resolve;});let published=false;
 const manager=createWorkflow({work,stateFile,requireRoadmap:true,runCheck:async(_argv,signal)=>{started();await new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>reject(Error('cancelled obsolete check')),{once:true});});},publish:async()=>{published=true;return {mode:'local_only'};}});
 await prepare(manager,[spec('First','first.md')]);writeFileSync(join(work,'first.md'),'First');
 const verify=manager.run({action:'verify'});const rejected=assert.rejects(verify,/cancelled/);await checksStarted;
 await manager.run({action:'request',text:'Stop the old scope and add new behavior',userInput:true});await rejected;
 assert.equal(published,false);assert.equal(manager.status().needsReview,true);assert.match(manager.status().review.request,/new behavior/);assert.equal(manager.status().tasks[0].status,'pending');
});

test('review IDs are short monotonic tokens that local models can copy without dropping UUID characters',async()=>{
 const {manager}=fixture();await prepare(manager,[spec('First','first.md')]);
 await manager.run({action:'request',text:'Continue',userInput:true});const first=manager.status().review.request_id;assert.match(first,/^r\d+$/);
 await manager.run({action:'request',text:'Add another requirement',userInput:true});const next=manager.status().review.request_id;assert.equal(Number(next.slice(1)),Number(first.slice(1))+1);
 await assert.rejects(manager.run({action:'reconcile',request_id:first,decision:'continue',summary:'Old input'}),e=>/Stale/.test(e.message)&&e.message.includes('Current request_id is '+next));
 assert.equal(manager.status().needsReview,true,'stale input must not reconcile a newer user request');
});

test('continuation accepts empty optional arrays without interpreting them as a specification change',async()=>{
 const {manager}=fixture();await prepare(manager,[spec('First','first.md')]);
 await manager.run({action:'request',text:'Continue unchanged',userInput:true});
 await reconcile(manager,{decision:'continue',items:[],tasks:[],updates:[]});
 assert.equal(manager.status().needsReview,false);assert.equal(manager.status().tasks[0].title,'First');
});

test('verified scope blocker permits one active-task revision without rewriting completed or other pending history',async()=>{
 const {manager,work,make}=fixture();await prepare(manager,[spec('First','first.md'),spec('Second','second.md'),spec('Third','third.md')]);
 writeFileSync(join(work,'first.md'),'First');await manager.run({action:'verify'});
 writeFileSync(join(work,'second.md'),'Second');writeFileSync(join(work,'scratch.txt'),'owned fixture scratch');
 await assert.rejects(manager.run({action:'verify'}),/Changes outside/);
 const before=manager.status().tasks;assert.match(manager.status().executionProgress.blocker,/scratch.txt/);
 const fresh=make();await reconcile(fresh,{decision:'continue'});assert.match(fresh.status().executionProgress.blocker,/scratch.txt/);
 await fresh.run({action:'task_revise',task:{...spec('Second','second.md'),files:['second.md','scratch.txt']}});
 assert.deepEqual(fresh.status().tasks[0],before[0]);assert.deepEqual(fresh.status().tasks[2],before[2]);assert.equal(fresh.status().active,'002');assert.equal(fresh.status().executionProgress.blocker,null);
 await fresh.run({action:'verify'});assert.equal(fresh.status().active,'003');
});
test('invalid blocked-task revisions are bounded and cannot erase changes or bypass review',async()=>{
 const {manager,work,make}=fixture();await prepare(manager,[spec('First','first.md')]);writeFileSync(join(work,'first.md'),'First');writeFileSync(join(work,'scratch.txt'),'scratch');
 await assert.rejects(manager.run({action:'verify'}),/Changes outside/);
 for(let i=0;i<3;i++)await assert.rejects(manager.run({action:'task_revise',task:spec('Replacement','other.md')}),/orphan/);
 const fresh=make();await assert.rejects(fresh.run({action:'task_revise',task:spec('First','first.md')}),/No verified/);await reconcile(fresh,{decision:'continue'});
 await assert.rejects(fresh.run({action:'task_revise',task:spec('First','first.md')}),/allowance exhausted/);assert.equal(fresh.status().tasks[0].title,'First');assert.equal(fresh.status().active,'001');
});


test('explicit reviewed task update repairs an exhausted specification blocker without refreshing budgets',async()=>{
 const {manager,work,make}=fixture();await prepare(manager,[spec('First','first.md'),spec('Second','second.md')]);
 writeFileSync(join(work,'first.md'),'First');writeFileSync(join(work,'scratch.txt'),'scratch');
 await assert.rejects(manager.run({action:'verify'}),/Changes outside/);
 for(let i=0;i<3;i++)await assert.rejects(manager.run({action:'task_revise',task:spec('Replacement','other.md')}),/orphan/);
 const prior=manager.status().executionProgress;
 await manager.run({action:'request',userInput:true,text:'Repair the scope of First and preserve the rest.'});
 await reconcile(manager,{decision:'update',intent:'Repair scope',updates:[{id:'001',...spec('First','first.md'),files:['first.md','scratch.txt']}]});
 assert.equal(manager.status().executionProgress.blocker,null);
 assert.equal(manager.status().executionProgress.revisionAttempts,3);
 assert.equal(manager.status().executionProgress.calls,prior.calls);
 await manager.run({action:'progress',discovery:false});assert.equal(manager.status().executionProgress.revisionAttempts,3,'scope expansion must not simulate implementation');
 const fresh=make();await reconcile(fresh,{decision:'continue'});assert.equal(fresh.status().executionProgress.blocker,null);
 await fresh.run({action:'verify'});assert.equal(fresh.status().active,'002');
});

test('reconciliation rejects an existing task passed as a new addition instead of adopting a new baseline',async()=>{
 const {manager,work}=fixture();await prepare(manager,[spec('First','first.md')]);writeFileSync(join(work,'first.md'),'in progress');
 await manager.run({action:'request',text:'Repair the existing first task',userInput:true});
 await assert.rejects(reconcile(manager,{decision:'update',intent:'Repair first',tasks:[{...spec('First','first.md'),id:'001'}]}),/updates/);
 assert.equal(manager.status().tasks.length,1);assert.equal(manager.status().needsReview,true);
});


test('continue accepts an identical roadmap echo but rejects actual roadmap or task changes',async()=>{
 const {manager}=fixture();await prepare(manager,[spec('First','first.md')]);
 await manager.run({action:'request',text:'Resume unchanged work',userInput:true});
 await assert.rejects(reconcile(manager,{decision:'continue',items:['Different']}),/Use decision update/);
 await assert.rejects(reconcile(manager,{decision:'continue',tasks:[spec('Different','first.md')]}),/Use decision update/);
 await reconcile(manager,{decision:'continue',items:['First']});
 assert.equal(manager.status().needsReview,false);assert.equal(manager.status().roadmap[0].title,'First');assert.equal(manager.status().tasks.length,1);
});


test('continue tolerates exact task echoes without applying or losing any specification fields',async()=>{
 const {manager,stateFile}=fixture();await prepare(manager,[spec('First','first.md')]);
 await manager.run({action:'request',text:'Resume current work unchanged',userInput:true});
 const before=JSON.parse(readFileSync(stateFile,'utf8')).tasks;
 await assert.rejects(reconcile(manager,{decision:'continue',tasks:[{...spec('First','first.md'),files:['different.md']}]}),/Use decision update/);
 await assert.rejects(reconcile(manager,{decision:'continue',updates:[{id:'001',...spec('First','first.md'),done_when:'Weaker claim'}]}),/Use decision update/);
 await reconcile(manager,{decision:'continue',tasks:[spec('First','first.md')],updates:[{id:'001',...spec('First','first.md')}],items:['First']});
 assert.deepEqual(JSON.parse(readFileSync(stateFile,'utf8')).tasks,before);
});

test('an id-free duplicate unfinished task cannot receive a new baseline through additions',async()=>{
 const {manager,stateFile}=fixture();await prepare(manager,[spec('First','first.md')]);
 await manager.run({action:'request',text:'Repair existing First',userInput:true});
 const before=JSON.parse(readFileSync(stateFile,'utf8')).tasks;
 await assert.rejects(reconcile(manager,{decision:'update',intent:'Repair existing First',tasks:[spec('First','first.md')]}),/already exists.*updates/);
 assert.deepEqual(JSON.parse(readFileSync(stateFile,'utf8')).tasks,before);
});
