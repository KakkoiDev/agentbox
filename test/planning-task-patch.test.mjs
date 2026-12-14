import {test} from 'node:test';
import assert from 'node:assert/strict';
import {writeFileSync,readFileSync,mkdirSync,rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {tempDir} from './temp-dir.mjs';
import {createWorkflow} from '../lib/workflow.mjs';
import {runProcess} from '../lib/workflow-git.mjs';
import {installPlanning} from '../extensions/planning/planning.mjs';
import {serveDelegation} from '../lib/delegation.mjs';

async function fixture(){
 const work=tempDir('ab-targeted-repair-'),host=tempDir('ab-targeted-host-'),stateFile=join(host,'state.json');
 let checksRun=0;const make=()=>createWorkflow({work,stateFile,requireRoadmap:true,runCheck:(argv,signal)=>{checksRun++;return runProcess(argv[0],argv.slice(1),work,{signal});}});
 const manager=make();
 writeFileSync(join(work,'answer.txt'),'INITIAL');
 writeFileSync(join(work,'answer.test.mjs'),"import {test} from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';test('exact answer',()=>assert.equal(readFileSync('answer.txt','utf8'),'READY'));\n");
 await manager.run({action:'roadmap',intent:'Exact answer',items:['Answer','Later']});
 await manager.run({action:'prepare',intent:'Exact answer',tasks:[{title:'Answer',kind:'code',files:['answer.txt','answer.test.mjs'],test_files:['answer.test.mjs'],done_when:'Exact READY bytes',checks:[{argv:[process.execPath,'--test','answer.test.mjs']}]},{title:'Later',kind:'docs',files:['later.md'],done_when:'Later',checks:[{argv:['true']}]}]});
 writeFileSync(join(work,'answer.txt'),'WRONG');
 writeFileSync(join(work,'scratch.txt'),'preserve this existing change');
 for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
 await assert.rejects(manager.run({action:'red'}),/Changes outside/);
 for(let i=0;i<3;i++)await assert.rejects(manager.run({action:'task_revise',task:{}}));
 return {work,stateFile,manager,make,checksRun:()=>checksRun};
}

test('targeted scope repair survives exhausted full revisions and requires real red/edit/green',async()=>{
 const {work,stateFile,manager,make}=await fixture();
 const before=JSON.parse(readFileSync(stateFile,'utf8'));
 await manager.run({action:'task_context'});await manager.run({action:'task_context'});
 const result=await manager.run({action:'task_patch',include_files:['scratch.txt'],test_files:['answer.test.mjs']});
 assert.equal(result.executionProgress.revisionAttempts,3);
 assert.equal(result.executionProgress.patchAttempts,1);
 assert.equal(result.executionProgress.calls,8);
 assert.equal(result.executionProgress.contextReads,2);
 assert.ok(result.context.files.some(f=>f.path==='answer.txt'&&f.content==='WRONG'),'repair supplies bounded current source even after old snapshots were consumed');
 const after=JSON.parse(readFileSync(stateFile,'utf8'));
 assert.deepEqual(after.tasks[0].baseline,before.tasks[0].baseline);
 assert.deepEqual(after.tasks[1],before.tasks[1]);
 assert.equal(after.tasks[0].done_when,before.tasks[0].done_when);
 assert.deepEqual(after.tasks[0].checks,before.tasks[0].checks);
 assert.equal(after.tasks[0].status,'pending');
 const resumed=make();await resumed.run({action:'reconcile',request_id:resumed.status().review.request_id,decision:'continue',summary:'Resume repaired task'});
 assert.equal(resumed.status().executionProgress.patchAttempts,1);
 await assert.rejects(resumed.run({action:'verify'}),/red/i);
 await resumed.run({action:'red'});
 writeFileSync(join(work,'answer.txt'),'READY');
 await resumed.run({action:'verify'});
 assert.equal(resumed.status().active,'002');
 assert.equal(readFileSync(join(work,'scratch.txt'),'utf8'),'preserve this existing change');
});

test('targeted repair attempts are bounded across restart and cannot bypass request review',async()=>{
 const {manager,make}=await fixture();
 for(let i=0;i<3;i++)await assert.rejects(manager.run({action:'task_patch',include_files:['../escape'],test_files:[]}),/project-relative/);
 const resumed=make();
 await assert.rejects(resumed.run({action:'task_patch',include_files:['scratch.txt'],test_files:['answer.test.mjs']}),/No verified/);
 await resumed.run({action:'reconcile',request_id:resumed.status().review.request_id,decision:'continue',summary:'Same request'});
 await assert.rejects(resumed.run({action:'task_patch',include_files:['scratch.txt'],test_files:['answer.test.mjs']}),/allowance exhausted/);
 assert.equal(resumed.status().executionProgress.blocker,manager.status().executionProgress.blocker);
});

test('large removed-tree drift exposes its total and directory scope instead of a misleading clipped file list',async()=>{
 const work=tempDir('ab-removed-tree-'),host=tempDir('ab-removed-host-');
 mkdirSync(join(work,'nav'));for(let i=0;i<75;i++)writeFileSync(join(work,'nav',`old-${i}.txt`),'old');
 const manager=createWorkflow({work,stateFile:join(host,'state.json'),requireRoadmap:true,runCheck:async()=>({code:0,out:'',err:''})});
 await manager.run({action:'roadmap',intent:'Document',items:['Document']});
 await manager.run({action:'prepare',intent:'Document',tasks:[{title:'Document',kind:'docs',files:['README.md'],done_when:'Document',checks:[{argv:['true']}]}]});
 writeFileSync(join(work,'README.md'),'Current work');rmSync(join(work,'nav'),{recursive:true});
 await assert.rejects(manager.run({action:'verify'}),/Changes outside/);
 const {context}=await manager.run({action:'task_context'});
 assert.equal(context.drift.length,60);assert.equal(context.drift_total,75);
 assert.deepEqual(context.scope_suggestions,[{include:'nav/',paths:75,changes:['removed']}]);
 await assert.rejects(manager.run({action:'task_patch',include_files:Array.from({length:31},(_,i)=>`nav/old-${i}.txt`),test_files:[]}),/1–30.*trailing-slash directory/);
 const patched=await manager.run({action:'task_patch',include_files:['nav/'],test_files:[]});
 assert.equal(patched.context.drift_total,0);assert.equal(patched.executionProgress.patchAttempts,2);
 await manager.run({action:'verify'});assert.equal(manager.status().active,null);
});

test('useful scope reductions survive legacy spent counters without erasing failed attempts or adopting unrelated paths',async()=>{
 const work=tempDir('ab-repair-progress-'),host=tempDir('ab-repair-progress-host-'),stateFile=join(host,'state.json');
 const make=()=>createWorkflow({work,stateFile,requireRoadmap:true,runCheck:async()=>({code:0,out:'',err:''})});
 let manager=make();
 await manager.run({action:'roadmap',intent:'Document',items:['Document']});
 await manager.run({action:'prepare',intent:'Document',tasks:[{title:'Document',kind:'docs',files:['README.md'],done_when:'Document',checks:[{argv:['true']}]}]});
 writeFileSync(join(work,'README.md'),'Actual artifact');
 for(const name of ['one','two','three','four'])writeFileSync(join(work,name+'.txt'),'retain');
 await assert.rejects(manager.run({action:'verify'}),/Changes outside/);
 const old=JSON.parse(readFileSync(stateFile,'utf8'));old.executionProgress.patchAttempts=3;delete old.executionProgress.patchFailureVersion;delete old.executionProgress.patchFailures;writeFileSync(stateFile,JSON.stringify(old));
 manager=make();await manager.run({action:'reconcile',request_id:manager.status().review.request_id,decision:'continue',summary:'Same work'});
 const baseline=JSON.parse(readFileSync(stateFile,'utf8')).tasks[0].baseline;
 await assert.rejects(manager.run({action:'task_patch',include_files:['unrelated.txt'],test_files:[]}),/must reduce actual/);
 assert.equal(manager.status().executionProgress.patchFailures,1);
 assert.ok(!manager.status().tasks[0].files.includes('unrelated.txt'));
 for(const name of ['one','two','three','four']){
  const result=await manager.run({action:'task_patch',include_files:[name+'.txt'],test_files:[]});
  assert.equal(result.executionProgress.patchFailures,1,'useful repairs must not erase or increase the failure count');
  if(name!=='four')await assert.rejects(manager.run({action:'verify'}),/Changes outside/);
 }
 assert.equal(manager.status().executionProgress.patchAttempts,8,'legacy attempt audit is retained, including the rejected unrelated path');
 assert.deepEqual(JSON.parse(readFileSync(stateFile,'utf8')).tasks[0].baseline,baseline);
 await manager.run({action:'verify'});assert.equal(manager.status().active,null);
});

test('exhausted full revisions advertise the small repair tool and return implementation context',async()=>{
 const {manager,work}=await fixture(),hooks={},tools=[];let active=['read','edit','write','plan'];
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t),getActiveTools:()=>active,setActiveTools:n=>active=n},{cwd:work,env:{AGENTBOX_PLAN_SOCKET:'fixture'},ask:async req=>{try{return {ok:true,result:await manager.run(req)}}catch(e){return {ok:false,error:e.message}}}});
 await hooks.before_agent_start({systemPrompt:''});
 const payload=await hooks.before_provider_request({payload:{tools:active.map(name=>({type:'function',function:{name}}))}});
 assert.ok(payload.tools.some(t=>t.function.name==='task_patch'));
 assert.ok(!payload.tools.some(t=>t.function.name==='task_replan'));
 const patch=tools.find(t=>t.name==='task_patch');
 const result=await patch.execute('p',{include_files:['scratch.txt'],test_files:['answer.test.mjs']});
 assert.equal(result.isError,undefined);assert.match(result.content[0].text,/CURRENT SCOPED SOURCE/);
 assert.match(result.content[0].text,/WRONG/);
 assert.equal(manager.status().executionProgress.contextReads,0,'mutation response does not reopen discovery or consume general snapshots');
});

