import {test} from 'node:test';
import assert from 'node:assert/strict';
import {writeFileSync,readFileSync,statSync,symlinkSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {tempDir} from './temp-dir.mjs';
import {createWorkflow} from '../lib/workflow.mjs';
import {checkpointPayload,workerInference,structuredRepair,structuredRepairMessage} from '../lib/worker-recovery.mjs';
import {replaceLines,lineEditSchema} from '../lib/line-edit.mjs';
const hash=s=>createHash('sha256').update(s).digest('hex');
test('failed local Flint workers prefill closed thinking and bound the actual output field without changing normal requests',()=>{
 const payload={messages:[{role:'developer',content:'policy'}],reasoning_effort:'high',max_completion_tokens:16384};
 const model={id:'flint-1.1:40b-test',api:'openai-completions',baseUrl:'http://127.0.0.1:11434/v1'};
 const checkpoint={failure:{kind:'output_limit'},recovery:{attempt:1}};
 const result=workerInference(payload,checkpoint,model);
 assert.equal(result.reasoning_effort,'high');assert.equal(result.temperature,0);assert.equal(result.max_tokens,4096);assert.equal(result.max_completion_tokens,4096);
 assert.equal(payload.reasoning_effort,'high');assert.equal(payload.max_tokens,undefined);assert.equal(payload.messages.length,1);
 assert.deepEqual(result.messages.at(-1),{role:'assistant',content:'<think></think>\n'});assert.deepEqual(result.messages[0],payload.messages[0]);
 assert.equal(workerInference(result,checkpoint,model),result);
 const assistant={...payload,messages:[{role:'assistant',content:'Real response'}]};assert.equal(workerInference(assistant,checkpoint,model),assistant);
 // The installed server cannot combine assistant prefill with constrained JSON.
 for(const extra of [{response_format:{type:'json_schema'}},{grammar:'root ::= "OK"'},{tool_choice:'required'}]){
  const constrained={...payload,...extra};assert.equal(workerInference(constrained,checkpoint,model),constrained);
 }
 const smaller=workerInference({...payload,max_tokens:700,max_completion_tokens:900},checkpoint,model);
 assert.equal(smaller.max_tokens,700);assert.equal(smaller.max_completion_tokens,700);
 for(const [cp,m] of [[undefined,model],[checkpoint,{...model,id:'other'}],[checkpoint,{...model,id:'flint-2:40b'}],[checkpoint,{...model,baseUrl:'https://api.example/v1'}],[checkpoint,{...model,baseUrl:'http://127.0.0.1:8080/v1'}],[checkpoint,{...model,api:'anthropic-messages'}]])assert.equal(workerInference(payload,cp,m),payload);
 for(const kind of ['resume','boundary'])assert.equal(workerInference(payload,{failure:{kind},recovery:{attempt:0}},model).messages.at(-1).content,'<think></think>\n','routine checkpoints must not reenter the ineffective thinking strategy');
 assert.equal(workerInference({...payload,max_completion_tokens:-1},checkpoint,model).max_tokens,undefined);
 assert.equal(workerInference(payload,{failure:{kind:'resume'},recovery:{attempt:2}},model).messages.at(-1).role,'assistant');
});
async function fixture(){
 const work=tempDir('ab-worker-'),stateFile=join(tempDir('ab-worker-host-'),'state.json');
 writeFileSync(join(work,'answer.py'),'def answer():\n    return 0\n',{mode:0o755});
 writeFileSync(join(work,'test_answer.py'),'from answer import answer\ndef test_answer():\n    assert answer() == 42\n');
 const make=()=>createWorkflow({work,stateFile,requireRoadmap:true,runCheck:async()=>({code:1,out:'1 failed\nAssertionError: expected 42',err:''})});
 const manager=make();await manager.run({action:'roadmap',intent:'Return 42',items:['Return 42']});
 await manager.run({action:'prepare',intent:'Return 42',tasks:[{title:'Return 42',kind:'code',files:['answer.py','test_answer.py','src/'],test_files:['test_answer.py'],done_when:'answer returns 42',checks:[{argv:['pytest','test_answer.py']}]}]});
 return {work,stateFile,make,manager};
}
test('planning provider boundary applies Flint prefill on a persisted failed resume and preserves host evidence',async()=>{
 const {installPlanning}=await import('../extensions/planning/planning.mjs');
 const {work,manager,stateFile}=await fixture();
 for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
 await manager.run({action:'task_context'});await manager.run({action:'task_context'});
 await manager.run({action:'worker_checkpoint',kind:'output_limit',message:'thinking timed out'});
 const before=JSON.parse(readFileSync(stateFile)),hooks={};let active=['edit','write','bash'];
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:()=>{},getActiveTools:()=>active,setActiveTools:n=>active=n},{cwd:work,env:{AGENTBOX_PLAN_SOCKET:'fixture'},ask:async p=>({ok:true,result:await manager.run(p)})});
 const system=await hooks.before_agent_start({systemPrompt:'PRESERVE POLICY'});
 const payload={messages:[{role:'developer',content:system.systemPrompt},{role:'user',content:'continue'}],tools:active.map(name=>({type:'function',function:{name}})),max_completion_tokens:16384,reasoning_effort:'high'};
 const result=await hooks.before_provider_request({payload},{model:{id:'flint-1.1:40b',api:'openai-completions',baseUrl:'http://127.0.0.1:11434/v1',contextWindow:32768,maxTokens:8192}});
 assert.deepEqual(result.messages.at(-1),{role:'assistant',content:'<think></think>\n'});
 assert.match(result.messages[0].content,/PRESERVE POLICY/);assert.match(JSON.stringify(result.messages),/HOST CHECKPOINT/);
 assert.equal(result.max_tokens,4096);assert.equal(payload.messages.at(-1).role,'user');
 assert.ok(!result.tools.some(t=>t.function.name==='task_edit'));
 await hooks.message_end({message:{role:'assistant',stopReason:'length',usage:{input:1000,output:4096,cacheRead:0,cacheWrite:0}}});
 assert.deepEqual(await hooks.session_before_compact({reason:'overflow',willRetry:true}),{cancel:true});
 assert.equal(await hooks.session_before_compact({reason:'manual',willRetry:false}),undefined);
 assert.equal(await hooks.session_before_compact({reason:'threshold',willRetry:false}),undefined);
 await hooks.message_end({message:{role:'assistant',stopReason:'length',usage:{input:28000,output:4096,cacheRead:0,cacheWrite:0}}});
 assert.equal(await hooks.session_before_compact({reason:'overflow',willRetry:true}),undefined,'real pressure keeps compaction');
 await hooks.message_end({message:{role:'assistant',stopReason:'length'}});
 assert.equal(await hooks.session_before_compact({reason:'overflow',willRetry:true}),undefined,'missing usage is not proof of spare context');
 const after=JSON.parse(readFileSync(stateFile));
 assert.deepEqual(after.tasks[0],before.tasks[0]);assert.deepEqual(after.executionProgress,before.executionProgress);
 assert.equal(Object.values(after.workerRecoveries)[0].attempts,1);
});
test('worker source and persistent failure limit survive restart without refreshing scope, baseline, red or discovery',async()=>{
 const {work,stateFile,make,manager}=await fixture();
 for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
 await manager.run({action:'task_context'});await manager.run({action:'task_context'});
 const before=JSON.parse(readFileSync(stateFile));
 const args={action:'worker_checkpoint',kind:'edit_mismatch',message:'oldText did not match',path:'answer.py'};
 const first=await manager.run(args);assert.equal(first.checkpoint.recovery.attempt,1);
 const file=first.checkpoint.context.files[0];assert.equal(file.path,'answer.py');assert.equal(file.content,readFileSync(join(work,'answer.py'),'utf8'));assert.equal(file.sha256,hash(file.content));
 await manager.run({...args,kind:'tool_loop',message:'different wording'});
 const resumed=make();await resumed.run({action:'reconcile',request_id:resumed.status().review.request_id,decision:'continue',summary:'Same task, unchanged'});
 assert.equal((await resumed.run(args)).checkpoint.recovery.attempt,3);
 await assert.rejects(resumed.run(args),/exhausted after 3/);
 const after=JSON.parse(readFileSync(stateFile));assert.deepEqual(after.tasks[0].baseline,before.tasks[0].baseline);assert.deepEqual(after.tasks[0].files,before.tasks[0].files);assert.equal(after.executionProgress.contextReads,2);assert.equal(after.executionProgress.calls,8);assert.equal(after.tasks[0].red,undefined);
 await assert.rejects(resumed.run({...args,path:'../secret'}),/outside active/);
 await assert.rejects(resumed.run({...args,path:'other.py'}),/outside active/);
});
test('host line edits require real red, exact current hash and scope; preserve file permissions and test bytes',async()=>{
 const {work,stateFile,manager}=await fixture(),file=join(work,'answer.py'),before=readFileSync(file,'utf8');
 const testBytes=readFileSync(join(work,'test_answer.py'));
 const edit={action:'task_edit',path:'answer.py',sha256:hash(before),start_line:2,end_line:2,lines:['    return 42']};
 await assert.rejects(manager.run(edit),/prerequisite red/);
 // An actual test edit permits red; infrastructure is not represented as accepted evidence.
 writeFileSync(join(work,'test_answer.py'),testBytes+'\n');await manager.run({action:'red'});
 const baseline=JSON.parse(readFileSync(stateFile)).tasks[0].baseline;
 await assert.rejects(manager.run({...edit,path:'other.py'}),/outside active/);
 await assert.rejects(manager.run({...edit,sha256:'0'.repeat(64)}),/hash changed/);
 assert.equal(readFileSync(file,'utf8'),before);
 await manager.run(edit);assert.equal(readFileSync(file,'utf8'),'def answer():\n    return 42\n');assert.equal(statSync(file).mode&0o777,0o755);
 assert.equal(readFileSync(join(work,'test_answer.py'),'utf8'),testBytes+'\n');assert.deepEqual(JSON.parse(readFileSync(stateFile)).tasks[0].baseline,baseline);
 await assert.rejects(manager.run(edit),/hash changed/);
 symlinkSync(file,join(work,'link.py'));await assert.rejects(manager.run({...edit,path:'link.py'}),/outside active/);
});
test('line editing rejects invalid ranges, newlines, no-ops, stale hashes and supports deletion and insertion exactly',()=>{
 const source='one\ntwo\nthree\n',base={sha256:hash(source),start_line:2,end_line:2,lines:[]};
 assert.equal(replaceLines(source,base),'one\nthree\n');assert.equal(replaceLines(source,{...base,end_line:1,lines:['insert']}),'one\ninsert\ntwo\nthree\n');
 for(const extra of [{start_line:0},{end_line:99},{end_line:-1},{lines:['bad\nline']},{lines:['two']},{sha256:'x'},{lines:[1]}])assert.throws(()=>replaceLines(source,{...base,...extra}));
});
test('line-edit schemas bound ranges to the exact supplied source and preserve insertion at EOF',()=>{
 const file={path:'app.py',content:'one\ntwo\n',sha256:hash('one\ntwo\n')},schema=lineEditSchema(file);
 assert.equal(schema.properties.start_line.maximum,4);assert.equal(schema.properties.end_line.maximum,3);
 assert.deepEqual(schema.properties.path.enum,['app.py']);assert.deepEqual(schema.properties.sha256.enum,[file.sha256]);
 assert.equal(replaceLines(file.content,{sha256:file.sha256,start_line:4,end_line:3,lines:['last']}),'one\ntwo\n\nlast');
 assert.throws(()=>replaceLines(file.content,{sha256:file.sha256,start_line:1,end_line:200,lines:['replacement']}),/Invalid line edit/);
});
test('fresh payload preserves higher-priority instructions, literal source and only the current episode',()=>{
 const checkpoint={intent:'keep requirements',context:{files:[{path:'a.py',content:'x = "a"\ny = 2\n'}]}};
 const payload={messages:[{role:'system',content:'safety policy'},{role:'user',content:'old stale patch'},{role:'assistant',content:'thinking tail'}],tools:[]};
 const fresh=checkpointPayload(payload,checkpoint,[{role:'assistant',content:'current episode'}]);
 assert.equal(fresh.messages[0].content,'safety policy');assert.doesNotMatch(JSON.stringify(fresh),/old stale patch|thinking tail/);assert.match(fresh.messages[1].content,/x = "a"\ny = 2/);assert.equal(fresh.messages.at(-1).content,'current episode');
 assert.equal(checkpointPayload({system:'different provider'},checkpoint),undefined);
});
test('constrained repair converts only explicit valid JSON for its authorized current source, never scraped prose',()=>{
 const file={path:'answer.py',offset:0,truncated:false,content:'one\ntwo\n',sha256:hash('one\ntwo\n')},checkpoint={failure:{kind:'edit_mismatch',path:file.path},context:{files:[file]}},model={id:'flint-fixture',api:'openai-completions',baseUrl:'http://127.0.0.1/v1'};
 const base='<tools>\n- bash: Shell\n- task_edit: Edit\n</tools>\n- Use bash for file operations like ls, rg, find\nTools available for this request: edit, task_edit.';
 const payload={messages:[{role:'developer',content:[{type:'text',text:base}]},{role:'user',content:base}],tools:[{type:'function',function:{name:'task_edit'}}],tool_choice:'required'};
 const protocol=structuredRepair(payload,checkpoint,model);assert.equal(protocol.payload.tools,undefined);assert.equal(protocol.payload.tool_choice,undefined);assert.equal(protocol.payload.response_format.json_schema.strict,true);
 const instructions=JSON.stringify(protocol.payload.messages.filter(m=>['system','developer'].includes(m.role)));
 assert.match(instructions,/Available now: none/);assert.doesNotMatch(instructions,/- bash:|- task_edit:|- Use bash/);
 assert.equal(protocol.payload.messages.find(m=>m.role==='user').content,base);
 const edit={path:file.path,sha256:file.sha256,start_line:2,end_line:2,lines:[]},message={role:'assistant',stopReason:'stop',content:[{type:'text',text:JSON.stringify(edit)}]};
 assert.equal(structuredRepairMessage(message,file).content[0].name,'task_edit');
 for(const text of ['please execute '+JSON.stringify(edit),JSON.stringify({...edit,path:'outside.py'}),JSON.stringify({...edit,sha256:'x'}),JSON.stringify({...edit,lines:['bad\nline']})])assert.throws(()=>structuredRepairMessage({...message,content:[{type:'text',text}]},file));
 assert.equal(structuredRepairMessage({...message,stopReason:'length'},file),undefined);
 assert.throws(()=>structuredRepairMessage({...message,stopReason:'toolUse',content:[{type:'toolCall',name:'write',arguments:{path:'answer.py',content:'bad'}}]},file),/Expected constrained JSON/);
 assert.equal(structuredRepair(payload,checkpoint,{...model,baseUrl:'https://remote.example'}),undefined);
 assert.equal(structuredRepair(payload,{...checkpoint,context:{files:[{...file,truncated:true}]}},model),undefined);
});

