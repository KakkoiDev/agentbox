import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {existsSync,realpathSync,mkdirSync,writeFileSync} from 'node:fs';
import {dirname,resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {tempDir} from './temp-dir.mjs';
import {installContextSafety} from '../lib/context-safety.mjs';
const which=spawnSync('which',['pi'],{encoding:'utf8'}),executable=which.status===0?realpathSync(which.stdout.trim()):null;
const sdk=executable&&[resolve(dirname(executable),'../lib/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js'),resolve(dirname(executable),'../index.js')].find(existsSync);

test('real Pi starves on retained thinking absent from wire payload, then recovers without compaction',{skip:!sdk,timeout:20000},async()=>{
 const {createAgentSession,DefaultResourceLoader,SettingsManager,SessionManager}=await import(pathToFileURL(sdk));
 const cwd=tempDir('ab-context-wire-'),agentDir=join(cwd,'agent');mkdirSync(agentDir);
 const requests=[];const server=createServer(async(req,res)=>{
  let body='';for await(const chunk of req)body+=chunk;const payload=JSON.parse(body);requests.push(payload);
  res.writeHead(200,{'content-type':'text/event-stream'});
  const chunk=(delta,finish_reason)=>JSON.stringify({id:'test',object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta,finish_reason}]});
  res.end(`data: ${chunk({role:'assistant',content:'Recovered.'},null)}\n\ndata: ${chunk({},'stop')}\n\ndata: [DONE]\n\n`);
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const baseUrl=`http://127.0.0.1:${server.address().port}/v1`;
 writeFileSync(join(agentDir,'models.json'),JSON.stringify({providers:{ollama:{baseUrl,api:'openai-completions',apiKey:'fixture',models:[{id:'fixture',name:'Fixture',reasoning:true,input:['text'],contextWindow:32768,maxTokens:8192,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}}]}}}));
 const settingsManager=SettingsManager.inMemory({compaction:{enabled:false}}),manager=SessionManager.inMemory(),now=Date.now();
 manager.appendMessage({role:'user',content:'Continue the prepared task.',timestamp:now-3000});
 manager.appendMessage({role:'assistant',content:[{type:'thinking',thinking:'discarded internal thinking '.repeat(7000)}],api:'openai-completions',provider:'ollama',model:'fixture',stopReason:'length',timestamp:now-2000,usage:{input:100,output:50000,cacheRead:0,cacheWrite:0,totalTokens:50100,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}});
 manager.appendMessage({role:'user',content:'Pick up from the existing plan and act.',timestamp:now-1000});
 const originalLimits=[],compactions=[];
 const loader=new DefaultResourceLoader({cwd,agentDir,settingsManager,noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true,extensionFactories:[pi=>{
  pi.on('before_provider_request',e=>{originalLimits.push(e.payload.max_tokens??e.payload.max_completion_tokens);});
  pi.on('session_before_compact',e=>{compactions.push(e);});
  installContextSafety(pi);
 }]});await loader.reload();
 let session;
 try{
  ({session}=await createAgentSession({cwd,agentDir,model:{id:'fixture',name:'Fixture',provider:'ollama',api:'openai-completions',baseUrl,reasoning:true,input:['text'],contextWindow:32768,maxTokens:8192,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}},resourceLoader:loader,settingsManager,sessionManager:manager}));
  await session.prompt('Continue.');
  assert.deepEqual(originalLimits,[1],'replay must reproduce the SDK clamp, not inject a fake limit');
  assert.equal(requests.length,1);assert.ok((requests[0].max_tokens??requests[0].max_completion_tokens)>=1024);assert.equal(compactions.length,0);
  assert.ok(!JSON.stringify(requests[0].messages).includes('discarded internal thinking'));
  assert.ok(session.messages.some(m=>m.role==='assistant'&&m.content?.some(c=>c.text==='Recovered.')));
 }finally{session?.dispose();await new Promise(r=>server.close(r));}
});