test('real Pi repairs scope, receives rejected-red diagnostics and executes red/edit/green',{skip:spawnSync('which',['pi']).status!==0,timeout:20000},async()=>{
 const {manager,work,checksRun}=await fixture(),root=tempDir('ab-patch-provider-'),agent=join(root,'pi');mkdirSync(agent);
 const extension=join(root,'extension.ts');
 writeFileSync(extension,`export {default} from ${JSON.stringify(new URL('../extensions/planning/index.ts',import.meta.url).pathname)};`);
 let count=0,broker,server;const advertised=[],checkActions=[];
 const originalTest=readFileSync(join(work,'answer.test.mjs'),'utf8'),syntaxDefect='\n// task scope words in source are not a specification blocker\nconst ROOT = Path.resolve()..parent.parent;\n';
 const steps=[{name:'plan',args:{action:'reconcile',decision:'continue',summary:'Resume unchanged task',intent:'Accidental paraphrase',tasks:[{title:'Wrong title',kind:'code',done_when:'Different acceptance',files:['lost.py'],checks:[{argv:['false']}]}]}},{name:'task_patch',args:{include_files:['scratch.txt'],test_files:['answer.test.mjs']}},{name:'write',args:{path:'answer.test.mjs',content:originalTest+syntaxDefect}},{name:'task_check',args:{action:'red'}},{name:'edit',args:{path:'answer.test.mjs',oldText:syntaxDefect,newText:'\n'}},{name:'task_check',args:{action:'red'}},{name:'task_check',args:{action:'red'}},{name:'edit',args:{path:'answer.txt',oldText:'WRONG',newText:'READY'}},{name:'task_check',args:{action:'verify'}}];
 try{
  broker=await serveDelegation(manager,join(root,'plan.sock'));
  server=createServer(async(req,res)=>{
   let body='';for await(const part of req)body+=part;const payload=JSON.parse(body);advertised.push(payload.tools.map(t=>t.function.name));checkActions.push(payload.tools.find(t=>t.function.name==='task_check')?.function.parameters.properties.action.enum);
   if(count===1){assert.match(JSON.stringify(payload.messages),/Ignored extra fields: intent, tasks/);const system=payload.messages.find(m=>['system','developer'].includes(m.role)).content;const current=JSON.parse(system.slice(system.lastIndexOf('Current workflow: ')+'Current workflow: '.length));assert.equal(current.needsReview,false,'real Pi must not retain the initial pending-review system state');}
   if(count===4){assert.ok(!advertised.at(-1).includes('task_check'),'syntax repair requires editing before another check');assert.match(JSON.stringify(payload.messages),/SyntaxError: Unexpected token/,'actual diagnostic must reach the next provider request');assert.match(JSON.stringify(payload.messages),/answer\.test\.mjs/);assert.equal(manager.status().executionProgress.blocker,null);assert.equal(manager.status().tasks[0].red,null,'syntax failure cannot record red');assert.ok(advertised.at(-1).includes('edit'));}
   const step=steps[count++];if(step?.name==='plan')step.args.request_id=manager.status().review.request_id;
   const batch=step?[{index:0,id:'call'+count,type:'function',function:{name:step.name,arguments:JSON.stringify(step.args)}}]:[];
   if(count===4||count===6)batch.push({...batch[0],index:1,id:'duplicate-red'});
   const delta=step?{role:'assistant',tool_calls:batch}:{role:'assistant',content:'Active answer verified; later task is outside this fixture.'};
   const chunk=(delta,finish_reason)=>JSON.stringify({id:'chat'+count,object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta,finish_reason}]});
   res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: '+chunk(delta,null)+'\n\ndata: '+chunk({},step?'tool_calls':'stop')+'\n\ndata: [DONE]\n\n');
  });await new Promise(r=>server.listen(0,'127.0.0.1',r));
  writeFileSync(join(agent,'models.json'),JSON.stringify({providers:{fixture:{baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',api:'openai-completions',apiKey:'fixture',models:[{id:'fixture',name:'Fixture',reasoning:false,input:['text'],contextWindow:32768,maxTokens:2048,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}}]}}}));
  const result=await runProcess('pi',['--model','fixture/fixture','-e',extension,'-p','Resume existing answer task.'],work,{timeout:12000,env:{...process.env,PI_CODING_AGENT_DIR:agent,AGENTBOX_PLAN_SOCKET:broker.socket}});
  assert.equal(result.code,0,result.out+'\n'+result.err);
  assert.ok(advertised[1].includes('task_patch'));assert.ok(!advertised[1].includes('task_replan'));
  assert.ok(advertised[2].includes('task_check'));assert.ok(advertised[3].includes('task_check'));assert.ok(advertised[5].includes('task_check'));assert.ok(!advertised[6].includes('task_check'),'recorded red must require an edit');assert.ok(advertised[7].includes('edit'));assert.ok(!advertised[7].includes('task_check'));assert.ok(advertised[8].includes('task_check'));
  assert.deepEqual(checkActions[3],['red']);assert.deepEqual(checkActions[8],['verify'],'current-test red selects verification after the source edit');
  assert.equal(checksRun(),3,'parallel rejected and accepted reds coalesce; stale red is blocked; syntax, behavior red and green execute once each');
  assert.doesNotMatch(result.out+result.err,/A plan operation is already running/);
  assert.equal(manager.status().tasks[0].status,'done',result.out);assert.equal(manager.status().active,'002');
  assert.match(readFileSync(join(work,'.agentbox/plan/tasks/001.md'),'utf8'),/Exit 1; tests 1[\s\S]*Exit 0; tests 1/);
  assert.equal(readFileSync(join(work,'scratch.txt'),'utf8'),'preserve this existing change');
 }finally{await broker?.close();if(server)await new Promise(r=>server.close(r));}
});


test('observed red exposes only edits until an actual scoped artifact changes',async()=>{
 const {manager,work}=await fixture(),hooks={},tools=[];let active=['read','edit','write','plan'];
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t),getActiveTools:()=>active,setActiveTools:n=>active=n},{cwd:work,env:{AGENTBOX_PLAN_SOCKET:'fixture'},ask:async req=>{try{return {ok:true,result:await manager.run(req)}}catch(e){return {ok:false,error:e.message}}}});
 await hooks.before_agent_start({systemPrompt:''});
 await tools.find(t=>t.name==='task_patch').execute('p',{include_files:['scratch.txt'],test_files:['answer.test.mjs']});
 await tools.find(t=>t.name==='task_check').execute('r',{action:'red'});
 assert.equal(manager.status().tasks[0].red.awaitingEdit,true);
 const visible=async()=>{const p=await hooks.before_provider_request({payload:{tools:active.map(name=>({type:'function',function:{name}}))}});return p.tools.map(t=>t.function.name);};
 assert.ok(!(await visible()).includes('task_check'));assert.ok((await visible()).includes('edit'));
 assert.equal((await hooks.tool_call({toolName:'task_check',input:{action:'red'}})).block,true);
 await manager.run({action:'status'});await manager.run({action:'progress',discovery:false});
 assert.equal(manager.status().tasks[0].red.awaitingEdit,true,'polling cannot unlock repeated checks');
 writeFileSync(join(work,'answer.txt'),'READY');await hooks.tool_result({toolName:'edit',content:[]});
 assert.equal(manager.status().tasks[0].red.awaitingEdit,false);assert.ok((await visible()).includes('task_check'));
 await tools.find(t=>t.name==='task_check').execute('v',{action:'verify'});assert.equal(manager.status().active,'002');
});

