import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,readFileSync,symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tempDir} from './temp-dir.mjs';
import {createWorkflow} from '../lib/workflow.mjs';
import {installPlanning} from '../extensions/planning/planning.mjs';
async function visible(hooks,active){const payload={tools:active.map(name=>({type:'function',function:{name}}))};return ((await hooks.before_provider_request({payload}))??payload).tools.map(t=>t.function.name);}

async function fixture({runCheck}={}){
 const work=tempDir('ab-bounded-loop-');
 // Keep private host state outside the project snapshot.
 const host=tempDir('ab-bounded-host-');
 const make=()=>createWorkflow({work,stateFile:join(host,'state.json'),requireRoadmap:true,runCheck:runCheck??(async()=>({code:1,out:'1 failed\nAssertionError: expected answer 42',err:''}))});
 const manager=make();
 mkdirSync(join(work,'validation'));writeFileSync(join(work,'validation','scenarios.py'),'# local format\nREQUIRED = ["id", "given", "when", "then"]\n');
 await manager.run({action:'roadmap',intent:'Implement the answer',items:['Answer']});
 await manager.run({action:'prepare',intent:'Implement the answer',tasks:[{title:'Answer',kind:'code',files:['answer.py','test_answer.py','missing.py','src/'],test_files:['test_answer.py'],done_when:'Answer equals 42',checks:[{argv:['pytest']}]}]});
 writeFileSync(join(work,'answer.py'),'def answer():\n    return 0\n');
 writeFileSync(join(work,'test_answer.py'),'from answer import answer\ndef test_answer():\n    assert answer() == 42\n');
 await manager.run({action:'progress',discovery:false});
 return {work,manager,make,stateFile:join(host,'state.json')};
}

test('varied discovery cannot run for hundreds of calls: bounded overview and blocked-task revision survive restart',async()=>{
 const {work,manager,make}=await fixture();
 writeFileSync(join(work,'scratch.py'),'# unrelated exploration artifact\n');
 const hooks={},tools=[];let active=['bash','read','write','edit','plan'],executed=0,aborts=0;
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t),getActiveTools:()=>active,setActiveTools:n=>active=n},{cwd:work,env:{AGENTBOX_PLAN_SOCKET:'fixture',AGENTBOX_CHECKPOINT_WORKERS:'0'},ask:async req=>{try{return {ok:true,result:await manager.run(req)};}catch(e){return {ok:false,error:e.message};}},bash:{name:'bash',description:'fixture',execute:async()=>{executed++;return {content:[{type:'text',text:'file contents'}]};}}});
 await hooks.before_agent_start({systemPrompt:''});
 const read=async n=>{
  const event={toolName:'bash',input:{command:`cat varied-${n}.py`}};
  const decision=await hooks.tool_call(event,{abort:()=>aborts++});
  if(!decision?.block){await tools.find(t=>t.name==='bash').execute('b',event.input);await hooks.tool_result({...event,content:[]});}
  return decision;
 };
 for(let i=0;i<8;i++)assert.equal(await read(i),undefined);
 assert.equal(executed,8);assert.ok(!(await visible(hooks,active)).includes('bash'));assert.ok(!(await visible(hooks,active)).includes('read'));
 const context=tools.find(t=>t.name==='task_context');
 const overview=await context.execute('c',{path:'test_answer.py'});await hooks.tool_result({toolName:'task_context'});
 const data=JSON.parse(overview.content[0].text);
 assert.ok(data.files.some(f=>f.path==='answer.py'&&f.content.includes('return 0')));
 assert.ok(data.files.some(f=>f.path==='missing.py'&&f.missing));
 await context.execute('c2',{path:'test_answer.py'});await hooks.tool_result({toolName:'task_context'});
 assert.ok(!(await visible(hooks,active)).includes('task_context'),'context cannot become another unbounded read tool');
 const check=tools.find(t=>t.name==='task_check');
 const blocked=await check.execute('check',{});assert.equal(blocked.isError,true);assert.match(blocked.content[0].text,/Specification repair required/);
 assert.ok((await visible(hooks,active)).includes('task_replan'));assert.ok(!(await visible(hooks,active)).includes('task_check'));
 const resumed=make();await resumed.run({action:'reconcile',request_id:resumed.status().review.request_id,decision:'continue',summary:'Same task; retain blocked specification.'});
 assert.match(resumed.status().executionProgress.blocker,/scratch.py/);assert.equal(resumed.status().executionProgress.contextReads,2);
 const original=manager.status().tasks[0];
 const revised=await tools.find(t=>t.name==='task_replan').execute('rev',{task:{...original,files:[...original.files,'scratch.py']}});
 assert.equal(revised.isError,undefined);assert.equal(manager.status().executionProgress.calls,8,'scope expansion cannot manufacture discovery progress');
 assert.equal(manager.status().executionProgress.revisionAttempts,1);assert.ok((await visible(hooks,active)).includes('task_check'));
 // Replay the shape of the live 747-call loop; none may execute after exhaustion.
 for(let i=8;i<150;i++){const stopped=await read(i);assert.equal(stopped.block,true);if(i>=13)assert.equal(stopped.terminate,true);}
 assert.equal(executed,8);assert.equal(aborts,0);assert.equal(manager.status().active,'001');
 const settled=await hooks.agent_before_settle({outcome:'completed',entries:[]});assert.equal(settled.continue,false);
 // An actual scoped edit restores context, but must reach a declared check before general discovery reopens.
 writeFileSync(join(work,'answer.py'),'def answer():\n    return 42\n');await manager.run({action:'progress',discovery:false});
 assert.equal(manager.status().executionProgress.replans,0);assert.equal(manager.status().executionProgress.contextReads,0);assert.equal(manager.status().forceEdit,true);assert.equal(manager.status().executionProgress.checkDue,true);await manager.run({action:'red'});assert.equal(manager.status().forceEdit,false);
});