test('checkpoint inventories bound metadata as well as content and omit outside symlink source',async()=>{
 const {work,manager}=await fixture(),outside=tempDir('ab-worker-private-');mkdirSync(join(work,'src'));
 writeFileSync(join(outside,'secret'),'PRIVATE_DO_NOT_READ');
 for(let i=0;i<110;i++)symlinkSync(join(outside,'secret'),join(work,'src',String(i)+'.py'));
 const r=await manager.run({action:'worker_checkpoint',kind:'blocked',message:'Need current source'}),context=r.checkpoint.context;
 assert.equal(context.paths.length,80);assert.equal(context.paths_total,112);assert.equal(context.files.length,40);assert.doesNotMatch(JSON.stringify(context),/PRIVATE_DO_NOT_READ/);
});

test('exhausted reads remain reusable through the real planning boundary without new read admissions',async()=>{
 const {installPlanning}=await import('../extensions/planning/planning.mjs');
 const {work,manager}=await fixture();writeFileSync(join(work,'reference.py'),Array.from({length:10},(_,i)=>'REFERENCE_'+i).join('\n'));
 for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
 for(let offset=1;offset<=8;offset++)await manager.run({action:'task_read',path:'reference.py',offset,limit:1});
 const before=manager.status().executionProgress;assert.equal(before.readReceipts.length,8);
 const hooks={},tools=[];let active=['read','write','edit','bash'];
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t),getActiveTools:()=>active,setActiveTools:n=>active=n},{cwd:work,env:{AGENTBOX_PLAN_SOCKET:'fixture'},read:{name:'read',description:'Read',parameters:{type:'object',properties:{path:{type:'string'}}},execute:async()=>{throw Error('must use host read boundary');}},ask:async req=>{try{return {ok:true,result:await manager.run(req)};}catch(e){return {ok:false,error:e.message};}}});
 await hooks.before_agent_start({systemPrompt:''});
 const payload=await hooks.before_provider_request({payload:{messages:[{role:'user',content:'resume from exhausted context'}],tools:tools.map(t=>({type:'function',function:{name:t.name,description:t.description,parameters:t.parameters}}))}});
 const reader=payload.tools.find(t=>t.function.name==='read');assert.ok(reader,'known source remains reachable');assert.deepEqual(reader.function.parameters.properties.path.enum,['reference.py']);
 assert.match(JSON.stringify(payload.messages),/HOST CHECKPOINT/);
 assert.equal(await hooks.tool_call({toolName:'read',input:{path:'reference.py',offset:1,limit:1}}),undefined);
 const result=await tools.find(t=>t.name==='read').execute('read',{path:'reference.py',offset:1,limit:1});assert.match(result.content[0].text,/REFERENCE_0/);
 assert.equal(manager.status().executionProgress.targetedReads,8);assert.equal(manager.status().executionProgress.targetedChars,before.targetedChars);
 const rejected=await tools.find(t=>t.name==='read').execute('read',{path:'answer.py',offset:1,limit:1});assert.equal(rejected.isError,true);assert.match(rejected.content[0].text,/allowance exhausted/);
});

