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
export function installContextSafety(pi) {
 let pressure=false,recoveries=0,closed=false;
 const stale=e=>String(e?.message??e).startsWith("This extension ctx is stale after session replacement or reload.");
 const safe=fn=>{if(closed)return;try{return fn();}catch(e){if(stale(e)){closed=true;return;}throw e;}};
 pi.on("session_shutdown",()=>{closed=true;pressure=false;});
 pi.on("input",()=>{if(!closed)recoveries=0;});
 pi.on("before_provider_request",(event,ctx)=>safe(()=>{
  const limit=event.payload?.max_tokens??event.payload?.max_completion_tokens;
  if(Number.isFinite(limit)&&limit<512&&ctx.model?.contextWindow<=65536) {pressure=true;ctx.abort();}
 }));
 pi.on("agent_settled",(_event,ctx)=>safe(()=>{
  if(!pressure)return;pressure=false;
  if(recoveries++>=2){ctx.ui?.notify?.("Context remains exhausted. Start a fresh session and resume from .agentbox/plan/ROADMAP.md; work is incomplete.","warning");return;}
  ctx.compact({customInstructions:"Preserve the user's intent, active plan task, exact file paths, checks already run and the next concrete action. Remove large directory listings, repeated tool output and abandoned scaffolding attempts. The persistent plan is .agentbox/plan/ROADMAP.md.",
   onComplete:()=>safe(()=>pi.sendMessage({customType:"context-recovery",content:"Context was compacted because the generation budget was exhausted. Read the active task in .agentbox/plan if present and continue the unfinished request; do not restart scaffolding.",display:true},{triggerTurn:true})),
   onError:error=>safe(()=>ctx.ui?.notify?.("Context compaction failed: "+error.message+". Work remains incomplete; resume in a fresh session.","warning"))});
 }));
}
