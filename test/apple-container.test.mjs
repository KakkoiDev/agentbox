import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync,symlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {tempDir} from "./temp-dir.mjs";
import {backendFor,mountPlan,translatePath,containerArgs,isolatedEnv} from "../lib/apple-container.mjs";
import {validatedChat,startRelay,upstreamPort} from "../lib/container-relay.mjs";
test("VM is default and no automatic weakening",()=>{
  assert.equal(backendFor({}),"apple-container");
  assert.equal(backendFor({asked:"native"}),"native");
  assert.throws(()=>backendFor({asked:"apple-container",noSandbox:true}));
});
test("grants are explicit, scoped and read-only where requested",()=>{
  const map=mountPlan("/Users/me/project",[{path:"/Users/me/docs",access:"ro"},{path:"/Volumes/data",access:"rw"}]);
  assert.equal(translatePath("/Users/me/docs/a",map),"/grants/1/a");
  assert.throws(()=>translatePath("/Users/me/.ssh/id",map));
  assert.throws(()=>mountPlan("/Users/me/project",[{path:"/Users/me",access:"rw"}]));
  assert.throws(()=>mountPlan("/Users/me/project",[{path:"/Users/me/project/private",access:"ro"}]));
});
const input={name:"a",image:"image",work:"/Users/me/project",paths:[{path:"/Users/me/docs",access:"ro"}],pkg:"/pkg",project:"/state",requestDir:"/in",responseDir:"/out",traceDir:"/trace",configDir:"/cfg",env:{HOME:"/agent-state/home"},uid:501,gid:20,args:["--model","ollama/test"]};
test("network disabled by default, online explicit and host grants not widened",()=>{
  const args=containerArgs(input);
  assert.equal(args[args.indexOf("--network")+1],"none");
  assert.ok(args.includes("type=bind,source=/Users/me/docs,target=/grants/1,readonly"));
  assert.ok(args.includes("type=bind,source=/out,target=/relay-out,readonly"));
  assert.ok(!args.includes("--ssh"));
  const online=containerArgs({...input,net:true});
  assert.equal(online[online.indexOf("--network")+1],"default");
});
test("no inherited credentials and fixed inference model",()=>{
  const env=isolatedEnv({GH_TOKEN:"secret",SSH_AUTH_SOCK:"sock",PI_EXEC_MAX_TOOLS:"4"},{});
  assert.equal(env.GH_TOKEN,undefined);assert.equal(env.SSH_AUTH_SOCK,undefined);assert.equal(env.PI_EXEC_MAX_TOOLS,"4");
  assert.throws(()=>validatedChat({model:"other",messages:[]},"test"));
  assert.throws(()=>validatedChat({model:"test",messages:[],max_tokens:-1},"test"));
  const body=validatedChat({model:"test",messages:[],max_tokens:99999,url:"https://external",keep_alive:999},"test",512);
  assert.equal(body.max_tokens,512);assert.equal(body.url,undefined);assert.equal(body.keep_alive,undefined);
  assert.throws(()=>upstreamPort("http://example.org"));
});
test("relay only reaches fixed loopback chat endpoint and refuses symlinks",async t=>{
  const root=mkdtempSync(join(tmpdir(),"ab-relay-")),requests=join(root,"in"),responses=join(root,"out");
  mkdirSync(requests);mkdirSync(responses);t.after(()=>rmSync(root,{recursive:true,force:true}));
  const id="a".repeat(32),bad="b".repeat(32);let count=0;
  writeFileSync(join(root,"outside"),JSON.stringify({model:"test",messages:[]}));
  symlinkSync(join(root,"outside"),join(requests,bad+".json"));
  writeFileSync(join(requests,id+".json"),JSON.stringify({model:"test",messages:[],stream:true}));
  const relay=startRelay({requests,responses,model:"test",deadline:Date.now()+5000,fetcher:async(url,opts)=>{
    count++;assert.equal(url,"http://127.0.0.1:11434/v1/chat/completions");
    assert.equal(JSON.parse(opts.body).model,"test");return new Response("data: hello\n\n",{headers:{"content-type":"text/event-stream"}});
  }});
  try{
    for(let i=0;i<200&&!existsSync(join(responses,bad+".end"));i++)await new Promise(ok=>setTimeout(ok,20));
    assert.equal(count,1);
    assert.equal(readFileSync(join(responses,id+".body"),"utf8"),"data: hello\n\n");
    assert.equal(JSON.parse(readFileSync(join(responses,bad+".head"))).status,502);
  }finally{await relay.close();}
});