test('continue discards contradictory model spec fields without changing task history or budgets',async()=>{
 const {manager,stateFile}=await fixture(),hooks={},tools=[];
 await manager.run({action:'request',text:'continue',userInput:true});
 const before=JSON.parse(readFileSync(stateFile,'utf8'));
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t)},{env:{AGENTBOX_PLAN_SOCKET:'fixture'},ask:async req=>{try{return {ok:true,result:await manager.run(req)}}catch(e){return {ok:false,error:e.message}}}});
 await hooks.before_agent_start({systemPrompt:''});
 const response=await tools.find(t=>t.name==='plan').execute('resume',{action:'reconcile',request_id:manager.status().review.request_id,decision:'continue',summary:'Resume original work',intent:'unrelated',tasks:[{title:'Replacement',checks:[],files:['new.py']}],updates:[{id:'001',files:[]}]});
 assert.ok(!response.isError,response.content[0].text);assert.match(response.content[0].text,/Ignored extra fields/);
 const after=JSON.parse(readFileSync(stateFile,'utf8'));assert.deepEqual(after.tasks,before.tasks);assert.equal(after.intent,before.intent);assert.deepEqual(after.roadmap,before.roadmap);assert.equal(after.executionProgress.calls,before.executionProgress.calls);assert.equal(after.executionProgress.revisionAttempts,3);assert.equal(manager.status().needsReview,false);
});

