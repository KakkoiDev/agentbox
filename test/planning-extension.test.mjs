import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installPlanning} from '../extensions/planning/planning.mjs';
async function visible(hooks,active){const payload={tools:active.map(name=>({type:'function',function:{name}}))};return ((await hooks.before_provider_request({payload}))??payload).tools.map(t=>t.function.name);}
function harness(state){const hooks={},tools=[],calls=[];installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t)},{env:{AGENTBOX_PLAN_SOCKET:'fake'},cwd:'/project',bash:{name:'bash',description:'shell',parameters:{type:'object'},execute:async()=>({content:[{type:'text',text:'active execution'}]})},ask:async req=>{calls.push(req);return {ok:true,result:req.action==='inspect'?{code:0,out:'inspection output',err:''}:state};}});return {hooks,tools,calls};}
test('planning blocks implementation before a roadmap and requests a plan before settling',async()=>{
 const {hooks,tools}=harness({tasks:[],active:null});assert.ok(tools.some(t=>t.name==='plan'));
 const start=await hooks.before_agent_start({prompt:'build a browser',systemPrompt:'base'});assert.match(start.systemPrompt,/ROADMAP.md/);
 assert.equal((await hooks.tool_call({toolName:'write',input:{path:'app.py'}})).block,true);
 assert.equal(await hooks.tool_call({toolName:'bash',input:{command:'rg --files'}}),undefined);
 assert.equal((await hooks.agent_before_settle({outcome:'completed'})).continue,true);
});
test('active scope and publisher gates remain enforced; verified tasks can settle',async()=>{
 const state={tasks:[{id:'001',files:['src/']}],active:'001'};const {hooks}=harness(state);
 assert.equal(await hooks.tool_call({toolName:'write',input:{path:'/project/src/a.py'}}),undefined);
 assert.equal((await hooks.tool_call({toolName:'write',input:{path:'/project/other.py'}})).block,true);
 assert.equal((await hooks.tool_call({toolName:'bash',input:{command:'git push'}})).block,true);
 state.active=null;assert.equal(await hooks.agent_before_settle({outcome:'completed'}),undefined);
});
test('discovery permits ordinary compound reads but repeated echo calls settle normally without aborting',async()=>{
 const {hooks}=harness({tasks:[],active:null});let aborted=0;const ctx={abort:()=>aborted++,ui:{notify:()=>{}}};
 assert.equal(await hooks.tool_call({toolName:'bash',input:{command:'pwd && ls -la; echo "---"; cat README.md 2>/dev/null | head -5'}},ctx),undefined);
 for(let i=0;i<3;i++)assert.equal(await hooks.tool_call({toolName:'bash',input:{command:'echo hi'}},ctx),undefined);
 assert.equal((await hooks.tool_call({toolName:'bash',input:{command:'echo hi'}},ctx)).block,true);assert.equal(aborted,0);
 assert.equal((await hooks.agent_before_settle({outcome:'completed'})).continue,false);
 hooks.input();assert.equal(await hooks.tool_call({toolName:'bash',input:{command:'echo hi'}},ctx),undefined);
});
test('varied blocked commands also have a finite budget',async()=>{
 const {hooks}=harness({tasks:[],active:null});let aborted=0;
 for(let i=0;i<6;i++)assert.equal((await hooks.tool_call({toolName:'write',input:{path:`file${i}`}}, {abort:()=>aborted++})).block,true);
 assert.equal(aborted,0);
});

