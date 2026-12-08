import { readFileSync } from "node:fs";
import { join } from "node:path";
import { initCampaign, propose, mutationOptions, runEvaluation, archiveStatus, selectFinalist, approve } from "./evolution.mjs";

const help = "agentbox evolve init CAMPAIGN PLAN.json | status CAMPAIGN | suggest CAMPAIGN PARENT | propose CAMPAIGN PARENT MUTATION.json HYPOTHESIS | run CAMPAIGN CANDIDATE development|holdout | finalist CAMPAIGN CANDIDATE | approve CAMPAIGN CANDIDATE REVIEW";
const json = path => JSON.parse(readFileSync(path,"utf8"));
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
      result=mutationOptions(parent.settings);break;
    }
    case "propose":result=await propose(root,id,a,json(b),rest.join(" "));break;
    case "run":result=await runEvaluation(root,id,a,b,harnessRoot);break;
    case "finalist":result=await selectFinalist(root,id,a);break;
    case "approve":
      if(!process.stdin.isTTY)throw Error("approval requires an interactive operator; this command only writes a review proposal");
      result=await approve(root,id,a,[b,...rest].join(" "));break;
    default:throw Error(help);
  }
  console.log(JSON.stringify(result,null,2));
}