test('syntax repair state survives restart and polling, delivers current source, and unlocks on a real edit',async()=>{
 const {manager,work,make}=await fixture();
 await manager.run({action:'task_patch',include_files:['scratch.txt'],test_files:['answer.test.mjs']});
 const original=readFileSync(join(work,'answer.test.mjs'),'utf8');writeFileSync(join(work,'answer.test.mjs'),original+'\nconst bad = value..parent;\n');
 await assert.rejects(manager.run({action:'red'}),e=>/SyntaxError/.test(e.message)&&/CURRENT SOURCE TO REPAIR/.test(e.message)&&/value\.\.parent/.test(e.message));
 assert.equal(manager.status().executionProgress.checkRepair,true);assert.equal(manager.status().tasks[0].red,null);
 const resumed=make();const review=await resumed.run({action:'reconcile',request_id:resumed.status().review.request_id,decision:'continue',summary:'Resume syntax repair'});assert.ok(review.context.files.some(f=>f.content?.includes('value..parent')),'restart must supply actual repair source without reopening discovery');
 await resumed.run({action:'progress',discovery:false});assert.equal(resumed.status().executionProgress.checkRepair,true);assert.match(resumed.status().nextAction,/source\/test failure/);
 writeFileSync(join(work,'answer.test.mjs'),original);await resumed.run({action:'progress',discovery:false});assert.equal(resumed.status().executionProgress.checkRepair,false);
 await resumed.run({action:'red'});assert.equal(resumed.status().tasks[0].red.awaitingEdit,true);
 writeFileSync(join(work,'answer.txt'),'READY');await resumed.run({action:'verify'});assert.equal(resumed.status().tasks[0].status,'done');
});

