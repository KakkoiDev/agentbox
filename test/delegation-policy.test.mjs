import {test} from "node:test";
import assert from "node:assert/strict";
import {delegationPreferences,installDelegationHandoff,DELEGATION_HANDOFF} from "../lib/delegation-policy.mjs";
test("saved delegation works without flags, respects opt-out and cannot recurse",()=>{
  const user={delegation:{enabled:true,allowResearch:true}};
  assert.deepEqual(delegationPreferences({},user,{}),{delegate:true,delegateNet:true});
  assert.deepEqual(delegationPreferences({delegate:false},user,{}),{delegate:false,delegateNet:false});
  assert.deepEqual(delegationPreferences({},user,{AGENTBOX_DELEGATION_CHILD:"1"}),{delegate:false,delegateNet:false});
  assert.equal(delegationPreferences({delegate:true},{},{}).delegateNet,false);
  assert.equal(delegationPreferences({},{},{}).delegate,false);
});
test("delegation guidance reaches the model once and preserves existing instructions",()=>{
  let event,handler;installDelegationHandoff({on:(name,fn)=>{event=name;handler=fn;}});
  assert.equal(event,"before_agent_start");
  const result=handler({systemPrompt:"existing rules"});
  assert.equal(result.systemPrompt,"existing rules\n\n"+DELEGATION_HANDOFF);
  assert.equal(handler(result),undefined);
});