test('ordinary git, diff and Python inspection is routed through the read-only host service before planning',async()=>{
 const state={tasks:[],active:null};const {hooks,tools,calls}=harness(state);const bash=tools.find(t=>t.name==='bash');
 for(const command of ['git status --short; git log --oneline -3; git branch --show-current','diff -r nav app | head -20',`uv run --offline python -c "from textual.widgets import DirectoryTree; print('ok')" 2>&1 | tail -2`]) {
  assert.equal(await hooks.tool_call({toolName:'bash',input:{command}}),undefined);
  const result=await bash.execute('id',{command,timeout:20});assert.equal(result.isError,undefined);assert.match(result.content[0].text,/inspection output/);
 }
 assert.equal(calls.filter(r=>r.action==='inspect').length,3);
 state.tasks=[{id:'001',files:['app/']}];state.active='001';
 assert.equal((await bash.execute('id',{command:'echo active'})).content[0].text,'active execution');
});
test('waiting for clarification pauses active edits and shell writes and defeats auto-continuation',async()=>{
 const state={tasks:[{id:'001',files:['app/']}],active:'001',clarification:{waiting:true,questions:['Read-only or editing?'],reply:null}};
 const {hooks,tools,calls}=harness(state);
 assert.equal((await hooks.tool_call({toolName:'write',input:{path:'/project/app/main.py'}})).block,true);
 const result=await tools.find(t=>t.name==='bash').execute('id',{command:'git status'});
 assert.equal(result.details.inspection,true);assert.equal(calls.at(-1).action,'inspect');
 assert.equal((await hooks.agent_before_settle({outcome:'completed',continue:true})).continue,false);
 await hooks.input({source:'extension',text:'Continue'});await hooks.before_agent_start({prompt:'Continue',systemPrompt:''});assert.equal(calls.at(-1).userInput,false);
 await hooks.input({source:'interactive',text:'Read-only'});await hooks.before_agent_start({prompt:'Read-only',systemPrompt:''});assert.ok(calls.some(c=>c.action==='request'&&c.text==='Read-only'&&c.userInput===true));
});
test('initial briefing narrows the tool loadout, then restores implementation tools including plan',async()=>{
 const hooks={},state={tasks:[],active:null,needsBrief:true};let active=['bash','read','write'];
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:()=>{},getActiveTools:()=>active,setActiveTools:n=>{active=n;}},{env:{AGENTBOX_PLAN_SOCKET:'fake'},ask:async()=>({ok:true,result:state})});
 await hooks.before_agent_start({prompt:'Build a browser',systemPrompt:''});assert.deepEqual(await visible(hooks,active),['plan']);
 state.needsBrief=false;await hooks.before_agent_start({prompt:'Requirements are explicit',systemPrompt:''});assert.deepEqual(await visible(hooks,active),['bash','read','write','plan']);
});

test('roadmap phase exposes only plan and prepared tasks continue directly into red',async()=>{
 const hooks={},tools=[],state={needsRoadmap:true,needsBrief:false,tasks:[],active:null,phase:'roadmap',nextAction:'Create the todo list'};let active=['bash','read','write'];
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t),getActiveTools:()=>active,setActiveTools:n=>{active=n;}},{env:{AGENTBOX_PLAN_SOCKET:'fake'},ask:async()=>({ok:true,result:state})});
 await hooks.before_agent_start({prompt:'Build',systemPrompt:''});assert.deepEqual(await visible(hooks,active),['plan']);
 state.needsRoadmap=false;state.phase='red';state.active='001';state.tasks=[{id:'001',files:['src/','tests/']}];state.nextAction='Start immediately: write a failing test and call plan red';
 const r=await tools.find(t=>t.name==='plan').execute('p',{action:'prepare'});assert.match(r.content[0].text,/NEXT: Start immediately/);
 assert.deepEqual(await visible(hooks,active),['bash','read','write','plan']);
 const continuation=await hooks.agent_before_settle({outcome:'completed'});assert.match(continuation.entries[0].content,/Start immediately/);
});

test('real mid-turn input immediately requests review and routes shell execution back to inspection',async()=>{
 const hooks={},tools=[],calls=[],state={tasks:[{id:'001',files:['app/']}],active:'001',needsReview:false};
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t)},{env:{AGENTBOX_PLAN_SOCKET:'fake'},cwd:'/project',bash:{name:'bash',description:'shell',execute:async()=>({content:[{type:'text',text:'write execution'}]})},ask:async req=>{calls.push(req);if(req.action==='request'&&req.userInput)state.needsReview=true;return {ok:true,result:req.action==='inspect'?{code:0,out:'read only',err:''}:state};}});
 await hooks.input({source:'interactive',text:'Also add file editing'});
 assert.equal(calls.at(-1).action,'request');assert.equal(state.needsReview,true);
 assert.equal((await hooks.tool_call({toolName:'write',input:{path:'/project/app/tui.py'}})).block,true);
 const shell=await tools.find(t=>t.name==='bash').execute('b',{command:'git status'});assert.equal(shell.details.inspection,true);
 await hooks.before_agent_start({prompt:'Also add file editing',systemPrompt:''});
 assert.equal(calls.filter(c=>c.action==='request'&&c.userInput).length,1,'same input is not recorded twice at turn start');
 state.active=null;assert.equal((await hooks.agent_before_settle({outcome:'completed'})).continue,true,'completed old roadmap cannot suppress pending request review');
});