test('routine checkpoints never consume failed retries or erase a real failure across restart',async()=>{
 const {manager,make,stateFile}=await fixture();
 const call=(m,kind)=>m.run({action:'worker_checkpoint',kind,message:'episode boundary'});
 for(let i=0;i<8;i++)assert.equal((await call(manager,'boundary')).checkpoint.recovery.attempt,0);
 assert.equal((await call(manager,'edit_mismatch')).checkpoint.recovery.attempt,1);
 const resumed=make();await resumed.run({action:'reconcile',request_id:resumed.status().review.request_id,decision:'continue',summary:'same work'});
 for(let i=0;i<8;i++)assert.equal((await call(resumed,'boundary')).checkpoint.recovery.attempt,1);
 assert.equal((await call(resumed,'tool_loop')).checkpoint.recovery.attempt,2);assert.equal((await call(resumed,'blocked')).checkpoint.recovery.attempt,3);
 assert.equal((await call(resumed,'boundary')).checkpoint.recovery.attempt,3);
 await assert.rejects(call(resumed,'no_action'),/3 failed attempts/);
 const r=Object.values(JSON.parse(readFileSync(stateFile)).workerRecoveries)[0];assert.equal(r.lastFailure.kind,'blocked');assert.equal(r.attempts,3);
});
test('legacy mixed counters migrate only from complete matching trace receipts, retain failures, and are idempotent',async()=>{
 const {migrateWorkerRecoveries}=await import('../lib/worker-recovery.mjs');
 const events=['resume','edit_mismatch','boundary'].map((kind,i)=>({key:'key',task:'001',attempts:i+1,failure:{kind,message:kind}}));
 const state={workerRecoveries:{key:events[2]}};
 assert.throws(()=>migrateWorkerRecoveries(state,events.slice(1)),/Incomplete/);assert.equal(state.workerRecoveries.key.version,undefined);
 assert.deepEqual(migrateWorkerRecoveries(state,events),['key']);assert.equal(state.workerRecoveries.key.attempts,1);assert.equal(state.workerRecoveries.key.lastFailure.kind,'edit_mismatch');assert.equal(state.workerRecoveries.key.legacy.receipts.length,3);assert.deepEqual(migrateWorkerRecoveries(state,events),[]);
 const old=events.map(e=>({...e,failure:{kind:e.attempts===1?'blocked':'boundary',message:e.attempts===1?'Resumed implementation with source allowances spent. Use current source and actual check diagnostics; do not repeat discovery or rewrite the task.':'routine'}}));
 const mixed={workerRecoveries:{key:old[2]}};migrateWorkerRecoveries(mixed,old);assert.equal(mixed.workerRecoveries.key.attempts,0);assert.equal(mixed.workerRecoveries.key.legacy.attempts,3);
});
test('unchanged tool results exhaust read access independently of routine checkpoint count, persist on restart, and clear on actual edits',async()=>{
 const {manager,make,work}=await fixture();
 for(let i=0;i<24;i++)await manager.run({action:'progress',completed:true});
 assert.equal(manager.status().executionProgress.completedCalls,24);assert.equal(manager.status().forceEdit,true);
 for(let i=0;i<10;i++)await manager.run({action:'worker_checkpoint',kind:'boundary',message:'routine'});
 const resumed=make();await resumed.run({action:'reconcile',request_id:resumed.status().review.request_id,decision:'continue',summary:'same work'});
 assert.equal(resumed.status().executionProgress.completedCalls,24);assert.equal(resumed.status().forceEdit,true);
 writeFileSync(join(work,'answer.py'),'def answer():\n    return 42\n');await resumed.run({action:'progress'});
 assert.equal(resumed.status().executionProgress.completedCalls,0);assert.equal(resumed.status().executionProgress.checkDue,true);
});