test('bounded task context safely falls back for escapes, omits symlinks, caps content, and persists attempts',async()=>{
 const {work,manager,make}=await fixture();
 mkdirSync(join(work,'src'));const outside=tempDir('ab-context-outside-');writeFileSync(join(outside,'secret.py'),'DO_NOT_READ');
 symlinkSync(join(outside,'secret.py'),join(work,'src','link.py'));writeFileSync(join(work,'src','large.py'),'a'.repeat(50000));
 for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
 const safe=await manager.run({action:'task_context',path:'../secret.py'});assert.match(safe.context.warning,/safe scoped overview/);assert.ok(safe.context.files.some(f=>f.path==='answer.py'));assert.doesNotMatch(JSON.stringify(safe.context),/DO_NOT_READ/);
 const result=await manager.run({action:'task_context'});
 assert.ok(result.context.files.some(f=>f.path==='src/link.py'&&f.omitted));
 assert.ok(result.context.files.reduce((n,f)=>n+(f.content?.length??0),0)<=18000);
 assert.doesNotMatch(JSON.stringify(result.context),/DO_NOT_READ/);
 await assert.rejects(manager.run({action:'task_context',path:'answer.py'}),/allowance exhausted/);
 const resumed=make();assert.equal(resumed.status().executionProgress.contextReads,2);
});

test('old single-file context quotas migrate once to overview snapshots without reopening discovery',async()=>{
 const {manager,stateFile,make}=await fixture();for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
 const old=JSON.parse(readFileSync(stateFile,'utf8'));old.executionProgress.contextReads=2;old.executionProgress.replans=1;old.executionProgress.contextVersion=2;writeFileSync(stateFile,JSON.stringify(old));
 const fresh=make();await fresh.run({action:'reconcile',request_id:fresh.status().review.request_id,decision:'continue',summary:'Resume the same task with improved overview context.'});
 assert.equal(fresh.status().forceEdit,true);assert.equal(fresh.status().executionProgress.calls,8);assert.equal(fresh.status().executionProgress.replans,1);assert.equal(fresh.status().executionProgress.contextReads,0);
 const overview=await fresh.run({action:'task_context',path:'test_answer.py',offset:1});assert.ok(overview.context.files.some(f=>f.path==='answer.py'&&f.offset===0&&f.content.startsWith('def answer')));
 assert.equal(make().status().executionProgress.contextReads,1,'restart must not repeat the one-time migration');
});


