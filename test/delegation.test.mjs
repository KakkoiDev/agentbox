import {test} from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {createDelegator,serveDelegation,askDelegation} from "../lib/delegation.mjs";
import {createTrace} from "../lib/trace.mjs";
import {tempDir} from "./temp-dir.mjs";

const cfg={providers:{ollama:{baseUrl:"http://127.0.0.1:11434/v1",api:"openai-completions",apiKey:"ollama",models:[{id:"lfm2.5:8b-a1b-card"}]}}};
function fixture(options={}) {
  const root=tempDir("ab-delegate-test-"),worker=join(root,"worker.mjs");
  writeFileSync(worker,`import {writeFileSync,symlinkSync,mkdirSync,readFileSync} from 'node:fs';
import {spawn,execFileSync} from 'node:child_process';
const mode=process.argv[2];
if(mode==='hang'){writeFileSync('child.pid',String(process.pid));setInterval(()=>{},1000);}
else if(mode==='missing'){}
else if(mode==='fail'){writeFileSync('result.md','partial');process.exit(2);}
else if(mode==='symlink'){symlinkSync('/etc/hosts','result.md');}
else if(mode==='large'){writeFileSync('result.md','x'.repeat(32769));}
else if(mode==='fifo'){execFileSync('mkfifo',['result.md']);}
else if(mode==='unicode'){writeFileSync('result.md','日本語'.repeat(3000));}
else if(mode==='flood'){process.stdout.write('x'.repeat(3*1024*1024));setInterval(()=>{},1000);}
else if(mode==='history'){
  if(process.env.AGENTBOX_TRACE==='full'){
    const dir=process.env.AGENTBOX_HOME+'/traces/fake-child';mkdirSync(dir,{recursive:true});
    writeFileSync(dir+'/pi.jsonl',JSON.stringify({schema:1,event:'tool_call',run_id:'child-id',source:'pi',seq:1,metadata:{tool:'bash'},content:{command:'echo 31',apiKey:'FAKE-KEY-MUST-REDACT'}})+String.fromCharCode(10));
  }
  const dir=process.env.AGENTBOX_HOME+'/pi/sessions';mkdirSync(dir,{recursive:true});
  writeFileSync(dir+'/session.jsonl',[
    JSON.stringify({message:{role:'assistant',content:[{type:'toolCall',name:'bash',arguments:{command:'echo 0 > result.md'}}]}}),
    JSON.stringify({message:{role:'toolResult',toolName:'bash',isError:false,content:[{type:'text',text:'claimed success'}]}})
  ].join(String.fromCharCode(10)));
  writeFileSync('result.md','0');console.log('Verified result is 31');
}
else if(mode==='descendant'){const p=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:['ignore','inherit','inherit']});writeFileSync('result.md',String(p.pid));process.exit(0);}
else {writeFileSync('result.md',readFileSync('input.txt','utf8')+';secret='+String(process.env.DELEGATE_TEST_SECRET)+';child='+process.env.AGENTBOX_DELEGATION_CHILD);}
`);
  const launched=[];
  const manager=createDelegator({pkg:root,cfg,...options,launch:({cwd,env,request})=>{
    const child=spawn(process.execPath,[worker,request.task],{cwd,env,detached:true,stdio:["ignore","pipe","pipe"]});
    launched.push({pid:child.pid,cwd,env});return child;
  }});
  return {root,manager,launched};
}
test("delegation returns explicit artifacts, strips unrelated environment and cleans every task",async()=>{
  const {manager,launched}=fixture();
  process.env.DELEGATE_TEST_SECRET="must-not-reach-child";
  try {
    for(let i=0;i<2;i++) {
      const result=await manager.run({task:"success",inputs:[{path:"input.txt",content:"31"}]});
      assert.equal(result.status,"completed");assert.equal(result.artifacts[0].content,"31;secret=undefined;child=1");
      assert.equal(result.delivery,"inline_only");assert.equal(result.independentlyVerified,false);
      assert.equal(result.toolHistory.source,"untrusted_child_session");
      assert.match(result.artifacts[0].sha256,/^[a-f0-9]{64}$/);
      assert.equal(existsSync(launched[i].cwd),false);assert.equal(manager.active,0);
      assert.equal(launched[i].env.AGENTBOX_GITHUB_SOCKET,undefined);
      assert.equal(launched[i].env.AGENTBOX_DELEGATION_SOCKET,undefined);
    }
    assert.equal(manager.total,2);
  } finally {delete process.env.DELEGATE_TEST_SECRET;await manager.close();}
  assert.equal(existsSync(manager.root),false);
});
test("known-bad exit and artifacts cannot be graded as successful delegation",async()=>{
  const {manager}=fixture();
  try {
    for(const task of ["missing","fail","symlink","large","fifo"]) {
      const r=await manager.run({task});assert.equal(r.status,"failed",task);assert.deepEqual(r.artifacts,[]);
    }
  }finally{await manager.close();}
});
test("request validation refuses traversal, unapproved models, excessive data and network escalation",async()=>{
  const {manager}=fixture();
  try {
    for(const request of [{task:"x",outputs:["../result"]},{task:"x",outputs:["/etc/hosts"]},
      {task:"x",model:"deepseek/flash"},{task:"x",research:true},{task:"x",seconds:0},
      {task:"x",inputs:[{path:"x",content:"x".repeat(32769)}]},{task:"x",command:"arbitrary"}])
      await assert.rejects(manager.run(request));
    assert.equal(manager.total,0);
  }finally{await manager.close();}
  assert.throws(()=>createDelegator({cfg:{providers:{ollama:{...cfg.providers.ollama,baseUrl:"https://example.com/v1"}}}}));
});
test("timeout, cancellation and close reap active children and enforce concurrency",async()=>{
  const {manager,launched}=fixture({maxConcurrent:1,maxSeconds:1,maxTasks:3});
  try {
    const timed=manager.run({task:"hang",seconds:1});
    await assert.rejects(manager.run({task:"hang"}),/concurrency/);
    assert.equal((await timed).status,"timed_out");
    const abort=new AbortController(),cancelled=manager.run({task:"hang"},abort.signal);
    abort.abort();assert.equal((await cancelled).status,"cancelled");
    const closing=manager.run({task:"hang"});await manager.close();assert.equal((await closing).status,"cancelled");
    for(const child of launched) {
      assert.throws(()=>process.kill(child.pid,0),{code:"ESRCH"});assert.equal(existsSync(child.cwd),false);
    }
    await assert.rejects(manager.run({task:"x"}),/closed/);
  }finally{await manager.close();}
});
test("session count is independent of repeated task success",async()=>{
  const {manager}=fixture({maxTasks:1});
  try {
    assert.equal((await manager.run({task:"success",inputs:[{path:"input.txt",content:"ok"}]})).status,"completed");
    await assert.rejects(manager.run({task:"success"}),/session task limit/);
  }finally{await manager.close();}
});
test("unbounded child output fails and cleans the workspace",async()=>{
  const {manager,launched}=fixture();
  try {
    assert.equal((await manager.run({task:"flood"})).status,"output_limit");
    assert.equal(existsSync(launched[0].cwd),false);
  }finally{await manager.close();}
});
test("the actual artifact wins over contradictory child success claims",async()=>{
  const {manager}=fixture();
  try {
    const result=await manager.run({task:"history"});
    assert.equal(result.status,"completed");assert.equal(result.independentlyVerified,false);
    assert.equal(result.artifacts[0].content,"0");assert.match(result.diagnostic,/Verified result is 31/);
    assert.equal(result.toolHistory.source,"untrusted_child_session");
    assert.equal(result.toolHistory.steps.length,2);assert.equal(result.toolHistory.steps[0].tool,"bash");
  }finally{await manager.close();}
});
test("a successful parent cannot leave a child holding its output pipe open",async()=>{
  const {manager}=fixture({maxSeconds:2});
  try {
    const result=await manager.run({task:"descendant"});
    assert.equal(result.status,"completed");
    const pid=Number(result.artifacts[0].content);
    assert.ok(pid>0);assert.throws(()=>process.kill(pid,0),{code:"ESRCH"});
  }finally{await manager.close();}
});
test("broker preserves multibyte files and cancellation closes the real child",async()=>{
  const {manager,launched,root}=fixture();const broker=await serveDelegation(manager,join(root,"s"));
  try {
    const r=await askDelegation(broker.socket,{task:"unicode"});
    assert.equal(r.ok,true);assert.equal(r.result.artifacts[0].content,"日本語".repeat(3000));
    const abort=new AbortController(),pending=askDelegation(broker.socket,{task:"hang"},abort.signal);
    while(manager.active===0)await new Promise(resolve=>setTimeout(resolve,10));
    abort.abort();await assert.rejects(pending,/cancelled/);
    while(manager.active)await new Promise(resolve=>setTimeout(resolve,10));
    assert.throws(()=>process.kill(launched[1].pid,0),{code:"ESRCH"});
  }finally{await broker.close();}
});
test("the worker enforces a deadline independently of the broker",async()=>{
  const worker=fileURLToPath(new URL("../lib/delegation-worker.mjs",import.meta.url));
  const child=spawn(process.execPath,[worker,"-e","setInterval(()=>{},1000)"],{
    detached:true,stdio:"ignore",env:{...process.env,AGENTBOX_DELEGATE_DEADLINE_MS:String(Date.now()+500),AGENTBOX_DELEGATE_OWNER_PID:String(process.pid)}});
  const result=await new Promise(resolve=>child.once("exit",(code,signal)=>resolve({code,signal})));
  assert.equal(result.signal,"SIGKILL");assert.throws(()=>process.kill(child.pid,0),{code:"ESRCH"});
});
test("the worker stops when its expected owner is no longer its parent",async()=>{
  const worker=fileURLToPath(new URL("../lib/delegation-worker.mjs",import.meta.url));
  const child=spawn(process.execPath,[worker,"-e","setInterval(()=>{},1000)"],{
    detached:true,stdio:"ignore",env:{...process.env,AGENTBOX_DELEGATE_DEADLINE_MS:String(Date.now()+30000),AGENTBOX_DELEGATE_OWNER_PID:String(process.pid+100000)}});
  let forced=false;
  const timeout=setTimeout(()=>{forced=true;process.kill(-child.pid,"SIGKILL");},2000);
  try {await new Promise(resolve=>child.once("exit",resolve));assert.equal(forced,false);}
  finally{clearTimeout(timeout);}
});
test("task views close with their child and a failed view cannot prevent file delivery",async()=>{
  let closed=0,bytes=0;
  const visible=fixture({openTaskView:()=>({write:chunk=>{bytes+=chunk.length;},close:()=>{closed++;}})});
  try {
    const result=await visible.manager.run({task:"history"});
    assert.equal(result.status,"completed");assert.ok(bytes>0);assert.equal(closed,1);
  }finally{await visible.manager.close();}
  const events=[],headless=fixture({openTaskView:()=>{throw new Error("no tmux session");},onEvent:event=>events.push(event)});
  try {
    assert.equal((await headless.manager.run({task:"success",inputs:[{path:"input.txt",content:"ok"}]})).status,"completed");
    assert.ok(events.some(e=>e.type==="view_error"&&e.message==="no tmux session"));
  }finally{await headless.manager.close();}
});
test("child events and outputs remain in the parent recording after disposable state is removed",async()=>{
  const events=[],trace=createTrace({root:tempDir("ab-child-recorded-")});
  const {manager,launched}=fixture({childTraceMode:"full",onRecord:(event,metadata,content)=>{events.push({event,metadata,content});trace.record(event,metadata,content);}});
  try {
    const result=await manager.run({task:"history"});
    assert.equal(result.status,"completed");assert.equal(launched[0].env.AGENTBOX_TRACE,"full");
    assert.equal(existsSync(launched[0].cwd),false);
    assert.ok(events.some(e=>e.event==="assignment"&&e.content.task==="history"));
    assert.ok(events.some(e=>e.event==="output"&&e.content.text.includes("Verified result")));
    assert.ok(events.some(e=>e.event==="artifacts"&&e.content.artifacts[0].content==="0"));
    assert.ok(events.some(e=>e.event==="capture_end"&&e.metadata.records===1));
    assert.ok(events.some(e=>e.event==="child_event"&&e.metadata.child_event==="tool_call"));
    trace.close();const stored=readFileSync(trace.path,"utf8");
    assert.match(stored,/echo 31/);assert.doesNotMatch(stored,/FAKE-KEY-MUST-REDACT/);
  }finally{await manager.close();}
});
