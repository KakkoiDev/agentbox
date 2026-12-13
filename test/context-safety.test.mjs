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

test('compaction callbacks cannot resume or notify a replaced session',()=>{
 const hooks={};let callbacks,sent=0,notified=0;
 installContextSafety({on:(n,f)=>hooks[n]=f,sendMessage:()=>sent++});
 const ctx={model:{contextWindow:32768},abort:()=>{},compact:o=>{callbacks=o;},ui:{notify:()=>notified++}};
 hooks.before_provider_request({payload:{max_tokens:1}},ctx);hooks.agent_settled({},ctx);hooks.session_shutdown({reason:'reload'});
 callbacks.onComplete();callbacks.onError(Error('late'));assert.equal(sent,0);assert.equal(notified,0);
});
test('stale callback contexts are ignored while unrelated callback errors stay visible',()=>{
 const hooks={};let callbacks;
 installContextSafety({on:(n,f)=>hooks[n]=f,sendMessage:()=>{throw Error('This extension ctx is stale after session replacement or reload. old session');}});
 const ctx={model:{contextWindow:32768},abort:()=>{},compact:o=>{callbacks=o;}};
 hooks.before_provider_request({payload:{max_tokens:1}},ctx);hooks.agent_settled({},ctx);assert.doesNotThrow(()=>callbacks.onComplete());
 const other={};let completion;
 installContextSafety({on:(n,f)=>other[n]=f,sendMessage:()=>{throw Error('unexpected transport failure');}});
 const otherCtx={...ctx,compact:o=>{completion=o.onComplete;}};
 other.before_provider_request({payload:{max_tokens:1}},otherCtx);other.agent_settled({},otherCtx);
 assert.throws(completion,/unexpected transport failure/);
});