test('discovery progress is tracked without starving the tools needed for implementation',async()=>{
 const hooks={},tools=[],state={tasks:[{id:'001',files:['app/']}],active:'001',forceEdit:false,nextAction:'Write the test now'};let active=['bash','read','write','edit','web_search','plan'],calls=0;
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t),getActiveTools:()=>active,setActiveTools:n=>{active=n;}},{env:{AGENTBOX_PLAN_SOCKET:'fake'},cwd:'/project',ask:async req=>{if(req.action==='progress'&&req.discovery)state.forceEdit=++calls>=8;return {ok:true,result:state};}});
 for(let i=0;i<8;i++)assert.equal(await hooks.tool_call({toolName:'read',input:{path:`/project/file${i}`}}),undefined);
 assert.ok(!(await visible(hooks,active)).includes('read'));assert.ok(!(await visible(hooks,active)).includes('bash'));assert.ok((await visible(hooks,active)).includes('task_context'));assert.ok((await visible(hooks,active)).includes('task_check'));
 assert.equal((await hooks.tool_call({toolName:'bash',input:{command:'cat more.py'}})).block,true);
 assert.equal(await hooks.tool_call({toolName:'write',input:{path:'/project/app/test.py',content:'def test_directory_contents():\n    expected = [1, 2, 3]\n    assert sorted(expected) == [1, 2, 3]\n'}}),undefined);
 state.forceEdit=false;await hooks.tool_result({toolName:'write',content:[]});assert.ok((await visible(hooks,active)).includes('read'));assert.ok((await visible(hooks,active)).includes('task_check'));
});

test('request reconciliation still pauses local inspection until specs are accepted',async()=>{
 const hooks={},state={needsReview:true,online:true,tasks:[],active:null};let active=['bash','read','write','edit','web_search','web_fetch','plan'];
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:()=>{},getActiveTools:()=>active,setActiveTools:n=>{active=n;}},{env:{AGENTBOX_PLAN_SOCKET:'fake'},ask:async()=>({ok:true,result:state})});
 await hooks.before_agent_start({prompt:'Continue',systemPrompt:''});assert.deepEqual(await visible(hooks,active),['web_search','web_fetch','plan']);
 assert.equal((await hooks.tool_call({toolName:'bash',input:{command:'cat framework.py'}})).block,true);
 assert.equal((await hooks.tool_call({toolName:'read',input:{path:'framework.py'}})).block,true);
 state.needsReview=false;state.forceEdit=true;await hooks.before_agent_start({systemPrompt:''});assert.ok((await visible(hooks,active)).includes('read'));assert.ok((await visible(hooks,active)).includes('plan'));
});

test('exhausted tasks expose a path-free test writer, reject placeholders and reject arbitrary stale writes',async()=>{
 const hooks={},tools=[],state={forceEdit:true,tasks:[{id:'001',files:['tests/test_tui.py'],test_files:['tests/test_tui.py']}],active:'001'};let active=['bash','read','write','edit','plan'],written;
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t),getActiveTools:()=>active,setActiveTools:n=>{active=n;}},{cwd:'/project',env:{AGENTBOX_PLAN_SOCKET:'fake'},write:{execute:async(_id,params)=>{written=params;return {content:[{type:'text',text:'written'}]};}},ask:async()=>({ok:true,result:state})});
 await hooks.before_agent_start({systemPrompt:''});assert.ok((await visible(hooks,active)).includes('write_task_test'));assert.ok((await visible(hooks,active)).includes('task_context'));assert.ok(!(await visible(hooks,active)).includes('read'));
 assert.equal(await hooks.tool_call({toolName:'write',input:{path:'/project/tests/test_tui.py',content:'x'}}),undefined);
 const writer=tools.find(t=>t.name==='write_task_test');const bad=await writer.execute('t',{content:'x'});assert.equal(bad.isError,true);assert.equal(written,undefined);
 const content='def test_directory_contents(tmp_path):\n    expected = ["example.txt"]\n    assert sorted(expected) == ["example.txt"]\n';
 await writer.execute('t',{content});assert.equal(written.path,'/project/tests/test_tui.py');assert.equal(written.content,content);
});

