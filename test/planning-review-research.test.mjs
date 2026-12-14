import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {spawnSync} from 'node:child_process';
import {serveDelegation} from '../lib/delegation.mjs';
import {runProcess} from '../lib/workflow-git.mjs';
import {join} from 'node:path';
import {tempDir} from './temp-dir.mjs';
import {createWorkflow} from '../lib/workflow.mjs';
import {installPlanning} from '../extensions/planning/planning.mjs';
async function fixture(){
 const root=tempDir('ab-review-research-'),work=join(root,'work'),stateFile=join(root,'host.json');mkdirSync(work);
 const make=online=>createWorkflow({work,stateFile,requireRoadmap:true,online,runCheck:async()=>({code:0,out:'',err:''})});
 let manager=make(false);await manager.run({action:'roadmap',intent:'Document',items:['Document']});await manager.run({action:'prepare',intent:'Document',tasks:[{title:'Document',kind:'docs',files:['README.md'],done_when:'Document',checks:[{argv:['true']}]}]});manager=make(true);await manager.run({action:'request',text:'Update the existing document',userInput:true});
 return {work,stateFile,manager,make};
}
test('review research stops after evidence; varied stale calls cannot reopen it',async()=>{
 const {manager,work}=await fixture(),hooks={};let active=['plan','web_search','web_fetch','read'];
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:()=>{},getActiveTools:()=>active,setActiveTools:t=>active=t},{cwd:work,env:{AGENTBOX_PLAN_SOCKET:'fixture'},ask:async r=>{try{return {ok:true,result:await manager.run(r)}}catch(e){return {ok:false,error:e.message}}}});
 await hooks.before_agent_start({prompt:'Update the existing document',systemPrompt:''});
 for(const [toolName,input] of [['web_search',{query:'Textual testing'}],['web_fetch',{url:'https://textual.textualize.io/guide/testing/'}]]){
  assert.equal(await hooks.tool_call({toolName,input}),undefined);
  await hooks.tool_result({toolName,input,isError:false,content:[{type:'text',text:'primary evidence'}]});
 }
 const payload=await hooks.before_provider_request({payload:{tools:active.map(name=>({type:'function',function:{name}}))}});
 assert.deepEqual(payload.tools.map(t=>t.function.name),['plan']);
 for(let i=0;i<6;i++){
  const blocked=await hooks.tool_call({toolName:'web_search',input:{query:'varied '+i}});
  assert.equal(blocked.block,true);if(i===5)assert.equal(blocked.terminate,true);
 }
 assert.equal(manager.status().needsReview,true);assert.equal(manager.status().tasks.length,1);
});
test('failed review research attempts stay bounded across host restart and same user input',async()=>{
 const {manager,make}=await fixture();
 for(let i=0;i<8;i++)await manager.run({action:'review_research',tool:i%2?'web_fetch':'web_search',input:i%2?{url:'https://example.org/'+i}:{query:'query '+i}});
 const resumed=make(true);await resumed.run({action:'request',text:'Update the existing document',userInput:true});
 await assert.rejects(resumed.run({action:'review_research',tool:'web_search',input:{query:'different again'}}),/exhausted/);
 assert.equal(resumed.status().reviewResearch.calls,8);
});

test('real Pi review research dispatch hides satisfied tools and normally terminates varied stale calls across restart',{skip:spawnSync('which',['pi']).status!==0,timeout:20000},async()=>{
 const {manager,work,make}=await fixture(),root=tempDir('ab-review-provider-'),agentDir=join(root,'pi');mkdirSync(agentDir);
 const extension=join(root,'fixture.mjs'),dispatched=join(root,'dispatched.jsonl');
 writeFileSync(extension,`import {appendFileSync} from 'node:fs';import {installPlanning} from ${JSON.stringify(new URL('../extensions/planning/planning.mjs',import.meta.url).href)};
 export default function(pi){for(const name of ['web_search','web_fetch'])pi.registerTool({name,label:name,description:'Fixture research',parameters:{type:'object',properties:{query:{type:'string'},url:{type:'string'}}},execute:async(_id,input)=>{appendFileSync(${JSON.stringify(dispatched)},JSON.stringify({name,input})+'\\n');return {content:[{type:'text',text:'Textual primary documentation'}]};}});installPlanning(pi);}`);
 let count=0,phase=0,broker,server;const schemas=[];
 try{
  broker=await serveDelegation(manager,join(root,'plan.sock'));
  server=createServer(async(req,res)=>{
   let body='';for await(const chunk of req)body+=chunk;const payload=JSON.parse(body);schemas.push(payload.tools.map(t=>t.function.name));
   const n=count++,name=phase===0&&n===1?'web_fetch':'web_search',args=phase===0&&n===0?{query:'Textual testing'}:name==='web_fetch'?{url:'https://textual.textualize.io/guide/testing/'}:{query:'varied stale '+n};
   const delta={role:'assistant',tool_calls:[{index:0,id:'call'+count,type:'function',function:{name,arguments:JSON.stringify(args)}}]};
   const chunk=(delta,finish_reason)=>JSON.stringify({id:'chat'+count,object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta,finish_reason}]});
   res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: '+chunk(delta,null)+'\n\ndata: '+chunk({},'tool_calls')+'\n\ndata: [DONE]\n\n');
  });await new Promise(r=>server.listen(0,'127.0.0.1',r));
  writeFileSync(join(agentDir,'models.json'),JSON.stringify({providers:{fixture:{baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',api:'openai-completions',apiKey:'fixture',models:[{id:'fixture',name:'Fixture',reasoning:false,input:['text'],contextWindow:32768,maxTokens:2048,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}}]}}}));
  const run=()=>runProcess('pi',['--model','fixture/fixture','-e',extension,'-p','Update the existing document'],work,{timeout:12000,env:{...process.env,PI_CODING_AGENT_DIR:agentDir,AGENTBOX_PLAN_SOCKET:broker.socket}});
  const first=await run();assert.equal(first.code,0,first.out+'\n'+first.err);assert.equal(count,8,first.out);assert.doesNotMatch(first.out+first.err,/Operation aborted|This operation was aborted/);
  assert.ok(schemas[0].includes('web_search'));assert.ok(schemas[1].includes('web_fetch'));for(const names of schemas.slice(2))assert.deepEqual(names,['plan']);
  assert.equal(readFileSync(dispatched,'utf8').trim().split('\n').length,2,'hidden stale calls must not reach tool execute');assert.equal(manager.status().research.searches,1);assert.equal(manager.status().research.pages,1);
  await broker.close();broker=await serveDelegation(make(true),join(root,'next.sock'));phase=1;count=0;schemas.length=0;
  const second=await run();assert.equal(second.code,0,second.out+'\n'+second.err);assert.equal(count,6,second.out);for(const names of schemas)assert.deepEqual(names,['plan']);assert.equal(readFileSync(dispatched,'utf8').trim().split('\n').length,2);
 }finally{await broker?.close();if(server)await new Promise(r=>server.close(r));}
});

test('duplicate review attempts consume the persisted budget, while a changed real request starts fresh research',async()=>{
 const {manager,make}=await fixture(),attempt={action:'review_research',tool:'web_fetch',input:{url:'https://example.org/unavailable'}};
 await manager.run(attempt);await assert.rejects(manager.run(attempt),/Duplicate/);
 assert.equal(make(true).status().reviewResearch.calls,2);
 await manager.run({action:'request',text:'Actually change the document requirements',userInput:false});assert.equal(manager.status().reviewResearch.calls,2);
 await manager.run({action:'request',text:'Actually change the document requirements',userInput:true});assert.equal(manager.status().reviewResearch.calls,0);
});
