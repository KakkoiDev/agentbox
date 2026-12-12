import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,writeFileSync,readdirSync,existsSync} from "node:fs";
import {join} from "node:path";
import {tempDir} from "./temp-dir.mjs";
import {startRelay} from "../lib/container-relay.mjs";
import {streamResponse} from "../lib/relay-stream.mjs";

async function until(predicate) {
  for(let i=0;i<200;i++) {if(predicate())return;await new Promise(ok=>setTimeout(ok,10));}
  assert.ok(predicate(),"relay condition did not become true");
}
function setup(t,options={}) {
  const root=tempDir("ab-retention-"),requests=join(root,"in"),responses=join(root,"out");
  mkdirSync(requests);mkdirSync(responses);let calls=0;
  const relay=startRelay({requests,responses,model:"test",deadline:Infinity,maxRequests:Infinity,maxTotalBytes:Infinity,
    fetcher:async()=>{calls++;return new Response("data: complete\n\n");},...options});
  t.after(()=>relay.close());
  const submit=id=>writeFileSync(join(requests,id+".json"),JSON.stringify({model:"test",messages:[]}));
  return {requests,responses,submit,get calls(){return calls;}};
}

test("consume then acknowledge: request and response files are retired after reading",async t=>{
  const s=setup(t),id="a".repeat(32),stem=join(s.responses,id);
  s.submit(id);await until(()=>existsSync(stem+".end"));
  assert.equal(readdirSync(s.requests).length,0,"prompt is not retained after inference");
  const chunks=[];
  await streamResponse({stem,deadline:Date.now()+1000,write:b=>chunks.push(b)});
  assert.equal(Buffer.concat(chunks).toString(),"data: complete\n\n");
  writeFileSync(join(s.requests,id+".ack"),"");
  await until(()=>readdirSync(s.responses).length===0&&readdirSync(s.requests).length===0);
  assert.equal(s.calls,1);
});

test("lost acknowledgements cannot grow the response cache beyond its count limit",async t=>{
  const s=setup(t,{maxRetainedResponses:2});
  for(let i=0;i<6;i++) {
    const id=String(i).repeat(32);s.submit(id);
    await until(()=>existsSync(join(s.responses,id+".end")));
    assert.ok(readdirSync(s.responses).length<=6);
  }
  assert.equal(readdirSync(s.requests).length,0);
  assert.equal(s.calls,6);
  assert.ok(!existsSync(join(s.responses,"0".repeat(32)+".body")));
  // A slow guest can acknowledge an already evicted response: discard that orphan too.
  writeFileSync(join(s.requests,"0".repeat(32)+".ack"),"");
  await until(()=>readdirSync(s.requests).length===0);
});

test("unacknowledged responses also expire when the session is idle",async t=>{
  const s=setup(t,{responseRetentionMs:100}),id="b".repeat(32);
  s.submit(id);await until(()=>existsSync(join(s.responses,id+".end")));
  await until(()=>readdirSync(s.responses).length===0);
  assert.equal(readdirSync(s.requests).length,0);
});

test("queued cancelled requests are retired without inference, unrelated files are untouched",async t=>{
  const s=setup(t),id="c".repeat(32);
  writeFileSync(join(s.requests,"unrelated"),"keep");
  writeFileSync(join(s.responses,"unrelated"),"keep");
  writeFileSync(join(s.requests,id+".ack"),"");s.submit(id);
  await until(()=>!existsSync(join(s.requests,id+".json"))&&!existsSync(join(s.requests,id+".ack")));
  assert.equal(s.calls,0);
  assert.ok(existsSync(join(s.requests,"unrelated")));
  assert.ok(existsSync(join(s.responses,"unrelated")));
});