test('reload cancels pending RPC and late replies cannot change tools or continue the retired session',async()=>{
 const hooks={};let resolve,signal,sets=0;
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:()=>{},getActiveTools:()=>['bash','plan'],setActiveTools:()=>sets++},{env:{AGENTBOX_PLAN_SOCKET:'fake'},ask:async(_req,s)=>{signal=s;return new Promise(r=>{resolve=r;});}});
 const pending=hooks.before_agent_start({systemPrompt:''});assert.equal(signal.aborted,false);
 hooks.session_shutdown({reason:'reload'});assert.equal(signal.aborted,true);
 resolve({ok:true,result:{needsBrief:true,tasks:[]}});assert.equal(await pending,undefined);assert.equal(sets,0);
 assert.equal(await hooks.agent_before_settle({outcome:'completed'}),undefined);
});
test('SDK invalidation without a shutdown callback is treated as cancellation, not a stale-context crash',async()=>{
 const hooks={};let resolve,invalid=false;
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:()=>{},getActiveTools:()=>{if(invalid)throw Error('This extension ctx is stale after session replacement or reload. retired');return ['plan'];},setActiveTools:()=>{throw Error('must not mutate');}},{env:{AGENTBOX_PLAN_SOCKET:'fake'},ask:()=>new Promise(r=>{resolve=r;})});
 const pending=hooks.agent_before_settle({outcome:'completed'});invalid=true;resolve({ok:true,result:{tasks:[],active:null}});
 assert.equal(await pending,undefined);
});
test('status-only settle does not mutate tool loadout, and unchanged requests do not reapply it',async()=>{
 const hooks={};let sets=0;const state={tasks:[{id:'001',files:['app/']}],active:'001'};
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:()=>{},getActiveTools:()=>['bash','plan'],setActiveTools:()=>sets++},{env:{AGENTBOX_PLAN_SOCKET:'fake'},ask:async()=>({ok:true,result:state})});
 await hooks.before_agent_start({systemPrompt:''});assert.equal(sets,1);
 await hooks.before_agent_start({systemPrompt:''});await hooks.agent_before_settle({outcome:'completed'});assert.equal(sets,1);
});
test('failed cd reports the real working directory and a concrete way to avoid the malformed path',async()=>{
 const hooks={},tools=[],state={tasks:[{id:'001',files:['app/']}],active:'001'};
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t)},{cwd:'/project',env:{AGENTBOX_PLAN_SOCKET:'fake'},bash:{name:'bash',description:'shell',execute:async()=>({isError:true,content:[{type:'text',text:'/bin/bash: cd: /project typo: No such file or directory'}]})},ask:async()=>({ok:true,result:state})});
 const result=await tools.find(t=>t.name==='bash').execute('b',{command:'cd /project typo && echo ok'});assert.equal(result.isError,true);assert.match(result.content.at(-1).text,/Bash already starts in \/project/);
});

