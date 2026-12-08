import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync,symlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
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