test('native fallback is durable, one per unchanged task, and cannot replenish failed attempts',async()=>{
 const {manager,make,stateFile}=await fixture();
 const args={action:'worker_checkpoint',kind:'edit_mismatch',message:'stale hash',path:'answer.py'};
 await assert.rejects(manager.run({action:'worker_repair_fallback',path:'answer.py',message:'no effect'}),/current recorded/);
 for(let i=0;i<3;i++)await manager.run(args);
 const before=JSON.parse(readFileSync(stateFile));
 const fallback=await manager.run({action:'worker_repair_fallback',path:'answer.py',message:'Line edit has no effect'});
 assert.equal(fallback.checkpoint.recovery.attempt,3);assert.equal(fallback.checkpoint.recovery.repairMode,'native');
 assert.doesNotMatch(JSON.stringify(fallback.checkpoint.failure),/stale hash/);
 const resumed=make();await resumed.run({action:'reconcile',request_id:resumed.status().review.request_id,decision:'continue',summary:'Continue unchanged'});
 await assert.rejects(resumed.run({action:'worker_repair_fallback',path:'answer.py',message:'no effect'}),/already used/);
 await assert.rejects(resumed.run(args),/exhausted after 3/);
 const after=JSON.parse(readFileSync(stateFile));assert.deepEqual(after.tasks,before.tasks);assert.deepEqual(after.executionProgress,before.executionProgress);
 const payload={messages:[],tools:[{function:{name:'task_edit'}}]};
 assert.equal(structuredRepair(payload,fallback.checkpoint,{api:'openai-completions',id:'flint-fixture',baseUrl:'http://127.0.0.1/v1'}),undefined);
});

test('malformed-tool recovery preserves native mode and failed-attempt accounting across restart',async()=>{
 const {manager,make,stateFile}=await fixture();
 const before=JSON.parse(readFileSync(stateFile));
 const args={action:'worker_checkpoint',kind:'tool_protocol',message:'invalid tool call arguments for task_edit: unexpected end of JSON input'};
 const first=await manager.run(args);assert.equal(first.checkpoint.recovery.repairMode,'native');assert.equal(first.checkpoint.recovery.attempt,1);
 const resumed=make();await resumed.run({action:'reconcile',request_id:resumed.status().review.request_id,decision:'continue',summary:'Same unfinished task'});
 const routine=await resumed.run({action:'worker_checkpoint',kind:'resume',message:'Same artifacts'});assert.equal(routine.checkpoint.recovery.repairMode,'native');assert.equal(routine.checkpoint.recovery.attempt,1);
 await resumed.run(args);await resumed.run(args);await assert.rejects(resumed.run(args),/exhausted after 3/);
 assert.deepEqual(JSON.parse(readFileSync(stateFile)).tasks,before.tasks);
});
