import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tempDir} from './temp-dir.mjs';
import {createWorkflow} from '../lib/workflow.mjs';
import {installPlanning} from '../extensions/planning/planning.mjs';
async function visible(hooks,active){const payload={tools:active.map(name=>({type:'function',function:{name}}))};return ((await hooks.before_provider_request({payload}))??payload).tools.map(t=>t.function.name);}

async function fixture(){
 const work=tempDir('ab-bounded-loop-');
 // Keep private host state outside the project snapshot.
 const host=tempDir('ab-bounded-host-');
 const make=()=>createWorkflow({work,stateFile:join(host,'state.json'),requireRoadmap:true,runCheck:async()=>({code:1,out:'1 failed',err:''})});
 const manager=make();
 await manager.run({action:'roadmap',intent:'Implement the answer',items:['Answer']});
 await manager.run({action:'prepare',intent:'Implement the answer',tasks:[{title:'Answer',kind:'code',files:['answer.py','test_answer.py','missing.py','src/'],test_files:['test_answer.py'],done_when:'Answer equals 42',checks:[{argv:['pytest']}]}]});
 writeFileSync(join(work,'answer.py'),'def answer():\n    return 0\n');
 writeFileSync(join(work,'test_answer.py'),'from answer import answer\ndef test_answer():\n    assert answer() == 42\n');
 await manager.run({action:'progress',discovery:false});
 return {work,manager,make};
}

test('varied discovery cannot run for hundreds of calls: bounded context and one four-call replan survive restart',async()=>{
 const {work,manager,make}=await fixture();
 writeFileSync(join(work,'scratch.py'),'# unrelated exploration artifact\n');
 const hooks={},tools=[];let active=['bash','read','write','edit','plan'],executed=0,aborts=0;
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t),getActiveTools:()=>active,setActiveTools:n=>active=n},{cwd:work,env:{AGENTBOX_PLAN_SOCKET:'fixture'},ask:async req=>{try{return {ok:true,result:await manager.run(req)};}catch(e){return {ok:false,error:e.message};}},bash:{name:'bash',description:'fixture',execute:async()=>{executed++;return {content:[{type:'text',text:'file contents'}]};}}});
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
 const overview=await context.execute('c',{});await hooks.tool_result({toolName:'task_context'});
 const data=JSON.parse(overview.content[0].text);
 assert.ok(data.files.some(f=>f.path==='answer.py'&&f.content.includes('return 0')));
 assert.ok(data.files.some(f=>f.path==='missing.py'&&f.missing));
 await context.execute('c2',{path:'test_answer.py'});await hooks.tool_result({toolName:'task_context'});
 assert.ok(!(await visible(hooks,active)).includes('task_context'),'context cannot become another unbounded read tool');
 const check=tools.find(t=>t.name==='task_check');
 const blocked=await check.execute('check',{});assert.equal(blocked.isError,true);assert.match(blocked.content[0].text,/Returned to planning/);
 assert.ok((await visible(hooks,active)).includes('plan'));assert.ok((await visible(hooks,active)).includes('bash'));
 const resumed=make();await resumed.run({action:'reconcile',request_id:resumed.status().review.request_id,decision:'continue',summary:'Same task; retain bounded recovery.'});
 assert.equal(resumed.status().executionProgress.replans,1);assert.equal(resumed.status().executionProgress.contextReads,2);
 for(let i=8;i<12;i++)assert.equal(await read(i),undefined);
 assert.equal(executed,12);assert.ok(!(await visible(hooks,active)).includes('bash'));
 const exhausted=await check.execute('check2',{});assert.equal(exhausted.isError,true);assert.match(exhausted.content[0].text,/Discovery recovery exhausted/);
 // Replay the shape of the live 747-call loop; none may execute after the bounded stop.
 for(let i=12;i<150;i++){const stopped=await read(i);assert.equal(stopped.block,true);assert.equal(stopped.terminate,true);}
 assert.equal(executed,12);assert.equal(aborts,0);assert.equal(manager.status().active,'001');
 const settled=await hooks.agent_before_settle({outcome:'completed',entries:[]});assert.equal(settled.continue,false);
 // Only an actual scoped artifact change earns another discovery/context allowance.
 writeFileSync(join(work,'answer.py'),'def answer():\n    return 42\n');await manager.run({action:'progress',discovery:false});
 assert.equal(manager.status().executionProgress.replans,0);assert.equal(manager.status().executionProgress.contextReads,0);assert.equal(manager.status().forceEdit,false);
});

test('bounded task context rejects escapes and symlinks, caps content, and persists failed attempts',async()=>{
 const {work,manager,make}=await fixture();
 mkdirSync(join(work,'src'));const outside=tempDir('ab-context-outside-');writeFileSync(join(outside,'secret.py'),'DO_NOT_READ');
 symlinkSync(join(outside,'secret.py'),join(work,'src','link.py'));writeFileSync(join(work,'src','large.py'),'a'.repeat(50000));
 for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
 await assert.rejects(manager.run({action:'task_context',path:'../secret.py'}),/outside.*scope/);
 const result=await manager.run({action:'task_context'});
 assert.ok(result.context.files.some(f=>f.path==='src/link.py'&&f.omitted));
 assert.ok(result.context.files.reduce((n,f)=>n+(f.content?.length??0),0)<=18000);
 assert.doesNotMatch(JSON.stringify(result.context),/DO_NOT_READ/);
 await assert.rejects(manager.run({action:'task_context',path:'answer.py'}),/allowance exhausted/);
 const resumed=make();assert.equal(resumed.status().executionProgress.contextReads,2);
});