test('recovery permits implementation and real checks without rewriting a test, while allowing short scoped writes',async()=>{
 const state={forceEdit:true,executionProgress:{task:'001',calls:8},tasks:[{id:'001',files:['app.py','test_app.py'],test_files:['test_app.py']}],active:'001'};
 const {hooks}=harness(state);
 await hooks.before_agent_start({systemPrompt:''});
 for(const action of ['red','verify'])assert.equal(await hooks.tool_call({toolName:'plan',input:{action}}),undefined);
 assert.equal(await hooks.tool_call({toolName:'edit',input:{path:'app.py',oldText:'return 0',newText:'return 42'}}),undefined);
 assert.equal(await hooks.tool_call({toolName:'write',input:{path:'app.py',content:'def answer():\n    """Return the answer required by the active task acceptance test."""\n    return 42\n'}}),undefined);
 assert.equal(await hooks.tool_call({toolName:'write',input:{path:'app.py',content:'x'}}),undefined);
 assert.equal(await hooks.tool_call({toolName:'edit',input:{path:'app.py',oldText:'return 0',newText:'x'}}),undefined);
 assert.equal((await hooks.tool_call({toolName:'edit',input:{path:'other.py',oldText:'0',newText:'42'}})).block,true);
 assert.equal((await hooks.tool_call({toolName:'bash',input:{command:'cat more.py'}})).block,true);
});
test('observed artifact progress clears old denials instead of aborting a later recovery episode',async()=>{
 const hooks={};let calls=8,aborts=0;
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:()=>{}},{cwd:'/project',env:{AGENTBOX_PLAN_SOCKET:'fixture'},ask:async()=>({ok:true,result:{forceEdit:calls>=8,executionProgress:{task:'001',calls},tasks:[{id:'001',files:['app.py']}],active:'001'}})});
 const ctx={abort:()=>aborts++};
 await hooks.before_agent_start({systemPrompt:''});
 for(let i=0;i<5;i++)assert.equal((await hooks.tool_call({toolName:'edit',input:{path:`outside${i}.py`,oldText:'a',newText:'b'}},ctx)).block,true);
 calls=0;await hooks.tool_result({toolName:'edit',content:[]});
 calls=8;await hooks.before_agent_start({systemPrompt:''});
 assert.equal((await hooks.tool_call({toolName:'edit',input:{path:'outside-new.py',oldText:'a',newText:'b'}},ctx)).block,true);
 assert.equal(aborts,0,'old failures cannot consume the next no-progress episode');
});

test('three status polls switch to implementation, a concrete scope blocker restores planning, and failing tests retain implementation',async()=>{
 const hooks={},tools=[];let active=['read','bash','write','edit','plan'],failure='Changes outside active task scope: scratch.py',checks=0,aborts=0;
 const state={active:'001',tasks:[{id:'001',files:['app.py'],checks:[{argv:['pytest']}]}]};
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t),getActiveTools:()=>active,setActiveTools:n=>active=n},{cwd:'/project',env:{AGENTBOX_PLAN_SOCKET:'fixture'},ask:async req=>{
  if(req.action==='verify'){checks++;if(failure){state.executionProgress={task:'001',calls:0,blocker:failure.startsWith('Changes outside')?failure:null};return {ok:false,error:failure};}state.active=null;}
  if(req.action==='task_revise')state.executionProgress.blocker=null;
  return {ok:true,result:structuredClone(state)};
 }});
 await hooks.before_agent_start({systemPrompt:''});
 for(let i=0;i<2;i++)assert.equal(await hooks.tool_call({toolName:'plan',input:{action:'status'}}),undefined);
 const switched=await hooks.tool_call({toolName:'plan',input:{action:'status'}},{abort:()=>aborts++});
 assert.equal(switched.block,true);assert.match(switched.reason,/Implementation mode/);assert.equal(aborts,0);
 assert.ok(!(await visible(hooks,active)).includes('plan'));for(const t of ['read','bash','write','edit','task_check'])assert.ok((await visible(hooks,active)).includes(t),t);
 assert.equal(await hooks.tool_call({toolName:'bash',input:{command:'cat app.py'}}),undefined);
 const check=tools.find(t=>t.name==='task_check');const blocked=await check.execute('1',{});
 assert.equal(blocked.isError,true);assert.match(blocked.content[0].text,/Specification repair required/);assert.ok((await visible(hooks,active)).includes('task_replan'));
 // A legitimate scope revision must not be intercepted as another status poll.
 assert.equal(await hooks.tool_call({toolName:'task_replan',input:{task:{}}}),undefined);
 await tools.find(t=>t.name==='task_replan').execute('rev',{task:{}});
 failure='Verification failed or executed no tests; active task remains 001\n1 failed';
 const red=await check.execute('2',{});assert.equal(red.isError,true);assert.match(red.content[0].text,/Remain in implementation/);assert.ok(!(await visible(hooks,active)).includes('plan'));
 failure='';const done=await check.execute('3',{});assert.equal(done.isError,undefined);assert.equal(state.active,null);assert.equal(checks,3);assert.ok((await visible(hooks,active)).includes('plan'));
});
test('implementation cannot settle as complete before the harness checks the active task',async()=>{
 const hooks={},tools=[];let active=['bash','write','plan'],checks=0;
 const state={active:'001',tasks:[{id:'001',files:['app.py']}]};
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t),getActiveTools:()=>active,setActiveTools:n=>active=n},{env:{AGENTBOX_PLAN_SOCKET:'fixture'},ask:async req=>{if(req.action==='verify'){checks++;return {ok:false,error:'Changes outside active task scope: scratch.py'};}return {ok:true,result:state};}});
 await hooks.before_agent_start({systemPrompt:''});for(let i=0;i<3;i++)await hooks.tool_call({toolName:'plan',input:{action:'status'}});
 const settled=await hooks.agent_before_settle({outcome:'completed',entries:[]});assert.equal(checks,1);assert.equal(settled.continue,true);assert.match(settled.entries[0].content,/scratch.py/);assert.ok((await visible(hooks,active)).includes('task_replan'));assert.equal(state.active,'001');
});