test('root and directory priorities deliver scoped source instead of wasting the read allowance',async()=>{
 const {manager}=await fixture();for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
 for(const path of ['.','src']){
  const {context}=await manager.run({action:'task_context',path});
  assert.match(context.warning,/safe scoped overview/);
  assert.ok(context.files.some(f=>f.path==='answer.py'&&f.content.includes('return 0')));
 }
 await assert.rejects(manager.run({action:'task_context'}),/allowance exhausted/);
});

test('resuming an exhausted task automatically supplies source once and retains bounded context accounting',async()=>{
 const {work,manager,make}=await fixture();for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
 const hooks={},tools=[];let active=['bash','read','write','edit','plan'];
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t),getActiveTools:()=>active,setActiveTools:n=>active=n},{cwd:work,env:{AGENTBOX_PLAN_SOCKET:'fixture'},ask:async req=>{try{return {ok:true,result:await manager.run(req)};}catch(e){return {ok:false,error:e.message};}}});
 await hooks.input({source:'interactive',text:'Resume the same answer task.'});
 const prompt=await hooks.before_agent_start({systemPrompt:''});
 assert.doesNotMatch(prompt.systemPrompt,/four-discovery-call/);
 assert.match(prompt.systemPrompt,/Use task_patch with include_files and test_files/);
 const plan=tools.find(t=>t.name==='plan');
 const reconcile=()=>plan.execute('r',{action:'reconcile',request_id:manager.status().review.request_id,decision:'continue',summary:'Same requirements, resume unfinished implementation.'});
 const result=await reconcile();
 assert.equal(result.isError,undefined);
 assert.match(result.content[0].text,/CURRENT SCOPED SOURCE OVERVIEW/);
 assert.match(result.content[0].text,/return 0/);
 assert.equal(make().status().executionProgress.contextReads,0,'reconciliation supplies its snapshot without resetting or consuming discovery allowances');
 const again=await reconcile();assert.doesNotMatch(again.content[0].text,/CURRENT SCOPED SOURCE OVERVIEW/);
 assert.equal(make().status().executionProgress.contextReads,0,'reconciliation supplies its snapshot without resetting or consuming discovery allowances');
});

test('forced implementation edits cannot buy another discovery window until a real check executes',async()=>{
 const {manager,work,make}=await fixture();for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
 for(let i=1;i<=3;i++){
  writeFileSync(join(work,'answer.py'),`def answer():\n    return ${i}\n`);await manager.run({action:'progress',discovery:false});
  assert.equal(manager.status().executionProgress.calls,0);assert.equal(manager.status().executionProgress.checkDue,true);assert.equal(manager.status().forceEdit,true);
 }
 const resumed=make();await resumed.run({action:'reconcile',request_id:resumed.status().review.request_id,decision:'continue',summary:'Same task, check the latest edit'});await resumed.run({action:'progress',discovery:false});
 assert.equal(resumed.status().executionProgress.checkDue,true,'restart and reconciliation cannot bypass the check');
 const hooks={},tools=[];let active=['read','bash','write','edit','plan'];
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t),getActiveTools:()=>active,setActiveTools:n=>active=n},{cwd:work,env:{AGENTBOX_PLAN_SOCKET:'fixture'},ask:async req=>{try{return {ok:true,result:await resumed.run(req)}}catch(e){return {ok:false,error:e.message}}}});
 await hooks.before_agent_start({systemPrompt:''});const names=await visible(hooks,active);assert.ok(names.includes('task_check'));assert.ok(!names.includes('bash'));assert.ok(!names.includes('read'));
 await tools.find(t=>t.name==='task_check').execute('red',{action:'red'});assert.equal(resumed.status().executionProgress.checkDue,false);assert.equal(resumed.status().forceEdit,false);assert.equal(resumed.status().tasks[0].red.current,true);
 writeFileSync(join(work,'test_answer.py'),'from answer import answer\ndef test_answer():\n    assert answer() == 43\n');await resumed.run({action:'progress',discovery:false});
 assert.equal(resumed.status().tasks[0].red.recorded,true);assert.equal(resumed.status().tasks[0].red.current,false,'historical red is not red for changed tests');
});

