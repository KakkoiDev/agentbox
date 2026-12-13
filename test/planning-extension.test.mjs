import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installPlanning} from '../extensions/planning/planning.mjs';
function harness(state){const hooks={},tools=[];installPlanning({on:(n,f)=>hooks[n]=f,registerTool:t=>tools.push(t)},{env:{AGENTBOX_PLAN_SOCKET:'fake'},cwd:'/project',ask:async()=>({ok:true,result:state})});return {hooks,tools};}
test('planning blocks implementation before a roadmap and requests a plan before settling',async()=>{
 const {hooks,tools}=harness({tasks:[],active:null});assert.equal(tools[0].name,'plan');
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