test('advertised schemas are filtered while hidden registered tools still reach guards; forced choices use provider shape',async()=>{
 const hooks={};let active=['bash','read','write','plan'];
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:()=>{},getActiveTools:()=>active,setActiveTools:n=>active=n},{env:{AGENTBOX_PLAN_SOCKET:'fixture'},ask:async()=>({ok:true,result:{forceEdit:true,tasks:[{id:'001',files:['app.py']}],active:'001'}})});
 await hooks.before_agent_start({systemPrompt:''});assert.ok(active.includes('bash'),'callable registration must survive hiding');
 const openai=await hooks.before_provider_request({payload:{tools:[{type:'function',function:{name:'bash'}},{type:'function',function:{name:'task_check'}}],tool_choice:{type:'function',function:{name:'bash'}}}});
 assert.deepEqual(openai.tools.map(t=>t.function.name),['task_check']);assert.equal(openai.tool_choice,'auto');
 const anthropic=await hooks.before_provider_request({payload:{tools:[{name:'bash'},{name:'task_context'}],tool_choice:{type:'tool',name:'bash'}}});assert.deepEqual(anthropic.tools,[{name:'task_context'}]);assert.deepEqual(anthropic.tool_choice,{type:'auto'});
 const google=await hooks.before_provider_request({payload:{tools:[{functionDeclarations:[{name:'bash'},{name:'task_check'}]}]}});assert.deepEqual(google.tools,[{functionDeclarations:[{name:'task_check'}]}]);
 assert.equal((await hooks.tool_call({toolName:'bash',input:{command:'cat vendor.py'}})).block,true);
});

test('legacy acceptance-only tasks run their declared verification instead of an impossible red phase',async()=>{
 const hooks={},tools=[],calls=[];const state={active:'001',tasks:[{id:'001',tdd:false,files:['app.py']}]};
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t)},{env:{AGENTBOX_PLAN_SOCKET:'fixture'},ask:async req=>{calls.push(req.action);return {ok:true,result:state};}});
 await hooks.before_agent_start({systemPrompt:''});await tools.find(t=>t.name==='task_check').execute('c',{action:'red'});
 assert.equal(calls.at(-1),'verify');assert.ok(!calls.includes('red'));
});