test('task_context accepts an absolute in-workspace file without losing its priority',async()=>{
 const {manager,work}=await fixture();for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
 const hooks={},tools=[];installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t)},{cwd:work,env:{AGENTBOX_PLAN_SOCKET:'fixture'},ask:async req=>{try{return {ok:true,result:await manager.run(req)}}catch(e){return {ok:false,error:e.message}}}});
 await hooks.before_agent_start({systemPrompt:''});const result=await tools.find(t=>t.name==='task_context').execute('c',{path:join(work,'answer.py'),offset:4});
 const data=JSON.parse(result.content[0].text);assert.equal(data.warning,undefined);assert.equal(data.files[0].path,'answer.py');assert.equal(data.files[0].offset,4);
});

test('a real resumed review supplies current source even with both old snapshots spent',async()=>{
 const {manager,make}=await fixture();for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});await manager.run({action:'task_context'});await manager.run({action:'task_context'});
 const resumed=make();const result=await resumed.run({action:'reconcile',request_id:resumed.status().review.request_id,decision:'continue',summary:'Resume the same unfinished implementation with its actual source'});
 assert.ok(result.context.files.some(f=>f.path==='answer.py'&&f.content.includes('return 0')));assert.equal(result.executionProgress.calls,8);assert.equal(result.executionProgress.contextReads,2);assert.equal(result.forceEdit,true);
 await assert.rejects(resumed.run({action:'reconcile',request_id:result.review.request_id,decision:'continue',summary:'Polling must not supply another snapshot'}),/No user request/);await assert.rejects(resumed.run({action:'task_context'}),/allowance exhausted/);
});

test('recovery native read admits validation dependencies without write scope or unbounded discovery',async()=>{
 const {work,manager,make,stateFile}=await fixture();
 writeFileSync(join(work,'validation','scenarios.py'),'# local format\nREQUIRED = ["id", "given", "when", "then"]\n');
 for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
 await manager.run({action:'task_context'});await manager.run({action:'task_context'});
 const before=JSON.parse(readFileSync(stateFile,'utf8')).tasks[0].baseline;
 const hooks={},tools=[];let active=['read','write','edit','bash','plan'],ordinary=0;
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t),getActiveTools:()=>active,setActiveTools:n=>active=n},{cwd:work,env:{AGENTBOX_PLAN_SOCKET:'fixture'},read:{name:'read',description:'Read file',parameters:{type:'object',properties:{path:{type:'string'}}},execute:async()=>{ordinary++;return {content:[]};}},ask:async req=>{try{return {ok:true,result:await manager.run(req)};}catch(e){return {ok:false,error:e.message};}}});
 await hooks.before_agent_start({systemPrompt:''});
 assert.ok((await visible(hooks,active)).includes('read'));assert.ok(!(await visible(hooks,active)).includes('bash'));
 const input={path:join(work,'validation/scenarios.py')};assert.equal(await hooks.tool_call({toolName:'read',input}),undefined);
 const result=await tools.find(t=>t.name==='read').execute('read',input);await hooks.tool_result({toolName:'read',content:result.content});
 assert.equal(result.isError,undefined,JSON.stringify(result));assert.match(result.content[0].text,/\n# local format\nREQUIRED/);assert.equal(ordinary,0);
 assert.equal(manager.status().executionProgress.calls,8);assert.equal(manager.status().executionProgress.contextReads,2);assert.equal(manager.status().executionProgress.targetedReads,1);
 const rejected=await hooks.tool_call({toolName:'write',input:{path:'probe.py',content:'"""probe"""'}});assert.match(rejected.reason,/outside the active task scope/);assert.doesNotMatch(rejected.reason,/80/);
 assert.equal(await hooks.tool_call({toolName:'write',input:{path:'answer.py',content:'pass\n'}}),undefined);
 // A permitted/no-op tool call alone does not reset any persisted budgets.
 await hooks.tool_result({toolName:'write',content:[]});assert.equal(manager.status().executionProgress.targetedReads,1);
 const resumed=make();await resumed.run({action:'reconcile',request_id:resumed.status().review.request_id,decision:'continue',summary:'Same request'});
 assert.equal(resumed.status().executionProgress.targetedReads,1);assert.deepEqual(JSON.parse(readFileSync(stateFile,'utf8')).tasks[0].baseline,before);
});