test("grants are searchable in the guest without exposing host environment",()=>{
  const env=isolatedEnv({PI_STAY_INSIDE_ROOTS:"/host-secret",GH_TOKEN:"hidden"},{PI_STAY_INSIDE_ROOTS:"/grants/1"});
  assert.equal(env.PI_STAY_INSIDE_ROOTS,"/grants/1");
  assert.equal(env.PI_CODING_AGENT_DIR,"/tmp/agent-pi");
  assert.equal(env.GH_TOKEN,undefined);
});

test("relay refuses external image fetches",()=>{
  const body={model:"test",messages:[{role:"user",content:[{type:"image_url",image_url:{url:"http://127.0.0.1:9000/private"}}]}]};
  assert.throws(()=>validatedChat(body,"test"),/inline images/);
  body.messages[0].content[0].image_url.url="data:image/png;base64,AA==";
  assert.equal(validatedChat(body,"test").model,"test");
});
// 2026-12-09: Minimaton grants its Projects folder (rw) and works in a new project inside it, and grants folders that
// can overlap; native handles both, the VM refused them ("grant contains workspace", "overlapping folder grants").
test("a writable grant may contain the workspace: one mount, the workspace is its subfolder",()=>{
  const map=mountPlan("/Users/me/Projects/app",[{path:"/Users/me/Projects",access:"rw"}]);
  assert.equal(map[0].guest,"/grants/1/app");
  assert.equal(translatePath("/Users/me/Projects/app/src",map),"/grants/1/app/src");
  assert.equal(translatePath("/Users/me/Projects/other",map),"/grants/1/other");
  const args=containerArgs({...input,work:"/Users/me/Projects/app",paths:[{path:"/Users/me/Projects",access:"rw"}]});
  assert.equal(args[args.indexOf("--workdir")+1],"/grants/1/app");
  assert.equal(args.filter(a=>a.startsWith("type=bind,source=/Users/me/Projects")).length,1);
  assert.ok(args.includes("type=bind,source=/Users/me/Projects,target=/grants/1"));
});
test("nested grants: a grant inside a writable grant is covered by it; writes under a read-only grant are refused",()=>{
  const map=mountPlan("/Users/me/project",[{path:"/Users/me/Code/lib",access:"ro"},{path:"/Users/me/Code",access:"rw"},{path:"/Users/me/Code/x",access:"rw"}]);
  assert.deepEqual(map.filter(m=>m.mount!==false).map(m=>m.host),["/Users/me/project","/Users/me/Code"]);
  assert.equal(translatePath("/Users/me/Code/lib/a",map),"/grants/2/lib/a");
  assert.throws(()=>mountPlan("/Users/me/project",[{path:"/Users/me/ref",access:"ro"},{path:"/Users/me/ref/out",access:"rw"}]));
  assert.throws(()=>mountPlan("/Users/me/ref/app",[{path:"/Users/me/ref",access:"ro"}]));
});
test("never a whole home folder or the root, however it is granted",()=>{
  for(const p of ["/","/Users","/Users/me","/home/me","/var/root"])
    assert.throws(()=>mountPlan("/Volumes/w/project",[{path:p,access:"ro"}]),p);
  assert.throws(()=>mountPlan("/Users/me",[]));
});
test("paths with spaces and Unicode are mounted as one argument each",()=>{
  const args=containerArgs({...input,work:"/Users/me/My Projects/日本語 app",paths:[{path:"/Users/me/Docs ünï",access:"ro"}]});
  assert.ok(args.includes("type=bind,source=/Users/me/My Projects/日本語 app,target=/workspace"));
  assert.ok(args.includes("type=bind,source=/Users/me/Docs ünï,target=/grants/1,readonly"));
  assert.throws(()=>containerArgs({...input,paths:[{path:"/Users/me/a,b",access:"ro"}]}));
});
// 2026-12-09, a real Apple Container VM: the ".end" marker is visible before the response's last bytes (160-370 ms).
// The guest ended the stream at the marker, so every response was cut and pi reported "terminated".
import {streamResponse} from "../lib/relay-stream.mjs";
function lateFs(body,{hiddenReads=5,endOk=true,endBytes}={}){
  let reads=0;
  return {openSync:()=>3,closeSync:()=>{},existsSync:p=>p.endsWith(".end"),
    readFileSync:()=>JSON.stringify({ok:endOk,bytes:endBytes??body.length}),
    readSync:(fd,buf,off,len,pos)=>{
      const visible=reads++<hiddenReads?Math.min(body.length,10):body.length;   // the tail shows up late
      const n=Math.max(0,Math.min(len,visible-pos));body.copy(buf,off,pos,pos+n);return n;}};
}
test("relay: bytes that arrive after the end marker are still streamed",async()=>{
  const body=Buffer.from("data: {\"choices\":[{\"delta\":{\"tool_calls\":[]}}]}\n\ndata: [DONE]\n\n");
  const out=[];
  const n=await streamResponse({stem:"/x/r",write:b=>out.push(b),deadline:Date.now()+5000,fs:lateFs(body),wait:async()=>{}});
  assert.equal(n,body.length);assert.equal(Buffer.concat(out).toString(),body.toString());
});
test("relay: bytes that never arrive, a failed inference or extra bytes still fail",async()=>{
  const body=Buffer.from("x".repeat(40));
  await assert.rejects(streamResponse({stem:"/x/r",write:()=>{},deadline:Date.now()+5000,lateMs:0,fs:lateFs(body,{hiddenReads:1e9}),wait:async()=>{}}),/never arrived/);
  await assert.rejects(streamResponse({stem:"/x/r",write:()=>{},deadline:Date.now()+5000,fs:lateFs(body,{endOk:false}),wait:async()=>{}}),/incomplete/);
  await assert.rejects(streamResponse({stem:"/x/r",write:()=>{},deadline:Date.now()+5000,fs:lateFs(body,{endBytes:20,hiddenReads:0}),wait:async()=>{}}),/more bytes/);
});