test('review schemas expose reconciliation and the current token instead of inviting status polling',async()=>{
 const hooks={},state={needsReview:true,review:{request_id:'r42'},tasks:[],active:null};let active=['plan','bash'];
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:()=>{},getActiveTools:()=>active,setActiveTools:n=>active=n},{env:{AGENTBOX_PLAN_SOCKET:'fake'},ask:async()=>({ok:true,result:state})});
 await hooks.before_agent_start({systemPrompt:''});
 const schema={type:'object',properties:{action:{type:'string',enum:['status','reconcile','roadmap']},request_id:{type:'string'},questions:{type:'array'},user_flow:{type:'string'}},required:['action']};
 const formats=[{type:'function',function:{name:'plan',parameters:schema}},{name:'plan',input_schema:schema},{functionDeclarations:[{name:'plan',parameters:schema}]}];
 for(const tool of formats){
  const {tools}=await hooks.before_provider_request({payload:{tools:[tool]}});
  const declaration=tools[0].function??tools[0].functionDeclarations?.[0]??tools[0];
  const actual=declaration.parameters??declaration.input_schema;
  assert.deepEqual(actual.properties.action.enum,['reconcile']);assert.deepEqual(actual.properties.request_id.enum,['r42']);
  assert.ok(['action','request_id','decision','summary'].every(p=>actual.required.includes(p)));
  assert.equal(actual.properties.questions,undefined);assert.equal(actual.properties.user_flow,undefined);
 }
 assert.deepEqual(schema.properties.action.enum,['status','reconcile','roadmap'],'registered schema must not be mutated');
 state.review.request_id='r43';
 const updated=await hooks.before_provider_request({payload:{tools:[formats[0]]}});assert.deepEqual(updated.tools[0].function.parameters.properties.request_id.enum,['r43']);
 state.needsReview=false;state.needsRoadmap=true;
 const roadmap=await hooks.before_provider_request({payload:{tools:[formats[0]]}});assert.deepEqual(roadmap.tools[0].function.parameters.properties.action.enum,['roadmap']);
 state.needsRoadmap=false;state.needsBrief=true;
 const brief=await hooks.before_provider_request({payload:{tools:[formats[0]]}});assert.deepEqual(brief.tools[0].function.parameters.properties.action.enum,['brief','clarify']);
});

test('every provider request refreshes stale high-priority workflow and base tool inventory',async()=>{
 const hooks={},tools=[],state={needsReview:true,review:{request_id:'rOld'},active:'001',tasks:[{id:'001',files:['app.py']}],phase:'reconcile',nextAction:'Reconcile old request'};let active=['bash','read','edit','write','plan'];
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t),getActiveTools:()=>active,setActiveTools:n=>active=n},{env:{AGENTBOX_PLAN_SOCKET:'fake'},ask:async()=>({ok:true,result:state})});
 const initial=(await hooks.before_agent_start({systemPrompt:'base\n<tools>\n- read: inspect\n- bash: shell\n</tools>'})).systemPrompt;
 state.needsReview=false;state.phase='implement';state.nextAction='Old generic check instruction';state.forceEdit=true;state.executionProgress={task:'001',calls:8};state.tasks[0].red={recorded:true,awaitingEdit:true};state.review={request_id:'rNew',waiting:false};
 await tools.find(t=>t.name==='plan').execute('r',{action:'reconcile',decision:'continue',request_id:'rOld',summary:'Resume'});
 const declarations=active.map(name=>({type:'function',function:{name}}));
 const payloads=[{tools:declarations,messages:[{role:'developer',content:initial},{role:'user',content:initial}]},{tools:declarations,system:[{type:'text',text:initial}]},{tools:declarations,systemInstruction:{parts:[{text:initial}]}}];
 for(const payload of payloads){
  const result=await hooks.before_provider_request({payload});
  const actual=result.messages?.[0].content??result.system?.[0].text??result.systemInstruction.parts[0].text;
  assert.match(actual,/"needsReview":false/);assert.doesNotMatch(actual,/rOld/);assert.match(actual,/NEXT: An unchanged check result requires an edit/);assert.match(actual,/Implementation is active/);assert.doesNotMatch(actual,/For a new project|FIRST check|decision update supplies/);const current=JSON.parse(actual.split('Current workflow: ')[1]);assert.equal(current.review,undefined,'past review history is not implementation instruction');
  const inventory=actual.match(/<tools>[\s\S]*?<\/tools>/)[0];assert.match(inventory,/edit, write/);assert.doesNotMatch(inventory,/\bread\b|\bbash\b|task_check/);
  if(result.messages)assert.equal(result.messages[1].content,initial,'user content must remain untouched');
 }
 assert.match(initial,/"needsReview":true/,'original prompt must not be mutated');
});