test('bounded dependency reads enforce text, path, chunk and persistent character limits',async()=>{
 const {work,manager,make}=await fixture();
 writeFileSync(join(work,'validation','large.py'),Array.from({length:600},(_,i)=>String(i).padEnd(100,'x')).join('\n'));
 writeFileSync(join(work,'binary.bin'),'abc\0def');const outside=tempDir('ab-read-outside-');writeFileSync(join(outside,'secret'),'SECRET');symlinkSync(join(outside,'secret'),join(work,'escape'));
 mkdirSync(join(work,'.git'));writeFileSync(join(work,'.git','secret'),'HIDDEN');symlinkSync(join(work,'.git','secret'),join(work,'internal-escape'));
 for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
 for(const path of ['../secret','escape','internal-escape','binary.bin','validation/'])await assert.rejects(manager.run({action:'task_read',path}));
 assert.equal(manager.status().executionProgress.targetedReads,0);
 const first=await manager.run({action:'task_read',path:'validation/large.py',offset:2,limit:2});assert.match(first.read.content,/^1x/);assert.equal(first.read.nextOffset,4);
 const again=await manager.run({action:'task_read',path:'validation/large.py',offset:2,limit:2});assert.equal(again.read.reusedAllowance,true);assert.equal(manager.status().executionProgress.targetedReads,1);
 for(const offset of [4,204,404]){const r=await manager.run({action:'task_read',path:'validation/large.py',offset});assert.ok(r.read.content.length<=12000);}
 const state=manager.status().executionProgress;assert.ok(state.targetedChars<=32000);assert.equal(state.calls,8);
 // A remainder shorter than one line is a bounded failure, never another full chunk.
 await assert.rejects(manager.run({action:'task_read',path:'validation/large.py',offset:10}),/allowance/);
 const resumed=make();await resumed.run({action:'reconcile',request_id:resumed.status().review.request_id,decision:'continue',summary:'Same request'});assert.equal(resumed.status().executionProgress.targetedChars,state.targetedChars);
 // Cached admission cannot reopen an exhausted delivery limit after restart.
 await assert.rejects(resumed.run({action:'task_read',path:'validation/large.py',offset:2,limit:2}),/already delivered twice/);
 writeFileSync(join(work,'answer.py'),'pass\n');await resumed.run({action:'progress'});assert.equal(resumed.status().executionProgress.targetedReads,0);assert.equal(resumed.status().executionProgress.checkDue,true);
});

test('bounded reads retain source-repair/checkDue latches and enforce eight admissions across restarts',async()=>{
 const {work,manager,make}=await fixture({runCheck:async()=>({code:1,out:'ImportError: cannot import name answer from answer\nRan 1 test',err:''})});
 await assert.rejects(manager.run({action:'red'}),/ImportError/);
 assert.equal(manager.status().executionProgress.checkRepair,true);assert.equal(manager.status().executionProgress.calls,0);
 await manager.run({action:'task_read',path:'validation/scenarios.py',limit:1});
 assert.equal(manager.status().executionProgress.checkRepair,true);
 for(let limit=2;limit<=8;limit++)await manager.run({action:'task_read',path:'validation/scenarios.py',limit});
 assert.equal(manager.status().executionProgress.targetedReads,8);
 await assert.rejects(manager.run({action:'task_read',path:'answer.py'}),/allowance exhausted/);
 const resumed=make();await assert.rejects(resumed.run({action:'task_read',path:'answer.py'}),/reconciliation/);
 await resumed.run({action:'reconcile',request_id:resumed.status().review.request_id,decision:'continue',summary:'Same task'});
 assert.equal(resumed.status().executionProgress.targetedReads,8);await assert.rejects(resumed.run({action:'task_read',path:'answer.py'}),/allowance exhausted/);
 writeFileSync(join(work,'answer.py'),'pass\n');await resumed.run({action:'progress'});
 assert.equal(resumed.status().executionProgress.checkDue,true);
 await resumed.run({action:'task_read',path:'validation/scenarios.py'});
 assert.equal(resumed.status().executionProgress.checkDue,true);assert.equal(resumed.status().executionProgress.calls,0);
});