test('a source-first edit automatically records existing red before changing the behavior',async()=>{
 const {manager,work,checksRun}=await fixture(),hooks={},tools=[];let active=['edit','write','read','plan'];
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t),getActiveTools:()=>active,setActiveTools:n=>active=n},{cwd:work,env:{AGENTBOX_PLAN_SOCKET:'fixture'},ask:async req=>{try{return {ok:true,result:await manager.run(req)}}catch(e){return {ok:false,error:e.message}}}});
 await hooks.before_agent_start({systemPrompt:''});await tools.find(t=>t.name==='task_patch').execute('p',{include_files:['scratch.txt'],test_files:['answer.test.mjs']});
 // The earlier scope-blocked attempt still names these same test bytes; change
 // a comment to represent new current tests without changing the assertion.
 const testPath=join(work,'answer.test.mjs');writeFileSync(testPath,readFileSync(testPath,'utf8')+'\n// clarified behavior\n');await hooks.tool_result({toolName:'write',content:[]});
 const gate=await hooks.tool_call({toolName:'edit',input:{path:'answer.txt',oldText:'WRONG',newText:'READY'}});
 assert.equal(gate,undefined);assert.equal(checksRun(),1);assert.equal(readFileSync(join(work,'answer.txt'),'utf8'),'WRONG','red precedes the implementation mutation');assert.equal(manager.status().tasks[0].red.current,true);
 writeFileSync(join(work,'answer.txt'),'READY');await hooks.tool_result({toolName:'edit',content:[]});
 const result=await tools.find(t=>t.name==='task_check').execute('green',{action:'verify'});assert.ok(!result.isError,result.content[0].text);assert.equal(checksRun(),2);assert.equal(manager.status().tasks[0].status,'done');
});

