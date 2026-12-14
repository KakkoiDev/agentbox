import {traceDecision} from "./trace.mjs";
// Never retry a one-token response budget as though it were ordinary verbosity.
export function smallContextSettings(settings,models) {
 const next=structuredClone(settings);next.compaction??={};next.compaction.modelOverrides??={};
 for(const {provider,id,contextWindow} of models) {
  if(contextWindow<4096||contextWindow>65536)continue;
  const key=`${provider}/${id}`;
  next.compaction.modelOverrides[key]={reserveTokens:Math.min(12288,Math.floor(contextWindow*.4)),keepRecentTokens:Math.min(4096,Math.floor(contextWindow*.15)),...(next.compaction.modelOverrides[key]??{})};
 }
 return next;
}
// Pi clamps against its internal history BEFORE provider hooks refresh/filter it.
// Rebudget only a starved local text request, using the final wire payload.
export function recoverPayloadBudget(payload,model) {
 let url;try{url=new URL(model?.baseUrl);}catch{return;}
 if(model?.api!=="openai-completions"||!["127.0.0.1","localhost","[::1]"].includes(url.hostname)||!Number.isFinite(model.contextWindow)||model.contextWindow<4096||model.contextWindow>65536)return;
 const key=payload?.max_completion_tokens!==undefined?"max_completion_tokens":"max_tokens",limit=payload?.[key];
 if(!Number.isFinite(limit)||limit>=512||!Array.isArray(payload.messages)||!payload.messages.length)return;
 // Image/audio token costs cannot be inferred from their serialized URL size.
 if(payload.messages.some(m=>m.content!=null&&typeof m.content!=="string"&&(!Array.isArray(m.content)||m.content.some(b=>b.type!=="text"||typeof b.text!=="string"))))return;
 if(payload.messages.some(m=>Object.keys(m).some(k=>!["role","content","name","tool_calls","tool_call_id","reasoning_content","reasoning","refusal"].includes(k))))return;
 // Count tools and protocol overhead, use a more conservative ratio than Pi's
 // 3.5 chars/token estimate, and retain its 4096-token safety margin.
 const input=Buffer.byteLength(JSON.stringify({messages:payload.messages,tools:payload.tools??[],response_format:payload.response_format}),"utf8");
 const room=Math.floor(model.contextWindow-input/2-4096),cap=model.maxTokens;
 if(room<1024||!Number.isFinite(cap)||cap<1024)return;
 const next={...payload,[key]:Math.min(cap,room)};
 if(payload.max_tokens!==undefined&&payload.max_completion_tokens!==undefined)next.max_tokens=next.max_completion_tokens;
 return next;
}
export function installContextSafety(pi) {
 let pressure=false,recoveries=0,closed=false;
 const stale=e=>String(e?.message??e).startsWith("This extension ctx is stale after session replacement or reload.");
 const safe=fn=>{if(closed)return;try{return fn();}catch(e){if(stale(e)){closed=true;return;}throw e;}};
 pi.on("session_shutdown",()=>{closed=true;pressure=false;});
 pi.on("input",()=>{if(!closed)recoveries=0;});
 pi.on("before_provider_request",(event,ctx)=>safe(()=>{
  const limit=event.payload?.max_tokens??event.payload?.max_completion_tokens;
  if(Number.isFinite(limit)&&limit<512&&ctx.model?.contextWindow<=65536) {
   const recovered=recoverPayloadBudget(event.payload,ctx.model);
   if(recovered){pressure=false;traceDecision("context-safety","wire_budget_recovered",{original:limit,recovered:recovered.max_tokens??recovered.max_completion_tokens});return recovered;}
   pressure=true;ctx.abort();
  }
 }));
 pi.on("agent_settled",(_event,ctx)=>safe(()=>{
  if(!pressure)return;pressure=false;
  if(recoveries++>=2){ctx.ui?.notify?.("Context remains exhausted. Start a fresh session and resume from .agentbox/plan/ROADMAP.md; work is incomplete.","warning");return;}
  ctx.compact({customInstructions:"Preserve the user's intent, active plan task, exact file paths, checks already run and the next concrete action. Remove large directory listings, repeated tool output and abandoned scaffolding attempts. The persistent plan is .agentbox/plan/ROADMAP.md.",
   onComplete:()=>safe(()=>pi.sendMessage({customType:"context-recovery",content:"Context was compacted because the generation budget was exhausted. Read the active task in .agentbox/plan if present and continue the unfinished request; do not restart scaffolding.",display:true},{triggerTurn:true})),
   onError:error=>safe(()=>ctx.ui?.notify?.(/Nothing to compact|Already compacted/i.test(error.message)?"No compactable history remains. The current prompt cannot fit a useful response; reduce initial context or task scope. Work remains incomplete.":"Context compaction failed: "+error.message+". Work remains incomplete; resume in a fresh session.","warning"))});
 }));
}
