import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdirSync,writeFileSync,readFileSync,mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {tempDir} from './temp-dir.mjs';
import {createWorkflow} from '../lib/workflow.mjs';
import {serveDelegation} from '../lib/delegation.mjs';
import {runProcess} from '../lib/workflow-git.mjs';

const liveModel=process.env.AGENTBOX_LIVE_REPAIR_MODEL;
const liveRoot=liveModel?mkdtempSync(join(tmpdir(),'ab-live-repair-')):null;
for(const scenario of liveModel?['valid']:['valid','invalid','native_escape','noop_fallback','routine','stale_red','stale_red_search','stale_red_cut','stale_red_protocol','stale_red_protocol_after_write','stale_red_protocol_loop','stale_red_server_error','stale_verify'])test('real Pi checkpoint recovery: '+scenario,{skip:spawnSync('which',['pi']).status!==0,timeout:liveModel?120000:25000},async()=>{
 const stale=scenario.startsWith('stale_'),verifyRepair=scenario==='stale_verify';
 const root=tempDir('ab-worker-pi-'),work=join(root,'work'),agent=join(root,'pi'),stateFile=join(root,'host.json');mkdirSync(work);mkdirSync(agent);
 const extension=join(root,'extension.ts');writeFileSync(extension,(scenario==='stale_red_cut'||scenario.includes('protocol')||scenario==='stale_red_server_error')?`import planning from ${JSON.stringify(new URL('../extensions/planning/index.ts',import.meta.url).pathname)};import {installKeepGoing,options} from ${JSON.stringify(new URL('../extensions/pi-core/keep-going/keep-going.mjs',import.meta.url).pathname)};export default function(pi){${scenario==='stale_red_cut'?`pi.on("before_provider_request",event=>({...event.payload,messages:event.payload.messages.map(m=>["system","developer"].includes(m.role)&&typeof m.content==="string"?{...m,content:m.content.split("\\n\\n## Project planning")[0]}:m)}));`:''}planning(pi);installKeepGoing(pi,options({PI_KEEP_GOING_TURN_SECONDS:${JSON.stringify(scenario==='stale_red_cut'?'0.001':'0')}}));}`:`export {default} from ${JSON.stringify(new URL('../extensions/planning/index.ts',import.meta.url).pathname)};`);
 const source='def answer():\n    return 0\n',baseTests='import unittest\nfrom answer import answer\nclass Behavior(unittest.TestCase):\n def test_answer(self): self.assertEqual(answer(),42)\n';
 const tests=verifyRepair?baseTests.replace('self.assertEqual(answer(),42)','self.assertEqual(answer(),42, "long verification diagnostic "*400)'):baseTests;
 if(scenario==='stale_red_search'){mkdirSync(join(work,'.venv','lib'),{recursive:true});writeFileSync(join(work,'.venv/lib/reference.py'),'# import\n'.repeat(1000)+'expected_value = 42\n');}
 writeFileSync(join(work,'answer.py'),source);writeFileSync(join(work,'test_answer.py'),tests);writeFileSync(join(work,'user.txt'),'UNRELATED USER WORK');
 let checkCount=0;const events=[];
 const makeManager=()=>createWorkflow({work,stateFile,requireRoadmap:true,onEvent:(kind,data)=>events.push({kind,data}),runCheck:(argv,signal)=>{checkCount++;return runProcess(argv[0],argv.slice(1),work,{signal,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});}});let manager=makeManager();
 await manager.run({action:'roadmap',intent:'Return 42',items:['Return 42']});
 await manager.run({action:'prepare',intent:'Return 42',tasks:[{title:'Return 42',kind:'code',files:['answer.py','test_answer.py'],test_files:['test_answer.py'],done_when:'answer equals 42',checks:[{argv:['python3','-m','unittest','test_answer']}]}]});
 writeFileSync(join(work,'test_answer.py'),tests+'\n');
 if(scenario==='routine'){for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});await manager.run({action:'task_context'});await manager.run({action:'task_context'});}
 if(stale){
  await manager.run({action:'red'});
  writeFileSync(join(work,'answer.py'),'def answer():\n    return 1\n');
  await assert.rejects(manager.run({action:'verify'}),/Verification failed/);
  if(!verifyRepair){writeFileSync(join(work,'answer.py'),'def answer():\n    return answer()\n');
  writeFileSync(join(work,'test_answer.py'),tests+'\n\n');await manager.run({action:'red'});}
  for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});await manager.run({action:'task_context'});await manager.run({action:'task_context'});
 }
 if(verifyRepair){
  const saved=JSON.parse(readFileSync(stateFile));
  assert.match(saved.executionProgress.repairFailure.err,/test_answer\.py/);
  // Replay the tail-only receipt persisted by the production version.
  const result=saved.tasks[0].results[0];
  saved.executionProgress.repairFailure={code:result.code,tests:result.tests,out:result.out.slice(-5000),err:result.err.slice(-2000)};
  writeFileSync(stateFile,JSON.stringify(saved));manager=makeManager();
 }
 const baseline=JSON.parse(readFileSync(stateFile)).tasks[0].baseline,payloads=[];let count=0,server,broker;
 try{
  server=createServer(async(req,res)=>{
   let body='';for await(const c of req)body+=c;const p=JSON.parse(body);payloads.push(p);
   const step=count++;let delta,finish;
   const current=manager.status();
   if(!current.needsReview&&current.active&&current.executionProgress?.checkDue&&!current.executionProgress?.blocker)assert.deepEqual(p.tools.map(t=>t.function.name),['task_check'],'post-edit provider must execute its pending declared check before inspecting again');
   if(scenario==='stale_red_cut'){
    const instructions=p.messages.filter(m=>['system','developer'].includes(m.role)).map(m=>m.content).join('\n');
    assert.match(instructions,/## Project planning/,'host contract survives SDK preamble replacement');
    if(p.messages.some(m=>typeof m.content==='string'&&m.content.includes('HOST CHECKPOINT'))){assert.match(instructions,/Implementation is active/);assert.doesNotMatch(instructions,/- bash:|- Use bash for file operations/);}
   }

   if(stale&&step>=1){
    if(scenario==='stale_red_server_error'){res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:'Compute error.',type:'server_error'}}));return;}
    const malformed=scenario.includes('protocol')&&(scenario.endsWith('_loop')||step===(scenario.endsWith('_after_write')?2:1));
    if(malformed){res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:'llama-server returned invalid tool call arguments for "task_edit": unexpected end of JSON input',type:'server_error'}}));return;}

    if(scenario==='stale_red_cut'&&step===1){
     res.writeHead(200,{'content-type':'text/event-stream'});const chunk=t=>'data: '+JSON.stringify({id:'thinking',object:'chat.completion.chunk',created:1,model:'flint-fixture',choices:[{index:0,delta:{role:'assistant',reasoning_content:t},finish_reason:null}]})+'\n\n';
     res.write(chunk('DISCARDED_STALE_THOUGHT'));await new Promise(r=>setTimeout(r,30));res.write(chunk(' MORE_STALE_THOUGHT'));await new Promise(r=>setTimeout(r,30));res.end('data: [DONE]\n\n');return;
    }
    if(scenario==='stale_red_search'&&step===1){
     assert.equal(p.tools.find(t=>t.function.name==='read').function.parameters.properties.pattern.type,'string');
     const delta={role:'assistant',tool_calls:[{index:0,id:'search-symbol',type:'function',function:{name:'grep',arguments:JSON.stringify({path:'.venv/lib/reference.py',pattern:'expected_value'})}}]};
     const chunk=(delta,finish_reason)=>JSON.stringify({id:'search',object:'chat.completion.chunk',created:1,model:'flint-fixture',choices:[{index:0,delta,finish_reason}]});
     res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: '+chunk(delta,null)+'\n\ndata: '+chunk({},'tool_calls')+'\n\ndata: [DONE]\n\n');return;
    }
    if(scenario==='stale_red_search'&&step===2)assert.match(JSON.stringify(p.messages),/1001: expected_value = 42/);
    const actionStep=step-(scenario==='stale_red_search'||scenario==='stale_red_cut'||scenario==='stale_red_protocol'?1:scenario==='stale_red_protocol_after_write'&&step>2?1:0);
    if(actionStep===1){const metadata=JSON.parse(p.messages.find(m=>typeof m.content==='string'&&m.content.includes('HOST CHECKPOINT')).content.split('\n')[1]);if(verifyRepair){assert.ok(JSON.stringify(metadata.diagnostic).length<7200);assert.match(JSON.stringify(metadata.diagnostic),/test_answer\.py/);assert.match(JSON.stringify(metadata.diagnostic),/AssertionError: 1 != 42/);}else{assert.match(JSON.stringify(metadata.diagnostic),/RecursionError/);assert.doesNotMatch(JSON.stringify(metadata.diagnostic),/AssertionError: 1 != 42/);}}
    if(actionStep===1){delta={role:'assistant',tool_calls:[{index:0,id:'repair-current-red',type:'function',function:{name:'edit',arguments:JSON.stringify({path:'answer.py',oldText:verifyRepair?'return 1':'return answer()',newText:'return 42'})}}]};finish='tool_calls';}
    else if(actionStep===2){delta={role:'assistant',tool_calls:[{index:0,id:'verify-current',type:'function',function:{name:'task_check',arguments:JSON.stringify({action:'verify'})}}]};finish='tool_calls';}
    else{delta={role:'assistant',content:'Verified current implementation.'};finish='stop';}
   }
   else if(scenario==='routine'&&step>=2){
    if(step<20){const reads=[{path:'answer.py'},{path:'test_answer.py'},{path:'answer.py',offset:2}];delta={role:'assistant',tool_calls:[{index:0,id:'read'+step,type:'function',function:{name:'read',arguments:JSON.stringify(reads[step%3])}}]};finish='tool_calls';}
    else if(step===20){delta={role:'assistant',tool_calls:[{index:0,id:'routine-edit',type:'function',function:{name:'edit',arguments:JSON.stringify({path:'answer.py',oldText:'return 0',newText:'return 42'})}}]};finish='tool_calls';}
    else if(step===21){delta={role:'assistant',tool_calls:[{index:0,id:'verify',type:'function',function:{name:'task_check',arguments:JSON.stringify({action:'verify'})}}]};finish='tool_calls';}
    else{delta={role:'assistant',content:'Verified.'};finish='stop';}
   }
   else {
   if(step===3&&liveModel){
    writeFileSync(join(liveRoot,'request.json'),JSON.stringify(p),{mode:0o600});
    try{const upstream=await fetch('http://127.0.0.1:11434/v1/chat/completions',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...p,model:liveModel}),signal:AbortSignal.timeout(70000)});const body=await upstream.text();writeFileSync(join(liveRoot,'response.txt'),body,{mode:0o600});res.writeHead(upstream.status,{'content-type':upstream.headers.get('content-type')??'text/event-stream'});res.end(body);return;}
    catch(e){res.writeHead(502);res.end(JSON.stringify({error:{message:e.message}}));return;}
   }
   if(step===3&&scenario==='noop_fallback'){delta={role:'assistant',content:JSON.stringify({path:'answer.py',sha256:createHash('sha256').update(source).digest('hex'),start_line:2,end_line:2,lines:['    return 0']})};finish='stop';}
   else if(step===4&&scenario==='noop_fallback'){delta={role:'assistant',tool_calls:[{index:0,id:'bad-hash',type:'function',function:{name:'task_edit',arguments:JSON.stringify({path:'answer.py',sha256:'REPLACE_HASH',start_line:2,end_line:2,lines:['    return 42']})}}]};finish='tool_calls';}
   else if(step===5&&scenario==='noop_fallback'){delta={role:'assistant',tool_calls:[{index:0,id:'native-repair',type:'function',function:{name:'edit',arguments:JSON.stringify({path:'answer.py',oldText:'    return 0',newText:'    return 42'})}}]};finish='tool_calls';}
   else if(step===6&&scenario==='noop_fallback'){delta={role:'assistant',tool_calls:[{index:0,id:'green',type:'function',function:{name:'task_check',arguments:JSON.stringify({action:'verify'})}}]};finish='tool_calls';}
   else if(step>=7&&scenario==='noop_fallback'){delta={role:'assistant',content:'Verified.'};finish='stop';}
   else if(step>=3&&scenario==='invalid'){delta={role:'assistant',content:'not valid JSON </tool_call>'};finish='stop';}
   else if(step>=3&&scenario==='native_escape'){delta={role:'assistant',tool_calls:[{index:0,id:'escape'+step,type:'function',function:{name:'write',arguments:JSON.stringify({path:'answer.py',content:'UNAUTHORIZED CONTENT'})}}]};finish='tool_calls';}
   else if(step===3){delta={role:'assistant',content:JSON.stringify({path:'answer.py',sha256:createHash('sha256').update(source).digest('hex'),start_line:2,end_line:2,lines:['    return 42']})};finish='stop';}
   else if(step===0){delta={role:'assistant',tool_calls:[{index:0,id:'review',type:'function',function:{name:'plan',arguments:JSON.stringify({action:'reconcile',request_id:manager.status().review.request_id,decision:'continue',summary:'Continue the prepared task without changing requirements'})}}]};finish='tool_calls';}
   else if(step<5){const name=step===2?'edit':'task_check',args=step===2?{path:'answer.py',oldText:scenario==='routine'?'return 0':'STALE_PATCH_LITERAL_BACKSLASH_N\\n',newText:'return 42'}:{action:step===1?'red':'verify'};delta={role:'assistant',tool_calls:[{index:0,id:'call'+step,type:'function',function:{name,arguments:JSON.stringify(args)}}]};finish='tool_calls';}
   else{delta={role:'assistant',content:'Verified by declared checks.'};finish='stop';}
   }
   const chunk=(d,f)=>JSON.stringify({id:'chat'+step,object:'chat.completion.chunk',created:1,model:'flint-fixture',choices:[{index:0,delta:d,finish_reason:f}]});
   res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: '+chunk(delta,null)+'\n\ndata: '+chunk({},finish)+'\n\ndata: [DONE]\n\n');
  });await new Promise(r=>server.listen(0,'127.0.0.1',r));
  if(scenario.includes('protocol')||scenario==='stale_red_server_error')writeFileSync(join(agent,'settings.json'),JSON.stringify({retry:{enabled:false}}));
  writeFileSync(join(agent,'models.json'),JSON.stringify({providers:{fixture:{baseUrl:`http://127.0.0.1:${server.address().port}/v1`,api:'openai-completions',apiKey:'fixture',models:[{id:'flint-fixture',name:'Fixture',reasoning:false,input:['text'],contextWindow:32768,maxTokens:liveModel?4096:2048,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}}]}}}));
  broker=await serveDelegation(manager,join(root,'plan.sock'));
  const result=await runProcess('pi',['--model','fixture/flint-fixture','-e',extension,'-p','continue'],work,{timeout:liveModel?100000:18000,env:{...process.env,AGENTBOX_CHECKPOINT_WORKERS:'1',AGENTBOX_STRUCTURED_REPAIR:'1',PI_CODING_AGENT_DIR:agent,AGENTBOX_PLAN_SOCKET:broker.socket}});
  assert.equal(result.code,['stale_red_protocol_loop','stale_red_server_error'].includes(scenario)?1:0,result.out+result.err);
  if(scenario==='stale_red_server_error'){assert.equal(count,2);assert.equal(manager.status().active,'001');assert.equal(events.filter(e=>e.kind==='worker_checkpoint'&&e.data.failure.kind==='tool_protocol').length,0);return;}
  if(scenario==='stale_red_protocol_loop'){assert.equal(manager.status().active,'001');assert.equal(count,5,'initial protocol error and three bounded recoveries');assert.equal(readFileSync(join(work,'answer.py'),'utf8'),'def answer():\n    return answer()\n');assert.equal(checkCount,3);const ledger=Object.values(JSON.parse(readFileSync(stateFile)).workerRecoveries).find(r=>r.nativeRepair);assert.equal(ledger.attempts,3);return;}
  if(!['valid','routine','noop_fallback','stale_red','stale_red_search','stale_red_cut','stale_red_protocol','stale_red_protocol_after_write','stale_verify'].includes(scenario)){
   assert.equal(manager.status().active,'001');assert.equal(readFileSync(join(work,'answer.py'),'utf8'),source);assert.equal(readFileSync(join(work,'test_answer.py'),'utf8'),tests+'\n');assert.equal(checkCount,1);assert.ok(count<=7,'bounded failed workers and one native fallback stop');assert.doesNotMatch(result.out+result.err,/Extension error|Operation aborted|operation was aborted/);assert.equal(Object.values(JSON.parse(readFileSync(stateFile)).workerRecoveries)[0].attempts,3);return;
  }
  assert.equal(manager.status().active,null,JSON.stringify({output:result.out+result.err,events,payloads:payloads.map(p=>({format:p.response_format,tools:p.tools?.map(t=>t.function.name),last:p.messages?.at(-1)})),state:manager.status()}));
  assert.equal(readFileSync(join(work,'answer.py'),'utf8'),'def answer():\n    return 42\n');assert.equal(readFileSync(join(work,'test_answer.py'),'utf8'),tests+(stale&&!verifyRepair?'\n\n':'\n'));assert.equal(readFileSync(join(work,'user.txt'),'utf8'),'UNRELATED USER WORK');
  assert.equal(checkCount,verifyRepair?3:stale?4:2,'actual checks, no speculative extra checks');
  assert.deepEqual(JSON.parse(readFileSync(stateFile)).tasks[0].baseline,baseline);
  if(stale){assert.equal(count,scenario==='stale_red_search'||scenario==='stale_red_cut'||scenario.includes('protocol')?5:4);assert.equal(payloads[1].response_format,undefined);assert.doesNotMatch(result.out+result.err,/Extension.*error|persisted assistant entry/);if(scenario.includes('protocol')){assert.ok(events.some(e=>e.kind==='worker_checkpoint'&&e.data.failure.kind==='tool_protocol'));const next=payloads[scenario.endsWith('_after_write')?3:2];assert.ok(!next.tools.some(t=>t.function.name==='task_edit'));assert.equal(events.filter(e=>e.kind==='task_line_edit').length,0);assert.equal(JSON.parse(readFileSync(stateFile)).requests.at(-1),'continue');}
   if(scenario==='stale_red_cut'){assert.doesNotMatch(JSON.stringify(payloads[2]),/DISCARDED_STALE_THOUGHT|MORE_STALE_THOUGHT|thinking-so-far/);assert.equal(JSON.parse(readFileSync(stateFile)).requests.at(-1),'continue');assert.ok(events.some(e=>e.kind==='worker_checkpoint'&&e.data.failure.kind==='output_limit'));}return;}
  if(scenario==='routine'){assert.equal(count,23);assert.equal(events.filter(e=>e.kind==='worker_checkpoint').length,3);assert.equal(Object.values(JSON.parse(readFileSync(stateFile)).workerRecoveries)[0].attempts,0);return;}
  assert.equal(payloads[3].response_format.json_schema.name,'scoped_line_edit');assert.equal(payloads[3].tools,undefined);assert.doesNotMatch(JSON.stringify(payloads[3].messages),/STALE_PATCH_LITERAL_BACKSLASH_N/);assert.match(JSON.stringify(payloads[3].messages),/HOST CHECKPOINT/);
  if(scenario==='noop_fallback'){assert.equal(count,8);assert.equal(payloads[4].response_format,undefined);assert.deepEqual(payloads[4].tools.map(t=>t.function.name).sort(),['edit','write']);for(const tool of payloads[4].tools)assert.deepEqual(tool.function.parameters.properties.path.enum,['answer.py']);const ledger=Object.values(JSON.parse(readFileSync(stateFile)).workerRecoveries)[0];assert.equal(ledger.attempts,1);assert.match(ledger.repairFallback.reason,/no effect/);return;}
  assert.ok(events.some(e=>e.kind==='worker_checkpoint'&&e.data.failure.kind==='edit_mismatch'));assert.ok(events.some(e=>e.kind==='task_line_edit'));assert.equal(count,6);
 }finally{if(liveRoot){writeFileSync(join(liveRoot,'receipts.json'),JSON.stringify({events,state:manager.status(),checkCount}),{mode:0o600});console.log('Live repair artifacts: '+liveRoot);}await broker?.close();if(server)await new Promise(r=>server.close(r));}
});
