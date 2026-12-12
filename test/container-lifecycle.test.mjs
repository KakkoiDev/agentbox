import {test} from "node:test";
import assert from "node:assert/strict";
import {sessionLimits, scheduleDeadline, cleanupContainer} from "../lib/container-lifecycle.mjs";
import {runAppleContainer} from "../lib/apple-container.mjs";
import {mkdirSync, writeFileSync, readdirSync} from "node:fs";
import {join, dirname} from "node:path";
import {fileURLToPath} from "node:url";
import {tempDir} from "./temp-dir.mjs";

test("interactive sessions survive thirty minutes and more than 120 requests", () => {
  const limits = sessionLimits({tty:true, now:1000});
  assert.equal(limits.deadline, Infinity);
  assert.equal(limits.maxRequests, Infinity);
  assert.equal(limits.maxTotalBytes, Infinity);
  assert.equal(limits.requestTimeoutMs, 1800000);
  let scheduled = false;
  scheduleDeadline(limits.deadline, () => assert.fail("interactive session stopped"), {set:() => {scheduled=true;}});
  assert.equal(scheduled, false);
});

test("headless, print and RPC runs retain bounded session allowances", () => {
  for (const options of [{tty:false}, {tty:true,args:["-p","task"]}, {tty:true,args:["--print"]},
    {tty:true,args:["--mode","rpc"]}, {tty:true,args:["--mode=json"]}]) {
    const limits = sessionLimits({...options,now:1000});
    assert.equal(limits.deadline, 1801000);
    assert.equal(limits.maxRequests, 120);
    assert.equal(limits.maxTotalBytes, 256*1024*1024);
  }
});

test("explicit deadlines apply in either mode without a hidden thirty-minute cap", () => {
  for (const tty of [true,false]) {
    assert.equal(sessionLimits({tty,env:{AGENTBOX_DEADLINE:"7200"},now:1000}).deadline,7200000);
    assert.throws(() => sessionLimits({tty,env:{AGENTBOX_DEADLINE:"1"},now:1000}),/expired/);
    for (const value of ["", "bad", "Infinity", "0", "-1"]) {
      assert.throws(() => sessionLimits({tty,env:{AGENTBOX_DEADLINE:value},now:1000}),/invalid/);
    }
  }
});

test("long deadlines are rescheduled without Node timer overflow and can be cancelled", () => {
  let now=0, callback, delay, fired=0, cleared;
  const cancel=scheduleDeadline(2147484647,()=>fired++,{
    now:()=>now,set:(fn,ms)=>{callback=fn;delay=ms;return 42;},clear:id=>{cleared=id;}});
  assert.equal(delay,2147483647);
  now=2147483647;callback();assert.equal(delay,1000);assert.equal(fired,0);
  now=2147484647;callback();assert.equal(fired,1);
  cancel();assert.equal(cleared,42);callback();assert.equal(fired,1);
});

test("cleanup confirms auto-removal but preserves stage when VM absence is uncertain", () => {
  function runWith(result, deleted=1) {
    return (cmd,args) => args[0]==="list" ? result : {status:args[0]==="delete"?deleted:1};
  }
  assert.equal(cleanupContainer("vm",runWith({status:0,stdout:'[{"id":"other"}]'})),true);
  assert.equal(cleanupContainer("vm",runWith({status:0,stdout:'[{"id":"vm"}]'})),false);
  for (const result of [{status:1,stdout:"[]"},{status:0,stdout:"bad"},{status:0,stdout:"{}"},
    {status:0,stdout:"[{}]"},{status:null,error:Error("timeout")}]) {
    assert.equal(cleanupContainer("vm",runWith(result)),false);
  }
  assert.equal(cleanupContainer("vm",runWith({status:1},0)),true);
});

test("launcher keeps interactive VM alive and reports explicit expiry; auto-removal cleans staging", {
  skip:process.platform!=="darwin"||process.arch!=="arm64" ? "launcher requires Apple Silicon macOS" : false
}, async t => {
  // Fake only the external CLI and tags lookup: exercise the actual launcher, timers and relay cleanup.
  const root=tempDir("ab-lifecycle-"),bin=join(root,"bin"),state=join(root,"state"),work=join(root,"project");
  for(const dir of [bin,state,work])mkdirSync(dir);
  const cli=`#!${process.execPath}
import {basename} from 'node:path';
const cmd=basename(process.argv[1]),args=process.argv.slice(2);
if(cmd==='sw_vers') console.log('26.1');
else if(cmd==='pi') console.log('1.1.0');
else if(args[0]==='run') setTimeout(()=>process.exit(0),Number(process.env.AB_TEST_RUN_MS));
else if(args[0]==='delete') process.exit(1);
else if(args[0]==='list') console.log('[]');
`;
  for(const name of ["container","pi","sw_vers"])writeFileSync(join(bin,name),cli,{mode:0o700});
  const oldPath=process.env.PATH,oldDelay=process.env.AB_TEST_RUN_MS,oldFetch=globalThis.fetch;
  const streams=[process.stdin,process.stdout],descriptors=streams.map(s=>Object.getOwnPropertyDescriptor(s,"isTTY"));
  t.after(()=>{
    process.env.PATH=oldPath;
    if(oldDelay===undefined)delete process.env.AB_TEST_RUN_MS;else process.env.AB_TEST_RUN_MS=oldDelay;
    globalThis.fetch=oldFetch;
    streams.forEach((s,i)=>{if(descriptors[i])Object.defineProperty(s,"isTTY",descriptors[i]);else delete s.isTTY;});
  });
  process.env.PATH=bin+":"+oldPath;
  streams.forEach(s=>Object.defineProperty(s,"isTTY",{value:true,configurable:true}));
  globalThis.fetch=async()=>new Response(JSON.stringify({models:[{name:"test",digest:"local"}]}));
  const events=[];
  const options={pkg:dirname(dirname(fileURLToPath(import.meta.url))),version:"test",state,work,paths:[],
    cfg:{providers:{ollama:{models:[{id:"test"}]}}},model:"ollama/test",exts:[],rest:[],hostEnv:{},user:{},
    trace:{runId:"00000000-0000-4000-8000-000000000001",mode:"metadata",record:(event,metadata)=>events.push({event,metadata})}};
  process.env.AB_TEST_RUN_MS="50";
  assert.equal((await runAppleContainer(options)).code,0);
  assert.ok(!events.some(e=>e.event==="container_stop"));
  assert.deepEqual(readdirSync(join(state,"container-runs")),[]);
  process.env.AB_TEST_RUN_MS="2000";
  const result=await runAppleContainer({...options,hostEnv:{AGENTBOX_DEADLINE:String((Date.now()+1000)/1000)}});
  assert.equal(result.code,124);assert.equal(result.reason,"deadline");
  assert.ok(events.some(e=>e.event==="container_stop"&&e.metadata.reason==="deadline"));
  assert.deepEqual(readdirSync(join(state,"container-runs")),[]);
});