test('automatic red permits a collection stub repair and rechecks before the next implementation edit',async()=>{
 const {manager,work,checksRun}=await fixture(),hooks={},tools=[];
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t)},{cwd:work,env:{AGENTBOX_PLAN_SOCKET:'fixture'},ask:async req=>{try{return {ok:true,result:await manager.run(req)}}catch(e){return {ok:false,error:e.message}}}});
 await hooks.before_agent_start({systemPrompt:''});await tools.find(t=>t.name==='task_patch').execute('p',{include_files:['scratch.txt','implementation.mjs'],test_files:['answer.test.mjs']});
 writeFileSync(join(work,'answer.test.mjs'),"import {test} from 'node:test';import assert from 'node:assert/strict';import {answer} from './implementation.mjs';test('answer behavior',()=>assert.equal(answer,42));\n");
 writeFileSync(join(work,'implementation.mjs'),'export const answer=;');await hooks.tool_result({toolName:'write',content:[]});
 const edit={toolName:'edit',input:{path:'implementation.mjs',oldText:'answer=;',newText:'answer=0;'}};
 assert.equal((await hooks.tool_call(edit)).block,true);assert.equal(manager.status().tasks[0].red,null);assert.equal(manager.status().tasks[0].redAttempted,true);
 assert.equal(await hooks.tool_call(edit),undefined,'the observed syntax failure permits its stub repair');writeFileSync(join(work,'implementation.mjs'),'export const answer=0;');await hooks.tool_result({toolName:'edit',content:[]});
 assert.equal(manager.status().tasks[0].redAttempted,false,'changed sources invalidate the prerequisite attempt fingerprint');
 assert.equal(await hooks.tool_call({toolName:'edit',input:{path:'implementation.mjs',oldText:'answer=0',newText:'answer=42'}}),undefined);assert.equal(checksRun(),2);assert.equal(manager.status().tasks[0].red.current,true);
 writeFileSync(join(work,'implementation.mjs'),'export const answer=42;');await hooks.tool_result({toolName:'edit',content:[]});const verified=await tools.find(t=>t.name==='task_check').execute('v',{action:'verify'});assert.ok(!verified.isError,verified.content[0].text);assert.equal(checksRun(),3);
});