test('syntax recovery persists the exact scoped failure and nearby source, then clears it on a real edit',async()=>{
 let result;
 const f=await fixture({runCheck:async()=>result});
 const {work,manager,make,stateFile}=f;
 writeFileSync(join(work,'answer.py'),'class App:\n    def down(self) self.entries:\n        pass\n');await manager.run({action:'progress'});
 result={code:2,out:'File "'+join(work,'answer.py')+'", line 2\n  def down(self) self.entries:\nSyntaxError: expected \':\'\n',err:''};
 await assert.rejects(manager.run({action:'red'}),/SyntaxError/);
 for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});await manager.run({action:'task_context'});await manager.run({action:'task_context'});
 const before=JSON.parse(readFileSync(stateFile,'utf8')).tasks[0].baseline;
 const focus=manager.status().executionProgress.repair;assert.equal(focus.path,'answer.py');assert.equal(focus.line,2);assert.match(focus.source,/def down\(self\) self.entries:/);assert.equal(focus.error,"SyntaxError: expected ':'");
 const resumed=make();await resumed.run({action:'reconcile',request_id:resumed.status().review.request_id,decision:'continue',summary:'Resume unchanged task'});
 assert.deepEqual(resumed.status().executionProgress.repair,focus);assert.equal(resumed.status().executionProgress.contextReads,2);assert.equal(resumed.status().executionProgress.calls,8);
 const hooks={},tools=[];let active=['read','write','edit','bash','plan'];
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t),getActiveTools:()=>active,setActiveTools:n=>active=n},{cwd:work,env:{AGENTBOX_PLAN_SOCKET:'fixture'},ask:async req=>{try{return {ok:true,result:await resumed.run(req)};}catch(e){return {ok:false,error:e.message};}}});
 const start=await hooks.before_agent_start({systemPrompt:'Base'});
 const payload={messages:[{role:'developer',content:start.systemPrompt}],tools:active.map(name=>({type:'function',function:{name,parameters:{type:'object',properties:{path:{type:'string'}}}}}))};
 const refreshed=await hooks.before_provider_request({payload});assert.deepEqual(refreshed.tools.map(t=>t.function.name).sort(),['edit','write']);for(const tool of refreshed.tools)assert.deepEqual(tool.function.parameters.properties.path.enum,['answer.py']);assert.match(refreshed.messages[0].content,/NEXT: Fix answer.py:2 now: SyntaxError/);assert.match(refreshed.messages[0].content,/\n    def down\(self\) self.entries:/);
 const blocked=await hooks.tool_call({toolName:'write',input:{path:join(work,'.venv/lib/textual/binding.py'),content:'x'}});
 assert.equal(blocked.block,true);assert.match(blocked.reason,/This write call changes files/);assert.match(blocked.reason,/Fix answer.py:2 now/);assert.match(blocked.reason,/task_patch is unavailable/);
 assert.equal((await hooks.tool_call({toolName:'write_task_test',input:{content:'def test_probe(): assert True'}})).block,true);
 assert.equal(await hooks.tool_call({toolName:'edit',input:{path:'answer.py',oldText:'def down(self) self.entries:',newText:'def down(self):'}}),undefined);
 writeFileSync(join(work,'answer.py'),'class App:\n    def down(self):\n        pass\n');await hooks.tool_result({toolName:'edit',content:[]});
 assert.equal(resumed.status().executionProgress.repair,null);assert.ok((await visible(hooks,active)).includes('task_check'));assert.equal(resumed.status().executionProgress.checkDue,true);assert.deepEqual(JSON.parse(readFileSync(stateFile,'utf8')).tasks[0].baseline,before);
});

