import {installDelegationHandoff} from "../../lib/delegation-policy.mjs";
import {askDelegation} from "../../lib/delegation.mjs";

export default function delegation(pi: any) {
  const socket=process.env.AGENTBOX_DELEGATION_SOCKET;
  if(!socket)return;
  installDelegationHandoff(pi);
  const models=JSON.parse(process.env.AGENTBOX_DELEGATION_MODELS||"[]");
  pi.registerTool({
    name:"agent_task",label:"Delegate task",
    description:(process.env.AGENTBOX_DELEGATION_RESEARCH === "1" ? "Web research is enabled. " : "Web research is disabled. ")+"Run a bounded task in a separate disposable Agentbox using an allowed local model. Provide task text, explicit input file contents and required output paths. Returns actual artifact CONTENT inline with hashes. No child files are copied here: their paths no longer exist after cleanup, so do not try reading them in this project. Completed means delivery, not correct code. Compare artifact contents with acceptance rules, disregard contradictory claims in diagnostics, and save accepted content here with normal file tools. Retry or report failure for incorrect artifacts. Research requires the session's delegate network option. No recursive delegation.",
    parameters:{type:"object",properties:{
      task:{type:"string",description:"A self-contained implementation or research task with acceptance criteria."},
      model:{type:"string",enum:models},
      outputs:{type:"array",items:{type:"string"},description:"Relative output paths; default result.md. Combined text limited to 32 KiB."},
      inputs:{type:"array",items:{type:"object",properties:{path:{type:"string"},content:{type:"string"}},required:["path","content"],additionalProperties:false}},
      seconds:{type:"integer",minimum:1,maximum:600},research:{type:"boolean"},
    },required:["task"],additionalProperties:false},
    async execute(_id:string,params:any,signal:AbortSignal) {
      const response:any=await askDelegation(socket,params,signal);
      return {content:[{type:"text",text:JSON.stringify(response)}],isError:!response.ok||response.result?.status!=="completed"};
    },
  });
}