test("relay answers excess requests instead of silently hanging after its allowance",async t=>{
  const root=tempDir("ab-relay-limit-"),requests=join(root,"in"),responses=join(root,"out");
  mkdirSync(requests);mkdirSync(responses);t.after(()=>rmSync(root,{recursive:true,force:true}));
  let calls=0;
  const relay=startRelay({requests,responses,model:"test",deadline:Infinity,maxRequests:1,
    fetcher:async()=>{calls++;return new Response("ok");}});
  try {
    for(const id of ["c".repeat(32),"d".repeat(32),"e".repeat(32)]) {
      writeFileSync(join(requests,id+".json"),JSON.stringify({model:"test",messages:[]}));
      for(let i=0;i<100&&!existsSync(join(responses,id+".end"));i++)await new Promise(ok=>setTimeout(ok,10));
      assert.ok(existsSync(join(responses,id+".end")),"request must receive a terminal response");
      assert.equal(JSON.parse(readFileSync(join(responses,id+".head"))).status,id.startsWith("c")?200:502);
    }
    assert.equal(calls,1);
  } finally {await relay.close();}
});

test("unlimited session still bounds each inference and sends a finite Switchboard deadline",async t=>{
  const root=tempDir("ab-relay-timeout-"),requests=join(root,"in"),responses=join(root,"out");
  mkdirSync(requests);mkdirSync(responses);t.after(()=>rmSync(root,{recursive:true,force:true}));
  const id="f".repeat(32);let budget;
  writeFileSync(join(requests,id+".json"),JSON.stringify({model:"test",messages:[]}));
  const relay=startRelay({requests,responses,model:"test",port:9000,deadline:Infinity,requestTimeoutMs:20,
    fetcher:async(url,opts)=>{budget=JSON.parse(opts.body)._switchboard_budget;
      await new Promise((ok,reject)=>opts.signal.addEventListener("abort",()=>reject(Error("aborted")),{once:true}));}});
  try {
    for(let i=0;i<100&&!existsSync(join(responses,id+".end"));i++)await new Promise(ok=>setTimeout(ok,10));
    assert.ok(Number.isFinite(budget.deadline_unix));
    assert.equal(JSON.parse(readFileSync(join(responses,id+".head"))).status,502);
  } finally {await relay.close();}
});
