import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,realpathSync} from 'node:fs';
import {dirname,resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {tempDir} from './temp-dir.mjs';
import {installPlanning} from '../extensions/planning/planning.mjs';

const which=spawnSync('which',['pi'],{encoding:'utf8'});
const executable=which.status===0?realpathSync(which.stdout.trim()):null;
const sdk=executable&&[
 resolve(dirname(executable),'../lib/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js'),
 resolve(dirname(executable),'../index.js'),
].find(existsSync);
for(const operation of ['reload','dispose'])test(`real Pi ${operation} retires an in-flight planning callback`,{skip:!sdk,timeout:15000},async()=>{
 const {createAgentSession,DefaultResourceLoader,SettingsManager,SessionManager}=await import(pathToFileURL(sdk));
 const cwd=tempDir('ab-lifecycle-'),agentDir=join(cwd,'agent');
 const settingsManager=SettingsManager.create(cwd,agentDir);
 let reply,started,signal,calls=0;
 const ready=new Promise(r=>{started=r;});
 const state={tasks:[{id:'001',files:['app/']}],active:'001'};
 const loader=new DefaultResourceLoader({cwd,agentDir,settingsManager,noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true,
  extensionFactories:[pi=>installPlanning(pi,{cwd,env:{AGENTBOX_PLAN_SOCKET:'fixture'},ask:async(_request,s)=>{calls++;if(calls>1)return {ok:true,result:{needsBrief:true,tasks:[]}};signal=s;started();return new Promise(r=>{reply=r;});}})]});
 await loader.reload();
 const model={id:'fixture',name:'Fixture',provider:'fixture',api:'openai-completions',baseUrl:'http://127.0.0.1:1',reasoning:false,input:['text'],contextWindow:32768,maxTokens:2048,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}};
 const {session}=await createAgentSession({cwd,agentDir,model,settingsManager,resourceLoader:loader,sessionManager:SessionManager.inMemory()});
 try {
  const runner=session._extensionRunner,errors=[];
  runner.onError(e=>errors.push(e));
  // Exercise the real runner/SDK invalidation without making any inference request.
  const pending=runner.emit({type:'before_agent_start',prompt:'',systemPrompt:''});
  await ready;
  await session[operation]();
  if(operation==='reload')assert.equal(signal.aborted,true);
  const tools=session.getActiveToolNames();
  reply({ok:true,result:state});await pending;
  assert.deepEqual(errors,[]);
  assert.deepEqual(session.getActiveToolNames(),tools,'late response must not change tool selection');
  assert.equal(calls,1);
  if(operation==='reload'){
   await session._extensionRunner.emit({type:'before_agent_start',prompt:'',systemPrompt:''});
   assert.equal(calls,2,'replacement extension must remain usable');
   const payload=await session._extensionRunner.emitBeforeProviderRequest({tools:session.getActiveToolNames().map(name=>({type:'function',function:{name}}))});assert.deepEqual(payload.tools.map(t=>t.function.name),['plan']);
  }
 }finally{session.dispose();}
});
