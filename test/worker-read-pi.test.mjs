import {test} from 'node:test';
import assert from 'node:assert/strict';
import {writeFileSync,readFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {spawnSync} from 'node:child_process';
import {tempDir} from './temp-dir.mjs';
import {createWorkflow} from '../lib/workflow.mjs';
import {serveDelegation} from '../lib/delegation.mjs';
import {runProcess} from '../lib/workflow-git.mjs';

test('real Pi alternating cached reads are rejected and scoped edit plus verification remain reachable', {skip:spawnSync('which',['pi']).status!==0,timeout:25000},async()=>{
 const root=tempDir('ab-reads-pi-'),work=join(root,'work'),agent=join(root,'pi'),stateFile=join(root,'state.json');mkdirSync(work);mkdirSync(agent);
 const source='def answer():\n    return 0\n',tests='import unittest\nfrom answer import answer\nclass Behavior(unittest.TestCase):\n def test_answer(self): self.assertEqual(answer(),42)\n';
 writeFileSync(join(work,'answer.py'),source);writeFileSync(join(work,'test_answer.py'),tests);
 const events=[];let checks=0;
 const manager=createWorkflow({work,stateFile,requireRoadmap:true,publish:async()=>({mode:'fixture'}),onEvent:(kind,data)=>events.push({kind,data}),runCheck:argv=>{checks++;return runProcess(argv[0],argv.slice(1),work,{env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});}});
 await manager.run({action:'roadmap',intent:'Return 42',items:['Return 42']});
 await manager.run({action:'prepare',intent:'Return 42',tasks:[{title:'Return 42',kind:'code',files:['answer.py','test_answer.py'],test_files:['test_answer.py'],done_when:'answer returns 42',checks:[{argv:['python3','-m','unittest','test_answer']}]}]});
 writeFileSync(join(work,'test_answer.py'),tests+'\n');await manager.run({action:'red'});
 writeFileSync(join(work,'answer.py'),'def answer():\n    return 1\n');await assert.rejects(manager.run({action:'verify'}));
 for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
 await manager.run({action:'task_context'});await manager.run({action:'task_context'});
 const before=JSON.parse(readFileSync(stateFile)),extension=join(root,'extension.ts');
 writeFileSync(extension,`import planning from ${JSON.stringify(new URL('../extensions/planning/index.ts',import.meta.url).pathname)};export default planning;`);
 const steps=[{name:'plan',arguments:{action:'reconcile',request_id:'CURRENT',decision:'continue',summary:'Same unfinished implementation.'}},
 ...Array.from({length:2},()=>['answer.py','test_answer.py'].map(path=>({name:'read',arguments:{path}}))).flat(),
 {name:'read',arguments:{path:'answer.py'}},
 {name:'edit',arguments:{path:'answer.py',oldText:'return 1',newText:'return 42'}},
 {name:'task_check',arguments:{action:'verify'}}];
 let count=0;const requests=[];let broker;
 const server=createServer(async(req,res)=>{
  let body='';for await(const c of req)body+=c;const p=JSON.parse(body);requests.push(p);const step=count++;
  if(step>steps.length){res.writeHead(500);res.end('{}');return;}
  const next=steps[step];
  if(next?.name==='plan')next.arguments.request_id=manager.status().review.request_id;
  const delta=next?{role:'assistant',tool_calls:[{index:0,id:'call'+step,type:'function',function:{name:next.name,arguments:JSON.stringify(next.arguments)}}]}:{role:'assistant',content:'Declared check passed.'};
  const finish=next?'tool_calls':'stop';
  const chunk=(delta,reason)=>JSON.stringify({id:'reads'+step,object:'chat.completion.chunk',created:1,model:'flint-fixture',choices:[{index:0,delta,finish_reason:reason}],...(reason?{usage:{prompt_tokens:1000,completion_tokens:100,total_tokens:1100}}:{})});
  res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: '+chunk(delta,null)+'\n\ndata: '+chunk({},finish)+'\n\ndata: [DONE]\n\n');
 });
 try{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  writeFileSync(join(agent,'settings.json'),JSON.stringify({retry:{enabled:false},compaction:{enabled:true,reserveTokens:64,keepRecentTokens:64}}));
  writeFileSync(join(agent,'models.json'),JSON.stringify({providers:{fixture:{baseUrl:`http://127.0.0.1:${server.address().port}/v1`,api:'openai-completions',apiKey:'fixture',models:[{id:'flint-fixture',name:'Fixture',reasoning:false,input:['text'],contextWindow:32768,maxTokens:8192,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}}]}}}));
  broker=await serveDelegation(manager,join(root,'plan.sock'));
  const result=await runProcess('pi',['--model','fixture/flint-fixture','-e',extension,'-p','continue'],work,{timeout:18000,env:{...process.env,PI_CODING_AGENT_DIR:agent,AGENTBOX_PLAN_SOCKET:broker.socket,AGENTBOX_CHECKPOINT_WORKERS:'1'}});
  assert.equal(result.code,0,result.out+'\n'+result.err);assert.equal(count,steps.length+1);
  const wire=requests.map(p=>JSON.stringify(p.messages)).join('\n');
  assert.match(wire,/already delivered twice/,'third read must be denied by real dispatch');
  assert.match(wire,/not unquestionable specifications/,'test integrity survives wire refresh');
  assert.doesNotMatch(result.out+'\n'+result.err,/Operation aborted|operation was aborted/);
  assert.equal(manager.status().tasks[0].status,'done');assert.equal(checks,3);
  assert.equal(readFileSync(join(work,'answer.py'),'utf8'),'def answer():\n    return 42\n');
  const after=JSON.parse(readFileSync(stateFile));assert.deepEqual(after.tasks[0].baseline,before.tasks[0].baseline);
 }finally{await broker?.close();await new Promise(r=>server.close(r));}
});
