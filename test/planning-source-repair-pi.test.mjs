import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {tempDir} from './temp-dir.mjs';
import {createWorkflow} from '../lib/workflow.mjs';
import {serveDelegation} from '../lib/delegation.mjs';
import {runProcess} from '../lib/workflow-git.mjs';

for(const failure of ['import','syntax'])test(`real Pi focuses ${failure} repair and requires a declared check across restart`, {skip:spawnSync('which',['pi']).status!==0,timeout:25000},async()=>{
 const root=tempDir('ab-source-repair-pi-'),work=join(root,'work'),agent=join(root,'pi'),stateFile=join(root,'host.json');
 for(const path of [work,agent])mkdirSync(path);
 const extension=join(root,'extension.ts');writeFileSync(extension,`export {default} from ${JSON.stringify(new URL('../extensions/planning/index.ts',import.meta.url).pathname)};`);
 const testSource="import unittest\nfrom implementation import read_file\nclass Behavior(unittest.TestCase):\n def test_read(self): self.assertEqual(read_file(), 42)\n";
 const broken=failure==='syntax'?'def read_file() return 0':'OTHER = 0';
 writeFileSync(join(work,'implementation.py'),broken+'\n');
 mkdirSync(join(work,'.venv'));writeFileSync(join(work,'.venv','binding.py'),'DEPENDENCY_UNCHANGED');writeFileSync(join(work,'test_behavior.py'),testSource);
 let checks=0;const make=()=>createWorkflow({work,stateFile,requireRoadmap:true,runCheck:(argv,signal)=>{checks++;return runProcess(argv[0],argv.slice(1),work,{signal,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});}});
 let manager=make(),broker,server,count=0,steps=[],advertised=[],payloads=[];
 await manager.run({action:'roadmap',intent:'Read value',items:['Read value']});
 await manager.run({action:'prepare',intent:'Read value',tasks:[{title:'Read value',kind:'code',files:['implementation.py','test_behavior.py'],test_files:['test_behavior.py'],done_when:'Read returns 42',checks:[{argv:['python3','-m','unittest','test_behavior']}]}]});
 writeFileSync(join(work,'test_behavior.py'),testSource+'\n');await manager.run({action:'progress',discovery:false});
 const baseline=JSON.parse(readFileSync(stateFile,'utf8')).tasks[0].baseline;
 const reconcile={name:'plan',args:{action:'reconcile',decision:'continue',summary:'Resume unchanged behavior'}};
 const stale=i=>({name:'bash',args:{command:`printf leak > leak-${i}.txt`}});
 try{
  server=createServer(async(req,res)=>{
   let body='';for await(const chunk of req)body+=chunk;const payload=JSON.parse(body);payloads.push(payload);advertised.push(payload.tools.map(t=>t.function.name));
   const step=steps[count++];if(step?.name==='plan')step.args.request_id=manager.status().review.request_id;
   const delta=step?{role:'assistant',tool_calls:[{index:0,id:'call'+count,type:'function',function:{name:step.name,arguments:JSON.stringify(step.args)}}]}:{role:'assistant',content:'Checks verified.'};
   const chunk=(delta,finish_reason)=>JSON.stringify({id:'chat'+count,object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta,finish_reason}]});
   res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: '+chunk(delta,null)+'\n\ndata: '+chunk({},step?'tool_calls':'stop')+'\n\ndata: [DONE]\n\n');
  });await new Promise(r=>server.listen(0,'127.0.0.1',r));
  writeFileSync(join(agent,'models.json'),JSON.stringify({providers:{fixture:{baseUrl:`http://127.0.0.1:${server.address().port}/v1`,api:'openai-completions',apiKey:'fixture',models:[{id:'fixture',name:'Fixture',reasoning:false,input:['text'],contextWindow:32768,maxTokens:2048,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}}]}}}));
  const run=()=>runProcess('pi',['--model','fixture/fixture','-e',extension,'-p','continue'],work,{timeout:12000,env:{...process.env,PI_CODING_AGENT_DIR:agent,AGENTBOX_CHECKPOINT_WORKERS:"0",AGENTBOX_PLAN_SOCKET:broker.socket}});
  broker=await serveDelegation(manager,join(root,'plan.sock'));
  steps=[reconcile,{name:'task_check',args:{action:'red'}},...Array.from({length:6},(_,i)=>failure==='syntax'&&i===0?{name:'write',args:{path:join(work,'.venv','binding.py'),content:'x'}}:stale(i))];
  const first=await run();assert.equal(first.code,0,first.out+first.err);
  assert.ok(!advertised[2].includes('bash'),'actual provider must hide discovery after import failure below eight calls: '+JSON.stringify(manager.status())+'\n'+first.out);
  assert.equal(count,8,'six varied stale calls stop normally');assert.equal(checks,1);assert.equal(manager.status().executionProgress.calls,0);assert.equal(manager.status().executionProgress.checkRepair,true);assert.equal(manager.status().tasks[0].red,null);
  for(let i=0;i<6;i++)assert.equal(existsSync(join(work,`leak-${i}.txt`)),false,'hidden tool dispatch must not execute');
  await broker.close();manager=make();broker=await serveDelegation(manager,join(root,'plan2.sock'));count=0;advertised=[];payloads=[];
  steps=[reconcile,{name:'edit',args:{path:'implementation.py',oldText:broken,newText:'def read_file(): return 0'}},stale('after-edit'),{name:'task_check',args:{action:'red'}},{name:'edit',args:{path:'implementation.py',oldText:'return 0',newText:'return 42'}},{name:'task_check',args:{action:'verify'}}];
  const second=await run();assert.equal(second.code,0,second.out+second.err);
  assert.ok(!advertised[1].includes('bash'),'persisted repair survives a real Pi restart');assert.ok(!advertised[2].includes('bash'),'stub edit must reach declared red before discovery reopens');assert.ok(advertised[2].includes('task_check'));assert.equal(existsSync(join(work,'leak-after-edit.txt')),false);
  if(failure==='syntax'){assert.deepEqual(payloads[1].tools.map(t=>t.function.name).sort(),['edit','write']);for(const tool of payloads[1].tools)assert.deepEqual(tool.function.parameters.properties.path.enum,['implementation.py']);assert.match(JSON.stringify(payloads[1].messages),/NEXT: Fix implementation.py:1 now: SyntaxError/);assert.match(JSON.stringify(payloads[1].messages),/def read_file\(\) return 0/);assert.equal(readFileSync(join(work,'.venv','binding.py'),'utf8'),'DEPENDENCY_UNCHANGED');}
  assert.equal(checks,3,'source collection failure, assertion red and green each execute once');assert.equal(manager.status().tasks[0].status,'done',second.out);assert.deepEqual(JSON.parse(readFileSync(stateFile,'utf8')).tasks[0].baseline,baseline);assert.equal(readFileSync(join(work,'test_behavior.py'),'utf8'),testSource+'\n');
 }finally{await broker?.close();if(server)await new Promise(r=>server.close(r));}
});
