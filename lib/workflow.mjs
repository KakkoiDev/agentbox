import {existsSync,readFileSync,writeFileSync,mkdirSync,renameSync,readdirSync,lstatSync,readlinkSync,realpathSync} from "node:fs";
import {join,resolve,dirname,relative} from "node:path";
import {createHash,randomUUID} from "node:crypto";
const PLAN=".agentbox/plan";
const ignored=new Set([".git","node_modules",".venv","__pycache__",".pytest_cache",".mypy_cache",".ruff_cache","coverage","htmlcov"]);
const text=(s,label)=>{if(typeof s!=="string"||!s.trim()||s.length>16000)throw Error("Invalid "+label);return s.trim();};
const pathOK=p=>typeof p==="string"&&p.length>0&&p.length<300&&!p.startsWith("/")&&!p.startsWith("-")&&!p.split("/").some(x=>["..",".git"].includes(x))&&!p.startsWith(PLAN)&&!p.includes("\0");
export function snapshot(work) {
 const result={};let bytes=0,count=0;
 function walk(dir) {
  for(const entry of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))) {
   const path=join(dir,entry.name),name=relative(work,path).replaceAll("\\","/");
   if(ignored.has(entry.name)||name===PLAN||name.startsWith(PLAN+"/")||/^(?:\.coverage|\.DS_Store)$/.test(entry.name)||/\.(?:pyc|log|sqlite3)$/.test(entry.name))continue;
   const st=lstatSync(path);if(st.isDirectory()){walk(path);continue;}
   if(++count>20000||(bytes+=st.size)>128*1024*1024)throw Error("Project snapshot exceeds limits");
   if(!st.isFile()&&!st.isSymbolicLink())continue;
   result[name]=createHash("sha256").update(st.isSymbolicLink()?readlinkSync(path):readFileSync(path)).digest("hex");
  }
 }
 walk(work);return result;
}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const matches=(path,files)=>files.some(f=>path===f||f.endsWith("/")&&path.startsWith(f));
const testCount=out=>Math.max(0,...[...out.matchAll(/(?:#\s*)?tests\s+(\d+)|Ran\s+(\d+)\s+tests?|\b(\d+)\s+passed\b/g)].map(m=>Number(m[1]||m[2]||m[3])));
export function createWorkflow({work,stateFile,runCheck,runInspect,requireBrief=false,publish=async()=>({mode:"local_only"}),online=false,publicationContext={initialDirty:[],initialProject:false},onEvent=()=>{}}) {
 work=realpathSync(work);let state=existsSync(stateFile)?JSON.parse(readFileSync(stateFile,"utf8")):{version:1,intent:"",requests:[],tasks:[]};if(!state.tasks.some(t=>t.status!=="done"))state.publicationContext=publicationContext;else state.publicationContext??=publicationContext;let busy=false,closed=false,controller,operation;
 const active=()=>state.tasks.find(t=>t.status!=="done");
 const needsBrief=()=>requireBrief&&(state.brief?!state.brief.ready:!state.intent);
 const status=()=>({intent:state.intent,online,tasks:state.tasks.map(t=>t.id===active()?.id?{id:t.id,title:t.title,status:t.status,kind:t.kind,files:t.files,done_when:t.done_when,checks:t.checks,results:t.results?.map(r=>({code:r.code,tests:r.tests})),publication:t.publication}:{id:t.id,title:t.title,status:t.status,publication:t.publication}),active:active()?.id??null,research:{searches:state.research?.searches?.length??0,pages:state.research?.pages?.length??0},brief:state.brief??null,needsBrief:needsBrief(),clarification:state.clarification??null,planDirectory:PLAN});
 function save(){mkdirSync(dirname(stateFile),{recursive:true,mode:0o700});writeFileSync(stateFile+".tmp",JSON.stringify(state),{mode:0o600});renameSync(stateFile+".tmp",stateFile);}
 function safeDir(path){
  if(existsSync(path)){const s=lstatSync(path);if(!s.isDirectory()||s.isSymbolicLink())throw Error("Unsafe planning directory");}
  else mkdirSync(path,{mode:0o700});
 }
 function put(path,content){const tmp=path+".write-"+randomUUID();writeFileSync(tmp,content,{flag:"wx",mode:0o600});renameSync(tmp,path);}
 function render(){
  if(!state.intent&&!state.clarification&&!state.brief)return;
  const root=join(work,PLAN);safeDir(join(work,".agentbox"));safeDir(root);safeDir(join(root,"tasks"));
  if(state.clarification||state.brief)put(join(root,"BRIEF.md"),"# Product brief\n\n"+(state.brief?.intent?`## Goal\n\n${state.brief.intent}\n\n## User workflow\n\n${state.brief.user_flow}\n\n## Success criteria\n\n${state.brief.success}\n\n## Assumptions\n\n${state.brief.assumptions.join("\n")}\n\n`:"" )+[...(state.clarificationHistory??[]),...(state.clarification?[state.clarification]:[])].map(round=>`## Questions\n\n${round.questions.map((q,i)=>`${i+1}. ${q}`).join("\n")}\n\n${round.waiting?"Waiting for the user's reply. Implementation is paused.":"## User reply\n\n"+round.reply}`).join("\n\n" )+"\n");
  if(!state.intent)return;
  put(join(root,"INTENT.md"),`# Intent\n\n${state.intent}\n\n## User requests\n\n${state.requests.join("\n\n")}\n`);
  put(join(root,"SOURCES.md"),"# Research evidence\n\n"+[...(state.research?.searches??[]),...(state.research?.pages??[])].map(r=>JSON.stringify(r)).join("\n\n")+"\n");
  put(join(root,"ROADMAP.md"),"# Roadmap\n\n"+state.tasks.map(t=>`- [${["verified","done"].includes(t.status)?"x":" "}] [${t.id}: ${t.title}](tasks/${t.id}.md)`).join("\n")+"\n\nChecked means verified; publication status is available through plan status.\n");
  for(const t of state.tasks)put(join(root,"tasks",t.id+".md"),`# ${t.title}\n\nStatus: ${["verified","done"].includes(t.status)?"verified":t.status}\n\nKind: ${t.kind}\n\nFiles: ${t.files.join(", ")}\n\n## Done when\n\n${t.done_when}\n\n## Required checks\n\n${t.checks.map(c=>JSON.stringify(c.argv)).join("\n")}\n\n## Evidence\n\n${(t.results??[]).map(r=>`Exit ${r.code}; tests ${r.tests}\n\n\`\`\`text\n${(r.out+"\n"+r.err).slice(-4000)}\n\`\`\``).join("\n")}\n`);
 }
 async function run(request,signal) {
  if(closed)throw Error("Planning session is closed");
  if(busy)throw Error("A plan operation is already running");busy=true;
  const external=signal;controller=new AbortController();const cancel=()=>controller.abort();external?.addEventListener("abort",cancel,{once:true});if(external?.aborted)cancel();signal=controller.signal;const deadline=setTimeout(()=>controller.abort(),900000);
  let finish;operation=new Promise(resolve=>{finish=resolve;});
  try {
   if(signal.aborted)throw Error("Planning cancelled");
   const action=request.action;
   if(JSON.stringify(request).length>64000)throw Error("Plan request exceeds 64 KiB");
   if(action==="status")return status();
   if(action==="inspect") {
    if(!runInspect)throw Error("Read-only inspection is unavailable");
    const command=text(request.command,"inspection command");
    const seconds=Number.isFinite(request.timeout)?Math.max(1,Math.min(120,request.timeout)):120;
    const result=await runInspect(command,signal,seconds);
    const bounded={...result,out:result.out.slice(0,32000),err:result.err.slice(0,32000),truncated:result.out.length>32000||result.err.length>32000};
    onEvent("inspection",{command,...bounded});return bounded;
   }
   if(action==="request"){
    const message=text(request.text,"request");
    if(state.clarification?.waiting&&request.userInput===true){state.clarification={...state.clarification,waiting:false,reply:message};onEvent("clarification_reply",{reply:message});}
    if(state.requests.at(-1)!==message){state.requests.push(message);state.requests=state.requests.slice(-8);state.research={searches:[],pages:[]};}
    save();render();return status();
   }
   if(action==="brief") {
    if(state.clarification?.waiting)throw Error("Waiting for the user's reply; do not invent product requirements");
    if(!Array.isArray(request.questions)||request.questions.length>3)throw Error("Brief questions must be an array of 0–3 questions; use [] only when requirements are sufficiently clear");
    const assumptions=request.assumptions??[];
    if(!Array.isArray(assumptions)||assumptions.length>8)throw Error("List at most eight assumptions");
    state.brief={intent:text(request.intent,"goal"),user_flow:text(request.user_flow,"user workflow"),success:text(request.success,"success criteria"),assumptions:assumptions.map(a=>text(a,"assumption")),ready:request.questions.length===0};
    if(!request.questions.length){save();render();onEvent("brief_ready",state.brief);return status();}
   }
   if(action==="clarify"||action==="brief") {
    if(state.clarification?.waiting)throw Error("Already waiting for the user's reply; do not replace the open questions");
    if(!Array.isArray(request.questions)||request.questions.length<1||request.questions.length>3)throw Error("Ask 1–3 focused product questions in one batch");
    const questions=request.questions.map(q=>text(q,"question"));
    if(state.clarification){state.clarificationHistory??=[];state.clarificationHistory.push(state.clarification);state.clarificationHistory=state.clarificationHistory.slice(-7);}
    state.brief={...state.brief,ready:false};state.clarification={questions,waiting:true,reply:null};save();render();onEvent("clarification_requested",{questions});return status();
   }
   if(action==="research") {
    state.research??={searches:[],pages:[]};
    const list=request.tool==="web_search"?state.research.searches:state.research.pages;
    list.push({input:request.input,ok:request.ok,result:String(request.result).slice(0,12000)});if(list.length>12)list.shift();save();return status();
   }
   if(["propose","revise","verify"].includes(action)&&state.clarification?.waiting)throw Error("Waiting for the user to answer the product questions. Keep implementation paused; do not invent answers.");
   if(["propose","revise","verify"].includes(action)&&needsBrief())throw Error("First use plan brief to record the goal, user_flow, success criteria, assumptions and questions. Resolve material product choices with the user before committing to a roadmap.");
   if(action==="propose"||action==="revise") {
    if(online&&!state.research?.searches?.length)throw Error("Use web_search through SearXNG for matching solutions before proposing the plan");
    if(online&&state.research.searches.some(s=>s.ok)&&!state.research.pages?.some(p=>p.ok))throw Error("Read a matching source with web_fetch before choosing the implementation");
    if(action==="propose"&&active())throw Error("An unfinished plan exists; revise it or finish its active task");
    const intent=text(request.intent,"intent");
    if(!Array.isArray(request.tasks)||!request.tasks.length||request.tasks.length>12)throw Error("Provide 1–12 tasks");
    const baseline=snapshot(work),done=state.tasks.filter(t=>t.status==="done");
    const tasks=request.tasks.map((t,index)=>{
     if(!Array.isArray(t.files)||!t.files.length||t.files.length>30||!t.files.every(pathOK))throw Error("Task files must be explicit project-relative paths");
     for(const file of t.files){let p=resolve(work,file);while(!existsSync(p))p=dirname(p);const real=realpathSync(p);if(real!==work&&!real.startsWith(work+"/"))throw Error("Task path escapes the workspace");}
     if(!["code","docs","research","chore"].includes(t.kind))throw Error("Task kind is code, docs, research or chore");
     if(!Array.isArray(t.checks)||!t.checks.length||t.checks.length>8)throw Error("Each task requires executable acceptance checks");
     const checks=t.checks.map(c=>{if(!Array.isArray(c.argv)||!c.argv.length||c.argv.length>64||!c.argv.every(x=>typeof x==="string"&&x.length<16000&&!x.includes("\0"))||c.argv[0].startsWith("-"))throw Error("Check argv must be an executable and arguments");return {argv:c.argv};});
     return {id:String(done.length+index+1).padStart(3,"0"),title:text(t.title,"title").slice(0,200),kind:t.kind,files:t.files,done_when:text(t.done_when,"acceptance rules"),checks,status:"pending",baseline};
    });
    state={...state,intent,tasks:[...done,...tasks]};save();render();onEvent("plan_proposed",status());return status();
   }
   if(action!=="verify")throw Error("Use status, propose, revise or verify");
   const task=active();if(!task)throw Error("No active task");
   const before=snapshot(work),changed=Object.keys({...task.baseline,...before}).filter(p=>task.baseline[p]!==before[p]);
   if(!changed.some(p=>matches(p,task.files)))throw Error("No task artifact changed; scaffolding or an unchanged test run cannot complete a task");
   if(changed.some(p=>!matches(p,task.files)))throw Error("Changes outside active task scope: "+changed.filter(p=>!matches(p,task.files)).slice(0,10).join(", "));
   task.results=[];task.status="pending";save();render();
   for(const check of task.checks) {
    if(signal.aborted)throw Error("Verification cancelled");
    const r=await runCheck(check.argv,signal);const result={...r,tests:testCount(r.out+"\n"+r.err)};task.results.push(result);onEvent("task_check",{id:task.id,argv:check.argv,...result});
    if(result.code!==0) {save();render();throw Error("Verification failed or executed no tests; active task remains "+task.id+"\n"+(result.out+"\n"+result.err).slice(-2000));}
   }
   if(task.kind==="code"&&!task.results.some(r=>r.tests>0)){save();render();throw Error("Code task checks executed no tests; task remains active. Use plan revise to put implementation and its tests in the SAME active task scope, declare a real test runner, implement the tests, then verify again.");}
   const assertUnchanged=async()=>{if(!same(before,snapshot(work)))throw Error("Project changed during verification/publication; rerun its checks");};
   await assertUnchanged();task.status="verified";save();render();
   try {task.publication=await publish({title:task.title,files:[...task.files,PLAN+"/"],assertUnchanged,signal});}
   catch(e){task.publication={mode:"failed",error:e.message};save();throw e;}
   if(task.publication.mode==="pushed"){state.publicationContext.initialProject=false;state.publicationContext.initialDirty=[];}
   task.status="done";const next=active();if(next)next.baseline=snapshot(work);save();render();onEvent("task_done",{id:task.id,publication:task.publication});return status();
  }finally{clearTimeout(deadline);external?.removeEventListener("abort",cancel);controller=null;busy=false;finish();}
 }
 return {run,status,close:async()=>{closed=true;controller?.abort();await operation;}};
}
export function planningEnabled(args,user,env=process.env){return env.AGENTBOX_DELEGATION_CHILD!=="1"&&!env.AGENTBOX_TRACE_PHASE&&(args.plan??user.planning??true);}