test('failure focus never attributes external syntax or missing-name imports to an earlier scoped test frame',async()=>{
 let out='';const {work,manager}=await fixture({runCheck:async()=>({code:2,out,err:''})});
 out='File "'+join(work,'test_answer.py')+'", line 1\nFile "/external/site-packages/vendor.py", line 4\nSyntaxError: invalid syntax';
 await assert.rejects(manager.run({action:'red'}));assert.equal(manager.status().executionProgress.repair.path,undefined);
 out='File "'+join(work,'test_answer.py')+'", line 1\nImportError: cannot import name answer from answer';
 await assert.rejects(manager.run({action:'red'}));assert.equal(manager.status().executionProgress.repair.path,undefined);assert.match(manager.status().executionProgress.repair.diagnostic,/ImportError/);
});


test('bounded dependency source reads use the existing allowance without granting writes or escapes',async()=>{
 const {work,manager,make}=await fixture();
 const directory=join(work,'.venv/lib/python3.13/site-packages/textual');mkdirSync(directory,{recursive:true});
 const source='line of dependency source\n'.repeat(10000);writeFileSync(join(directory,'app.py'),source);
 const js=join(work,'node_modules/pkg');mkdirSync(js,{recursive:true});writeFileSync(join(js,'index.js'),'export const answer = 42;\n');
 mkdirSync(join(work,'.venv/__pycache__'));writeFileSync(join(work,'.venv/__pycache__/cached.py'),'cached');
 const outside=tempDir('ab-dependency-escape-');writeFileSync(join(outside,'secret.py'),'OUTSIDE');symlinkSync(join(outside,'secret.py'),join(directory,'escape.py'));
 for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
 const before=manager.status();
 const result=await manager.run({action:'task_read',path:'.venv/lib/python3.13/site-packages/textual/app.py',offset:500,limit:3});
 assert.equal(result.read.content,'line of dependency source\nline of dependency source\nline of dependency source');
 assert.equal(result.executionProgress.targetedReads,1);assert.equal(result.executionProgress.calls,before.executionProgress.calls);
 assert.equal((await manager.run({action:'task_read',path:'.venv/lib/python3.13/site-packages/textual/app.py',offset:500,limit:3})).read.reusedAllowance,true);
 await manager.run({action:'task_read',path:'node_modules/pkg/index.js'});
 for(const path of ['.venv/__pycache__/cached.py','.venv/lib/python3.13/site-packages/textual/escape.py'])await assert.rejects(manager.run({action:'task_read',path}));
 const hooks={};installPlanning({on:(n,f)=>hooks[n]=f,registerTool:()=>{}},{cwd:work,env:{AGENTBOX_PLAN_SOCKET:'fake'},ask:async req=>({ok:true,result:await manager.run(req)})});
 const denied=await hooks.tool_call({toolName:'write',input:{path:'.venv/lib/python3.13/site-packages/textual/app.py',content:'changed'}});assert.equal(denied.block,true);
 assert.equal(readFileSync(join(directory,'app.py'),'utf8'),source);
 const resumed=make();await resumed.run({action:'reconcile',request_id:resumed.status().review.request_id,decision:'continue',summary:'same task'});
 assert.equal(resumed.status().executionProgress.targetedReads,2);assert.deepEqual(resumed.status().tasks,before.tasks);
});