test('local import failures pause red and verify until source is repaired',async()=>{
 for(const action of ['red','verify'])for(const diagnostic of ["ImportError: cannot import name 'read_file' from 'app.logic'","ModuleNotFoundError: No module named 'app.logic.filesystem'"]){
  const {manager,work,make,stateFile}=await fixture();await manager.run({action:'task_patch',include_files:['scratch.txt','app/logic/filesystem.py'],test_files:['answer.test.mjs']});
  if(action==='verify')await manager.run({action:'red'});
  const broken=make();await broken.run({action:'reconcile',request_id:broken.status().review.request_id,decision:'continue',summary:'Resume same checks'});
  // Keep the actual prior red/test snapshots but reproduce the Python import
  // failure from Nav with a deterministic command result.
  writeFileSync(join(work,'answer.txt'),'STILL WRONG');await broken.run({action:'progress',discovery:false});
  const imported=createWorkflow({work,stateFile,requireRoadmap:true,runCheck:async()=>({code:2,out:'collected 6 items / 1 error',err:diagnostic})});
  await imported.run({action:'reconcile',request_id:imported.status().review.request_id,decision:'continue',summary:'Same task, repair local import'});
  await assert.rejects(imported.run({action}),/CURRENT SOURCE TO REPAIR/);assert.equal(imported.status().executionProgress.checkRepair,true,action);assert.equal(imported.status().executionProgress.blocker,null);
  const hooks={},tools=[];let active=['read','bash','edit','write','plan'];installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t),getActiveTools:()=>active,setActiveTools:n=>active=n},{cwd:work,env:{AGENTBOX_PLAN_SOCKET:'fixture'},ask:async req=>{try{return {ok:true,result:await imported.run(req)}}catch(e){return {ok:false,error:e.message}}}});
  await hooks.before_agent_start({systemPrompt:''});const payload=await hooks.before_provider_request({payload:{tools:active.map(name=>({type:'function',function:{name}}))}});assert.ok(payload.tools.some(t=>t.function.name==='edit'));assert.ok(!payload.tools.some(t=>t.function.name==='task_check'));
  assert.ok(!payload.tools.some(t=>['read','bash'].includes(t.function.name)), 'source repair must close discovery even below eight calls');
  assert.equal((await hooks.tool_call({toolName:'task_check',input:{action:'red'}})).block,true);
 }
});

test('ordinary failing green pauses repeated checks until the implementation changes',async()=>{
 const {manager,work}=await fixture(),hooks={},tools=[];let active=['read','bash','edit','write','plan'];
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t),getActiveTools:()=>active,setActiveTools:n=>active=n},{cwd:work,env:{AGENTBOX_PLAN_SOCKET:'fixture'},ask:async req=>{try{return {ok:true,result:await manager.run(req)}}catch(e){return {ok:false,error:e.message}}}});
 await hooks.before_agent_start({systemPrompt:''});await tools.find(t=>t.name==='task_patch').execute('p',{include_files:['scratch.txt'],test_files:['answer.test.mjs']});await tools.find(t=>t.name==='task_check').execute('r',{action:'red'});
 writeFileSync(join(work,'answer.txt'),'ALMOST');await hooks.tool_result({toolName:'edit',content:[]});const failed=await tools.find(t=>t.name==='task_check').execute('bad-green',{action:'verify'});assert.equal(failed.isError,true);assert.equal(manager.status().executionProgress.checkRepair,true);assert.equal(manager.status().executionProgress.blocker,null);
 const next=await hooks.before_provider_request({payload:{tools:active.map(name=>({type:'function',function:{name}}))}});assert.ok(next.tools.some(t=>t.function.name==='edit'));assert.ok(!next.tools.some(t=>t.function.name==='task_check'));assert.equal((await hooks.tool_call({toolName:'task_check',input:{action:'red'}})).block,true);
 writeFileSync(join(work,'answer.txt'),'READY');await hooks.tool_result({toolName:'edit',content:[]});assert.equal(manager.status().executionProgress.checkRepair,false);const green=await tools.find(t=>t.name==='task_check').execute('green',{action:'verify'});assert.ok(!green.isError,green.content[0].text);assert.equal(manager.status().tasks[0].status,'done');
});
