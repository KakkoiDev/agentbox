import {test} from "node:test";
import assert from "node:assert/strict";
import {smallContextSettings,installContextSafety,recoverPayloadBudget} from "../lib/context-safety.mjs";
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

test('starved local request uses the final wire payload instead of compacting fresh history',()=>{
 const hooks={},warnings=[];let aborts=0,compactions=0;
 installContextSafety({on:(n,f)=>hooks[n]=f});
 const model={provider:'ollama',api:'openai-completions',baseUrl:'http://127.0.0.1:11434/v1',contextWindow:32768,maxTokens:16384};
 const payload={max_tokens:1,messages:[{role:'developer',content:'s'.repeat(14000)},{role:'user',content:'summary'.repeat(1600)},{role:'user',content:'act'.repeat(1300)}],tools:[{type:'function',function:{name:'edit',parameters:{type:'object'}}}]};
 const original=structuredClone(payload),ctx={model,abort:()=>aborts++,compact:()=>compactions++,ui:{notify:m=>warnings.push(m)}};
 const next=hooks.before_provider_request({payload},ctx);
 assert.ok(next.max_tokens>=1024);assert.ok(next.max_tokens<=model.maxTokens);assert.deepEqual(payload,original);assert.deepEqual(next.messages,payload.messages);assert.deepEqual(next.tools,payload.tools);
 hooks.agent_settled({},ctx);assert.equal(aborts,0);assert.equal(compactions,0);assert.deepEqual(warnings,[]);
 const alternate=recoverPayloadBudget({...payload,max_tokens:undefined,max_completion_tokens:1},model);assert.ok(alternate.max_completion_tokens>=1024);
 for(const other of [{...model,baseUrl:'https://example.com/v1'},{...model,api:'anthropic-messages'}])assert.equal(recoverPayloadBudget(payload,other),undefined);
 for(const messages of [[{role:'user',content:'x'.repeat(70000)}],[{role:'user',content:[{type:'image_url',image_url:{url:'https://example.com/x'}}]}]])assert.equal(recoverPayloadBudget({...payload,messages},model),undefined);
 assert.equal(recoverPayloadBudget({...payload,max_tokens:8192},model),undefined);
});

test('genuine pressure still compacts once and uncompactable history does not enqueue a retry loop',()=>{
 const hooks={},warnings=[],sent=[];let aborts=0,compactions=0;
 installContextSafety({on:(n,f)=>hooks[n]=f,sendMessage:m=>sent.push(m)});
 const ctx={model:{provider:'ollama',api:'openai-completions',baseUrl:'http://localhost:11434/v1',contextWindow:32768,maxTokens:16384},abort:()=>aborts++,compact:o=>{compactions++;o.onError(Error('Nothing to compact (session too small)'));},ui:{notify:m=>warnings.push(m)}};
 hooks.before_provider_request({payload:{max_tokens:1,messages:[{role:'user',content:'x'.repeat(70000)}]}},ctx);hooks.agent_settled({},ctx);
 assert.equal(aborts,1);assert.equal(compactions,1);assert.equal(sent.length,0);assert.match(warnings[0],/No compactable history remains/);assert.doesNotMatch(warnings[0],/resume in a fresh session/);
});