test('continuation restores a missing planning section and refreshes split base tool instructions',async()=>{
 const hooks={},state={active:'001',phase:'implement',forceEdit:true,nextAction:'Fix source',tasks:[{id:'001',files:['app.py'],red:{recorded:true,current:true,awaitingEdit:true}}],executionProgress:{task:'001',calls:8}};
 let active=['bash','read','edit','write','plan'];
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:()=>{},getActiveTools:()=>active,setActiveTools:n=>active=n},{env:{AGENTBOX_PLAN_SOCKET:'fake'},ask:async()=>({ok:true,result:state})});
 const initial=(await hooks.before_agent_start({systemPrompt:'base'})).systemPrompt;
 const base='base\n<tools>\n- bash: Execute commands\n- kit_search: Research\n</tools>\n<rules>\n- Use bash for file operations like ls, rg, find\n</rules>';
 const declarations=active.map(name=>({type:'function',function:{name}}));
 for(const format of ['messages','system','systemInstruction']){
  const payload={tools:declarations};
  if(format==='messages')payload.messages=[{role:'developer',content:base},{role:'user',content:base}];
  if(format==='system')payload.system=[{type:'text',text:base}];
  if(format==='systemInstruction')payload.systemInstruction={parts:[{text:base}]};
  const result=await hooks.before_provider_request({payload});
  const texts=result.messages?result.messages.filter(m=>['system','developer'].includes(m.role)).map(m=>m.content):result.system?.map(p=>p.text)??result.systemInstruction.parts.map(p=>p.text);
  const instruction=texts.join('\n');
  assert.match(instruction,/Implementation is active/);assert.match(instruction,/An unchanged check result requires an edit/);
  assert.match(instruction,/<tools>\nAvailable now: edit, write/);assert.doesNotMatch(instruction,/- bash:|- kit_search:|- Use bash/);
  assert.equal(instruction.split('## Project planning').length-1,1);
  if(result.messages)assert.equal(result.messages.find(m=>m.role==='user').content,base);
 }
 // The base prompt and planning section can also arrive as separate text blocks.
 const result=await hooks.before_provider_request({payload:{tools:declarations,messages:[{role:'developer',content:[{type:'text',text:base},{type:'text',text:initial.slice(initial.indexOf('\n\n## Project planning'))}]}]}});
 const text=result.messages[0].content.map(p=>p.text).join('\n');
 assert.match(text,/<tools>\nAvailable now: edit, write/);assert.doesNotMatch(text,/- bash:|- Use bash/);
 assert.equal(text.split('## Project planning').length-1,1);
});


test('pending post-edit check is the only exposed and admitted next action',async()=>{
 const hooks={},tools=[],state={active:'001',forceEdit:true,tasks:[{id:'001',files:['app.py'],tdd:true,red:{current:true,awaitingEdit:false}}],executionProgress:{task:'001',checkDue:true,contextReads:0,targetedReads:0,completedCalls:0},nextAction:'Run check'};
 let active=['read','bash','edit','write','plan','grep'];
 installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t),getActiveTools:()=>active,setActiveTools:n=>active=n},{env:{AGENTBOX_PLAN_SOCKET:'fake'},ask:async req=>{if(req.action==='verify')state.executionProgress.checkDue=false;return {ok:true,result:state}}});
 await hooks.before_agent_start({systemPrompt:'base'});
 assert.deepEqual(await visible(hooks,active),['task_check']);
 for(const name of ['read','grep','edit','task_context'])assert.equal((await hooks.tool_call({toolName:name,input:{path:'app.py'}})).block,true,name);
 assert.equal(await hooks.tool_call({toolName:'task_check',input:{action:'verify'}}),undefined);
 await tools.find(t=>t.name==='task_check').execute('check',{action:'verify'});
 assert.ok((await visible(hooks,active)).includes('edit'),'implementation resumes after the real check');
});
