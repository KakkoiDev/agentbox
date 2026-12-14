import {test} from 'node:test';import assert from 'node:assert/strict';
import {createServer} from 'node:http';import {mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {join,dirname} from 'node:path';import {fileURLToPath} from 'node:url';import {spawnSync} from 'node:child_process';
import {tempDir} from './temp-dir.mjs';import {createWorkflow} from '../lib/workflow.mjs';
import {serveDelegation} from '../lib/delegation.mjs';import {runProcess} from '../lib/workflow-git.mjs';

const pkg=dirname(dirname(fileURLToPath(import.meta.url)));
test('real Pi creates roadmap, clarifies, prepares, inspects and completes an actual red/green cycle',{skip:process.platform!=='darwin'||spawnSync('which',['pi']).status!==0,timeout:30000},async()=>{
 const {inspectionProfile}=await import('../lib/workflow-inspection.mjs');const {sessionProfile}=await import('../lib/sandbox.mjs');
 const root=tempDir('ab-pi-inspect-'),work=join(root,'project'),state=join(root,'pi'),tmp=join(root,'tmp');for(const p of [work,state,tmp])mkdirSync(p);
 const profile=join(root,'inspect.sb');writeFileSync(profile,inspectionProfile({home:process.env.HOME,work,tmp}));
 const commands=["printf forbidden > blocked.txt",'git status --short; git log --oneline -3; git branch --show-current','diff -r . . | head -20; git status --short 2>/dev/null | head','git status --short 2>&1 | head; git branch --show-current 2>&1',`python3 -c "import pathlib; print('ok')" 2>&1 | tail -2`,`python3 -c "import pathlib; print('ok')" 2>&1 | tail -2`,`git diff; python3 -c "import pathlib; print('ok')"`];
 assert.equal(spawnSync('git',['init','-b','main'],{cwd:work}).status,0);
 const checks=[{argv:[process.execPath,'--test','answer.test.mjs']}];
 const testSource="import {test} from 'node:test'; import assert from 'node:assert/strict'; import {readFileSync} from 'node:fs'; test('requested exact bytes',()=>assert.equal(readFileSync('answer.txt','utf8'),'READY'+String.fromCharCode(10)));";
 let steps=[...commands.map(command=>({name:'bash',arguments:{command}})),{name:'plan',arguments:{action:'prepare',intent:'Produce READY',tasks:[{title:'Write answer',kind:'code',files:['answer.txt','answer.test.mjs'],test_files:['answer.test.mjs'],done_when:'Exact READY and newline',checks}]}},{name:'bash',arguments:{command:"printf WRONG > answer.txt\ncat > answer.test.mjs <<'TEST'\n"+testSource+"\nTEST"}},{name:'plan',arguments:{action:'red'}},{name:'bash',arguments:{command:"printf 'READY\\n' > answer.txt"}},{name:'plan',arguments:{action:'verify'}}];
 const prepareIndex=steps.findIndex(s=>s.name==='plan'&&s.arguments.action==='prepare');steps.splice(prepareIndex+1,0,...Array.from({length:8},(_,i)=>({name:'bash',arguments:{command:`printf inspect-${i}`}})),{name:'write_task_test',arguments:{content:testSource}});
 // Reproduce the live failure: a test already exists, discovery exhausts again, then red/edit must remain usable.
 const redIndex=steps.findIndex(s=>s.name==='plan'&&s.arguments.action==='red');
 steps.splice(redIndex,0,...Array.from({length:8},(_,i)=>({name:'bash',arguments:{command:`printf followup-${i}`}})),...Array.from({length:3},()=>({name:'plan',arguments:{action:'status'}})));
 for(const step of steps)if(step.name==='plan'&&['red','verify'].includes(step.arguments.action))step.name='task_check';
 const implementationIndex=steps.findIndex(s=>s.name==='bash'&&s.arguments.command==="printf 'READY\\n' > answer.txt");
 assert.notEqual(implementationIndex,-1);
 steps[implementationIndex]={name:'edit',arguments:{path:'answer.txt',oldText:'WRONG',newText:'READY\n'}};
 const inspections=[],forcedToolsets=[],recoveryCheckToolsets=[];let count=0,broker,server;
 try {
  const manager=createWorkflow({work,requireBrief:true,requireRoadmap:true,stateFile:join(root,'host.json'),runInspect:(command,signal,seconds)=>runProcess('sandbox-exec',['-f',profile,'/bin/bash','-c',command],work,{signal,timeout:seconds*1000,env:{...process.env,GIT_OPTIONAL_LOCKS:'0',PYTHONDONTWRITEBYTECODE:'1'}}),runCheck:(argv,signal)=>runProcess(argv[0],argv.slice(1),work,{signal}),onEvent:(event,result)=>{if(event==='inspection')inspections.push(result);}});
  broker=await serveDelegation(manager,join(tmp,'plan.sock'));
  server=createServer(async(req,res)=>{
   let body='';for await(const chunk of req)body+=chunk;const requestBody=JSON.parse(body);
   const step=steps[count++];if(step?.name==='task_check'&&step.arguments.action==='red')recoveryCheckToolsets.push(requestBody.tools.map(t=>t.function.name));if(step?.name==='write_task_test')forcedToolsets.push(requestBody.tools.map(t=>t.function.name));if(step?.arguments?.request_id==='CURRENT')step.arguments.request_id=manager.status().review.request_id;const delta=step?{role:'assistant',tool_calls:[{index:0,id:`call${count}`,type:'function',function:{name:step.name,arguments:JSON.stringify(step.arguments)}}]}:{role:'assistant',content:'Verified.'};
   res.writeHead(200,{'content-type':'text/event-stream'});
   const chunk=(delta,finish_reason)=>JSON.stringify({id:`chat${count}`,object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta,finish_reason}]});
   res.end(`data: ${chunk(delta,null)}\n\ndata: ${chunk({},step?'tool_calls':'stop')}\n\ndata: [DONE]\n\n`);
  });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=server.address().port;
  writeFileSync(join(state,'models.json'),JSON.stringify({providers:{fixture:{baseUrl:`http://127.0.0.1:${port}/v1`,api:'openai-completions',apiKey:'fixture',models:[{id:'fixture',name:'Fixture',reasoning:false,input:['text'],contextWindow:32768,maxTokens:2048,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}}]}}}));
  const parent=join(root,'parent.sb');writeFileSync(parent,sessionProfile({home:process.env.HOME,work,state,tmp,readable:[pkg],port}));
  const implementationSteps=steps;steps=[{name:'plan',arguments:{action:'roadmap',intent:'Read files in a terminal browser',items:['Write answer']}},{name:'plan',arguments:{action:'brief',intent:'Read files in a terminal browser',user_flow:'Navigate and preview files',success:'Workflow matches the user choice',questions:['Should browsing be read-only, and should opening a file preview text in place?']}}];
  const first=await runProcess('sandbox-exec',['-f',parent,'pi','--model','fixture/fixture','-e',join(pkg,'extensions/planning/index.ts'),'-p','Build a file browser.'],work,{timeout:20000,env:{...process.env,PI_CODING_AGENT_DIR:state,AGENTBOX_PLAN_SOCKET:broker.socket}});
  assert.equal(first.code,0,first.out+'\n'+first.err);assert.equal(count,3,'clarification must settle without an automatic roadmap turn');assert.equal(manager.status().clarification.waiting,true);
  steps=[{name:'plan',arguments:{action:'brief',intent:'Read-only browser with preview',user_flow:'Navigate directories and preview text in place',success:'Read-only navigation and exact answer artifact for this fixture',assumptions:[],questions:[]}},...implementationSteps];count=0;
  const result=await runProcess('sandbox-exec',['-f',parent,'pi','--model','fixture/fixture','-e',join(pkg,'extensions/planning/index.ts'),'-p','Read-only with in-place previews. For this fixture implement the requested answer file using a plan.'],work,{timeout:20000,env:{...process.env,PI_CODING_AGENT_DIR:state,AGENTBOX_PLAN_SOCKET:broker.socket}});
  assert.equal(result.code,0,result.out+'\n'+result.err);
  assert.equal(manager.status().clarification.waiting,false,'real new user input must release the question pause');
  assert.equal(inspections.length,commands.length,result.out+'\n'+result.err);
  assert.notEqual(inspections[0].code,0);assert.equal(existsSync(join(work,'blocked.txt')),false);
  assert.ok(inspections.slice(1).every(r=>r.code===0),JSON.stringify(inspections));
  assert.equal(manager.status().active,null,JSON.stringify(manager.status()));assert.equal(manager.status().tasks[0]?.status,'done',result.out+'\n'+result.err);
  const taskEvidence=readFileSync(join(work,'.agentbox/plan/tasks/001.md'),'utf8');assert.match(taskEvidence,/Red evidence/);assert.match(taskEvidence,/Exit 1; tests 1/);assert.match(taskEvidence,/Exit 0; tests 1/);
  assert.equal(readFileSync(join(work,'answer.txt'),'utf8'),'READY\n');assert.match(readFileSync(join(work,'.agentbox/plan/ROADMAP.md'),'utf8'),/\[x\]/);
  steps=[{name:'plan',arguments:{action:'reconcile',request_id:'CURRENT',decision:'update',summary:'The exact answer is verified. The new request adds documentation, so retain task 001 and append a README task.',intent:'Exact answer and documentation',tasks:[{title:'Document answer',kind:'docs',files:['README.md'],done_when:'README contains READY',checks:[{argv:[process.execPath,'-e',"if(require('fs').readFileSync('README.md','utf8')!=='READY')process.exit(1)"]}]}]}},{name:'bash',arguments:{command:'printf READY > README.md'}},{name:'plan',arguments:{action:'verify'}}];count=0;
  const followup=await runProcess('sandbox-exec',['-f',parent,'pi','--model','fixture/fixture','-e',join(pkg,'extensions/planning/index.ts'),'-p','Also document the answer in README.md. Preserve the completed answer task.'],work,{timeout:20000,env:{...process.env,PI_CODING_AGENT_DIR:state,AGENTBOX_PLAN_SOCKET:broker.socket}});
  assert.equal(followup.code,0,followup.out+'\n'+followup.err);assert.deepEqual(manager.status().tasks.map(t=>[t.id,t.status]),[['001','done'],['002','done']]);assert.equal(readFileSync(join(work,'README.md'),'utf8'),'READY');assert.equal(manager.status().needsReview,false);assert.equal(forcedToolsets.length,1);assert.ok(forcedToolsets[0].includes('write_task_test'));assert.ok(!forcedToolsets[0].includes('bash'));assert.ok(!forcedToolsets[0].includes('read'));assert.ok(forcedToolsets[0].includes('task_context'));assert.equal(recoveryCheckToolsets.length,1);assert.ok(!recoveryCheckToolsets[0].includes('plan'));assert.ok(recoveryCheckToolsets[0].includes('task_check'));assert.ok(recoveryCheckToolsets[0].includes('edit'));assert.ok(!recoveryCheckToolsets[0].includes('bash'));assert.ok(!recoveryCheckToolsets[0].includes('read'));assert.ok(recoveryCheckToolsets[0].includes('task_context'));
  steps=Array.from({length:4},()=>({name:'plan',arguments:{action:'status'}}));count=0;
  const loop=await runProcess('sandbox-exec',['-f',parent,'pi','--model','fixture/fixture','-e',join(pkg,'extensions/planning/index.ts'),'-p','Check the saved roadmap status.'],work,{timeout:20000,env:{...process.env,PI_CODING_AGENT_DIR:state,AGENTBOX_PLAN_SOCKET:broker.socket}});
  assert.equal(loop.code,0,loop.out+'\n'+loop.err);assert.equal(count,4,'loop stop must settle instead of generating another request');assert.doesNotMatch(loop.out+'\n'+loop.err,/This operation was aborted|Operation aborted/);
  steps=[{name:'plan',arguments:{action:'reconcile',request_id:'CURRENT',decision:'update',summary:'Add one bounded implementation task and preserve the two verified tasks.',intent:'Answer, documentation and bounded follow-up',tasks:[{title:'Bounded follow-up',kind:'code',files:['followup.mjs','followup.test.mjs'],test_files:['followup.test.mjs'],done_when:'Follow-up behavior passes',checks:[{argv:[process.execPath,'--test','followup.test.mjs']}]}]}},...Array.from({length:8},(_,i)=>({name:'bash',arguments:{command:`printf initial-${i}`}})),{name:'task_context',arguments:{}},{name:'task_context',arguments:{path:'followup.test.mjs'}},...Array.from({length:150},(_,i)=>({name:'bash',arguments:{command:`printf stalled-${i}`}}))];count=0;
  const bounded=await runProcess('sandbox-exec',['-f',parent,'pi','--model','fixture/fixture','-e',join(pkg,'extensions/planning/index.ts'),'-p','Also implement the follow-up behavior.'],work,{timeout:20000,env:{...process.env,PI_CODING_AGENT_DIR:state,AGENTBOX_PLAN_SOCKET:broker.socket}});
  assert.equal(bounded.code,0,bounded.out+'\n'+bounded.err);assert.equal(count,17,JSON.stringify(manager.status())+'\n'+bounded.out.slice(-5000)+'\n'+bounded.err);assert.doesNotMatch(bounded.out+'\n'+bounded.err,/This operation was aborted|Operation aborted/);assert.equal(manager.status().active,'003');assert.equal(manager.status().tasks[2].status,'pending');assert.equal(manager.status().executionProgress.calls,8);assert.equal(manager.status().executionProgress.contextReads,2);


 }finally{await broker?.close();if(server)await new Promise(resolve=>server.close(resolve));}
});
