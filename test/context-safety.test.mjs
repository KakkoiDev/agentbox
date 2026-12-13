import {test} from "node:test";
import assert from "node:assert/strict";
import {smallContextSettings,installContextSafety} from "../lib/context-safety.mjs";
test("small-context compaction keeps a short tail and preserves explicit model settings",()=>{
 const original={quietStartup:"header"};const out=smallContextSettings(original,[{provider:"majorana",id:"fast",contextWindow:32768}]);
 assert.equal(out.compaction.modelOverrides['majorana/fast'].keepRecentTokens,4096);assert.equal(out.compaction.modelOverrides['majorana/fast'].reserveTokens,12288);assert.deepEqual(original,{quietStartup:"header"});
});
test("one-token requests abort and compact before retry; recovery is bounded across custom turns",()=>{
 const events={},messages=[],pi={on:(n,fn)=>events[n]=fn,sendMessage:(...args)=>messages.push(args)};let aborted=0,compacted=0;
 installContextSafety(pi);const ctx={model:{contextWindow:32768},abort:()=>{aborted++;},compact:opts=>{compacted++;opts.onComplete();},ui:{notify:()=>{}}};
 for(let i=0;i<4;i++){events.before_provider_request({payload:{max_tokens:1}},ctx);events.agent_settled({},ctx);}
 assert.equal(aborted,4);assert.equal(compacted,2);assert.equal(messages.length,2);
 events.input();events.before_provider_request({payload:{max_tokens:1}},ctx);events.agent_settled({},ctx);assert.equal(compacted,3);
});