test('bounded literal source search locates dependency symbols and keeps its query in durable receipts',async()=>{
 const {work,manager,make}=await fixture();
 const dir=join(work,'.venv/lib');mkdirSync(dir,{recursive:true});
 writeFileSync(join(dir,'large.py'),'# import\n'.repeat(1000)+'title = "Nav"\n'+'# body\n'.repeat(1000)+'other_title = "Other"\n');
 for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
 const args={action:'task_read',path:'.venv/lib/large.py',pattern:'title',limit:1};
 const first=await manager.run(args);assert.equal(first.read.content,'1001: title = "Nav"');assert.equal(first.read.nextOffset,1002);assert.equal(first.executionProgress.targetedReads,1);assert.equal(first.executionProgress.readReceipts[0].pattern,'title');
 const next=await manager.run({...args,offset:first.read.nextOffset});assert.equal(next.read.content,'2002: other_title = "Other"');
 const again=await manager.run(args);assert.equal(again.read.reusedAllowance,true);assert.equal(again.executionProgress.targetedReads,2);
 const no=await manager.run({...args,pattern:'title.*'});assert.equal(no.read.content,'','literal text, not a regex');assert.equal(no.read.truncated,false);
 await assert.rejects(manager.run({...args,pattern:''}),/literal/);
 const resumed=make();await resumed.run({action:'reconcile',request_id:resumed.status().review.request_id,decision:'continue',summary:'same task'});
 await assert.rejects(resumed.run(args),/already delivered twice/);
});

test('checking changed artifacts consumes the pending check instead of rearming it from an old fingerprint',async()=>{
 let checks=0;const {manager,work,stateFile}=await fixture({runCheck:async()=>{checks++;return {code:1,out:'1 failed\nAssertionError: expected answer 42',err:''};}});
 const baseline=JSON.parse(readFileSync(stateFile)).tasks[0].baseline;
 await manager.run({action:'red'});
 for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
 writeFileSync(join(work,'answer.py'),'def answer():\n    return 1\n');
 // No progress/status admission between the edit and its actual check.
 await manager.run({action:'red'});
 assert.equal(manager.status().executionProgress.checkDue,false);
 assert.equal(manager.status().tasks[0].red.awaitingEdit,true);
 writeFileSync(join(work,'answer.py'),'def answer():\n    return 2\n');
 await assert.rejects(manager.run({action:'verify'}),/Verification failed/);
 assert.equal(manager.status().executionProgress.checkDue,false);
 assert.equal(manager.status().executionProgress.checkRepair,true);
 assert.equal(checks,3);assert.deepEqual(JSON.parse(readFileSync(stateFile)).tasks[0].baseline,baseline);
});

test('alternating identical source reads remain bounded across checkpoint, restart and alias paths',async()=>{
 const {work,manager,make,stateFile}=await fixture();
 await manager.run({action:'red'});
 for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
 const before=JSON.parse(readFileSync(stateFile));
 for(let round=0;round<2;round++)for(const path of ['answer.py','test_answer.py'])await manager.run({action:'task_read',path});
 await manager.run({action:'worker_checkpoint',kind:'boundary',message:'Retain all read receipts.'});
 const resumed=make();await resumed.run({action:'reconcile',request_id:resumed.status().review.request_id,decision:'continue',summary:'same request'});
 for(const path of ['answer.py',join(work,'test_answer.py')])await assert.rejects(resumed.run({action:'task_read',path}),/already delivered twice/);
 assert.equal(resumed.status().executionProgress.targetedReads,2);
 assert.ok(resumed.status().executionProgress.readReceipts.every(r=>r.deliveriesRemaining===0));
 const after=JSON.parse(readFileSync(stateFile));assert.deepEqual(after.tasks,before.tasks);assert.equal(after.executionProgress.calls,8);
 assert.equal(Object.values(after.workerRecoveries)[0].attempts,0);
 // Missing evidence is still accessible, even outside write scope.
 const dependency=await resumed.run({action:'task_read',path:'validation/scenarios.py'});assert.match(dependency.read.content,/REQUIRED/);
 // Real scoped progress resets the receipts, not merely restarting the worker.
 writeFileSync(join(work,'answer.py'),'def answer():\n    return 42\n');await resumed.run({action:'progress'});
 assert.equal(resumed.status().executionProgress.targetedReads,0);assert.equal(resumed.status().executionProgress.checkDue,true);
});
