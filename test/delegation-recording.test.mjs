import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,writeFileSync,appendFileSync,rmSync,symlinkSync} from "node:fs";
import {join} from "node:path";
import {mirrorChildTraces} from "../lib/delegation-recording.mjs";
import {createTrace} from "../lib/trace.mjs";
import {tempDir} from "./temp-dir.mjs";
import {readFileSync} from "node:fs";
const row=(event,content)=>JSON.stringify({schema:1,run_id:"child-id",source:"pi",seq:1,event,metadata:{role:"assistant"},content})+"\n";
test("streamed child traces survive workspace deletion, preserve Unicode boundaries and avoid duplicates",()=>{
 const root=tempDir("ab-mirror-"),input=join(root,"input"),output=join(root,"archive");mkdirSync(input);
 const trace=createTrace({root:output}),mirror=mirrorChildTraces(input,(event,metadata,content)=>trace.record(event,metadata,content));
 const file=join(input,"pi.jsonl"),bytes=Buffer.from(row("message_end",{text:"日本語",apiKey:"never store this"}));
 writeFileSync(file,bytes.subarray(0,bytes.length-3));mirror.poll();
 appendFileSync(file,bytes.subarray(bytes.length-3));mirror.poll();mirror.poll();
 const summary=mirror.close();trace.close();rmSync(input,{recursive:true});
 assert.equal(summary.records,1);assert.equal(summary.errors,0);assert.equal(summary.partialBytes,0);
 const text=readFileSync(trace.path,"utf8");assert.match(text,/日本語/);assert.doesNotMatch(text,/never store this/);
 assert.equal(text.split('\n').filter(Boolean).map(JSON.parse).filter(r=>r.event==="child_event").length,1);
});
test("caps, malformed records and partial tails are explicit; symlinks are never read",()=>{
 const root=tempDir("ab-mirror-limits-"),input=join(root,"input");mkdirSync(input);
 const outside=join(root,"outside.jsonl");writeFileSync(outside,row("secret",{text:"outside"}));symlinkSync(outside,join(input,"link.jsonl"));
 writeFileSync(join(input,"pi.jsonl"),"bad json\nnull\n"+row("tool_call",{})+'{"schema":');
 const events=[],mirror=mirrorChildTraces(input,(...args)=>events.push(args));const summary=mirror.close();
 assert.equal(summary.records,1);assert.equal(summary.malformed,2);assert.ok(summary.errors>0);assert.ok(summary.partialBytes>0);
 assert.equal(events.some(e=>e[1].child_event==="secret"),false);
 const capped=mirrorChildTraces(input,()=>{},{maxBytes:10});assert.equal(capped.close().truncated,true);
});
test("metadata mode omits child content and failed sinks are reported",()=>{
 const root=tempDir("ab-mirror-metadata-"),input=join(root,"input");mkdirSync(input);const file=join(input,"pi.jsonl");writeFileSync(file,row("tool_call",{text:"do not retain"}));
 const trace=createTrace({root:join(root,"out"),mode:"metadata"});const mirror=mirrorChildTraces(input,(event,metadata,content)=>trace.record(event,metadata,content));
 mirror.close();trace.close();assert.doesNotMatch(readFileSync(trace.path,"utf8"),/do not retain/);
 const failed=mirrorChildTraces(input,()=>{throw Error("disk full");});assert.ok(failed.close().errors>0);
});
