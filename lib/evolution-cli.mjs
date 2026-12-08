import { readFileSync, existsSync, readdirSync, lstatSync } from "node:fs";
import { summarizeRun } from "./trace-cli.mjs";
import { join } from "node:path";
import { initCampaign, propose, mutationOptions, runEvaluation, archiveStatus, selectFinalist, approve, advanceCampaign } from "./evolution.mjs";

const help = "agentbox evolve init CAMPAIGN PLAN.json | status CAMPAIGN | suggest CAMPAIGN PARENT | propose CAMPAIGN PARENT MUTATION.json HYPOTHESIS | run CAMPAIGN CANDIDATE development|holdout | cycle CAMPAIGN COUNT | finalist CAMPAIGN CANDIDATE | approve CAMPAIGN CANDIDATE REVIEW";
const json = path => JSON.parse(readFileSync(path,"utf8"));
async function traceEvidence(root,model) {
  const traces=join(root,"..","traces");
  const evidence={reasoning_chars:0,output_tokens:0},ids=[];
  if(!existsSync(traces))return {evidence,ids};
  const dirs=readdirSync(traces).filter(id=>/^[a-f0-9-]{36}$/i.test(id)).map(id=>({id,st:lstatSync(join(traces,id))}))
    .filter(x=>x.st.isDirectory()).sort((a,b)=>b.st.mtimeMs-a.st.mtimeMs).slice(0,30);
  for(const {id} of dirs){
    try{
      const r=await summarizeRun(join(traces,id));
      if(r.model!==model||r.type==="build"||r.models?.length>1)continue;
      evidence.reasoning_chars+=r.reasoning_chars??0;evidence.output_tokens+=r.output_tokens??0;
      ids.push(id);if(ids.length>=10)break;
    }catch{}
  }
  return {evidence,ids};
}
export async function evolutionCmd(args,root,harnessRoot) {
  const [sub,id,a,b,...rest]=args;
  if(!sub||sub==="help"){console.log(help);return;}
  let result;
  switch(sub){
    case "init":result=initCampaign(root,id,json(a),harnessRoot);break;
    case "status":result=archiveStatus(root,id);break;
    case "suggest":{
      const status=archiveStatus(root,id),parent=status.variants.find(v=>v.id===a);
      if(!parent)throw Error("unknown parent");
      const {evidence,ids}=await traceEvidence(root,status.model);
      result={trace_ids:ids,observations:evidence,hypotheses:mutationOptions(parent.settings,evidence)};break;
    }
    case "propose":result=await propose(root,id,a,json(b),rest.join(" "));break;
    case "run":result=await runEvaluation(root,id,a,b,harnessRoot);break;
    case "cycle":{
      const status=archiveStatus(root,id),{evidence,ids}=await traceEvidence(root,status.model);
      result=await advanceCampaign(root,id,Number(a),harnessRoot,evidence,ids);break;
    }
    case "finalist":result=await selectFinalist(root,id,a);break;
    case "approve":
      if(!process.stdin.isTTY)throw Error("approval requires an interactive operator; this command only writes a review proposal");
      result=await approve(root,id,a,[b,...rest].join(" "));break;
    default:throw Error(help);
  }
  console.log(JSON.stringify(result,null,2));
}
