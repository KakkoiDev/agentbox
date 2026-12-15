import {existsSync,readFileSync,writeFileSync,mkdirSync,renameSync,readdirSync,lstatSync,readlinkSync,realpathSync,chmodSync,rmSync} from "node:fs";
import {join,resolve,dirname,relative} from "node:path";
import {createHash,randomUUID} from "node:crypto";
import {recordWorkerRecovery,recordRepairFallback} from "./worker-recovery.mjs";
import {replaceLines} from "./line-edit.mjs";
const PLAN=".agentbox/plan";
// Retain the first project frame as well as the final error/summary.
const boundedDiagnostic=(value,limit=4000)=>{const s=String(value??""),marker="\n... diagnostic middle omitted ...\n",available=limit-marker.length;return s.length<=limit?s:s.slice(0,Math.floor(available*.4))+marker+s.slice(-Math.ceil(available*.6));};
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
const fingerprintOf=tree=>createHash("sha256").update(JSON.stringify(tree)).digest("hex");
const matches=(path,files)=>files.some(f=>path===f||f.endsWith("/")&&path.startsWith(f));
const testCount=out=>Math.max(0,...[...out.matchAll(/(?:#\s*)?tests\s+(\d+)|Ran\s+(\d+)\s+tests?|\b(\d+)\s+(?:passed|failed)\b/g)].map(m=>Number(m[1]||m[2]||m[3])));
const sourceFailure=(r,task)=>{
 const out=r.out+"\n"+r.err;if(r.code===0)return false;
 if(/SyntaxError|ImportError: cannot import name/.test(out))return true;
 const missing=out.match(/ModuleNotFoundError: No module named ['"]([\w.]+)['"]/);
 if(missing){const path=missing[1].replaceAll(".","/");if(task.files.some(f=>f===path+".py"||f===path+"/__init__.py"||f.endsWith("/")&&path.startsWith(f)))return true;}
 return r.tests>0&&/AssertionError|ERR_ASSERTION|\bFAILED\b|\b\d+ failed\b/.test(out)&&!/ModuleNotFoundError|ERR_MODULE_NOT_FOUND|command not found|ENOENT|No such file or directory/.test(out);
};
export function createWorkflow({work,stateFile,runCheck,runInspect,requireBrief=false,requireRoadmap=false,publish=async()=>({mode:"local_only"}),online=false,publicationContext={initialDirty:[],initialProject:false},onEvent=()=>{}}) {
 work=realpathSync(work);const resumed=existsSync(stateFile);let state=resumed?JSON.parse(readFileSync(stateFile,"utf8")):{version:1,intent:"",requests:[],tasks:[]};if(!state.tasks.some(t=>t.status!=="done"))state.publicationContext=publicationContext;else state.publicationContext??=publicationContext;let busy=false,closed=false,controller,operation;
 function reviewID(){state.reviewSequence=(Number.isSafeInteger(state.reviewSequence)?state.reviewSequence:0)+1;return "r"+state.reviewSequence;}
 let existingPlan=null;
 if(requireRoadmap&&!state.intent&&!state.tasks.length&&existsSync(join(work,PLAN,"ROADMAP.md"))){
  for(const dir of [join(work,".agentbox"),join(work,PLAN)])if(lstatSync(dir).isSymbolicLink()||!lstatSync(dir).isDirectory())throw Error("Unsafe planning directory");
  const readArtifact=name=>{const p=join(work,PLAN,name);if(!existsSync(p))return "";const st=lstatSync(p);if(!st.isFile()||st.isSymbolicLink()||st.size>32000)throw Error("Unsafe or oversized planning artifact: "+name);return readFileSync(p,"utf8");};
  const taskDir=join(work,PLAN,"tasks");let names=[];
  if(existsSync(taskDir)){if(lstatSync(taskDir).isSymbolicLink()||!lstatSync(taskDir).isDirectory())throw Error("Unsafe planning directory");names=readdirSync(taskDir).filter(n=>/^\d+\.md$/.test(n)).sort().slice(0,12);}
  existingPlan={roadmap:readArtifact("ROADMAP.md"),intent:readArtifact("INTENT.md"),tasks:names.map(n=>({file:n,content:readArtifact("tasks/"+n).slice(0,4000)}))};
 }
 if(requireRoadmap&&((resumed&&(state.intent||state.tasks.length||state.review))||existingPlan))state.review={...state.review,waiting:true,request_id:state.review?.waiting?state.review.request_id:reviewID(),request:state.requests.at(-1)??"",reason:existingPlan?"import_existing_plan":"session_resume"};
 if(existingPlan)state.existingPlan=existingPlan;
 const needsReview=()=>!!state.review?.waiting;
 const scoped=(tree,files)=>Object.fromEntries(Object.entries(tree).filter(([p])=>matches(p,files)));
 function audit(){const now=snapshot(work);return state.tasks.map(t=>({id:t.id,title:t.title,status:t.status,evidence:t.status==="done"?(t.verifiedSnapshot?(same(t.verifiedSnapshot,scoped(now,t.files))?"unchanged_since_verification":"changed_since_verification"):"historical_verification_only"):"unverified",changedFiles:Object.keys({...((t.status==="done"?t.verifiedSnapshot:t.baseline)??{}),...now}).filter(p=>(t.status==="done"?t.verifiedSnapshot?.[p]:t.baseline?.[p])!==now[p]&&matches(p,t.files)).slice(0,30)}));}
 function prepareTask(t,id,baseline){
  if(!Array.isArray(t.files)||!t.files.length||t.files.length>30)throw Error("Task scope requires 1–30 explicit project-relative file or directory paths. Use a trailing-slash directory such as nav/ for related drift instead of enumerating all descendants.");
  if(!t.files.every(pathOK))throw Error("Task files must be explicit project-relative paths");
  for(const file of t.files){let p=resolve(work,file);while(!existsSync(p))p=dirname(p);const real=realpathSync(p);if(real!==work&&!real.startsWith(work+"/"))throw Error("Task path escapes the workspace");}
  if(!["code","docs","research","chore"].includes(t.kind))throw Error("Task kind is code, docs, research or chore");
  if(!Array.isArray(t.checks)||!t.checks.length||t.checks.length>8)throw Error("Each task requires executable acceptance checks");
  const checks=t.checks.map(c=>{if(!Array.isArray(c.argv)||!c.argv.length||c.argv.length>64||!c.argv.every(x=>typeof x==="string"&&x.length<16000&&!x.includes("\0"))||c.argv[0].startsWith("-"))throw Error("Check argv must be an executable and arguments");return {argv:c.argv};});
  let test_files;
  if(requireRoadmap&&t.kind==="code"){
   test_files=t.test_files;
   if(!Array.isArray(test_files)||!test_files.length||!test_files.every(p=>pathOK(p)&&p!=="."&&!p.endsWith("/")&&matches(p,t.files)))throw Error("Code tasks require test_files inside their file scope for the red/green cycle");
  }
  return {tdd:requireRoadmap&&t.kind==="code",test_files,id,title:text(t.title,"title").slice(0,200),kind:t.kind,files:t.files,done_when:text(t.done_when,"acceptance rules"),checks,status:"pending",baseline};
 }
 const active=()=>state.tasks.find(t=>t.status!=="done");
 const needsRoadmap=()=>requireRoadmap&&!state.intent&&!state.roadmap?.length;
 const needsBrief=()=>requireBrief&&(state.brief?!state.brief.ready:!!state.roadmap?.length||!state.intent);
 const researchReady=()=>!!state.research?.searches?.length&&(!state.research.searches.some(r=>r.ok)||!!state.research.pages?.some(r=>r.ok));
 const reviewResearch=()=>({calls:state.reviewResearch?.calls??0,ready:researchReady(),exhausted:(state.reviewResearch?.calls??0)>=8});
 const checkDue=()=>!!state.checkDue&&state.checkDue===active()?.id;
 const redCurrent=task=>!!task?.red&&state.executionProgress?.task===task.id&&same(task.red.testSnapshot,scoped(state.executionProgress.fingerprint??{},task.test_files??[]));
 const forceEdit=()=>state.executionProgress?.task===active()?.id&&(checkDue()||checkRepair()||(state.executionProgress?.completedCalls??0)>=24||(state.executionProgress?.calls??0)>=Math.max(8,state.executionProgress?.inspectUntil??0))&&active()?.kind==="code"&&!needsReview()&&!needsBrief();
 const checkRepair=()=>state.executionProgress?.task===active()?.id&&!!state.executionProgress?.checkRepair&&state.executionProgress.checkRepair===fingerprintOf(state.executionProgress.fingerprint);
 // Older sessions persisted only diagnostic tails. Recover the full matching
 // check result when retained, without substituting an unrelated historical run.
 function repairDiagnostic(){
  const failure=state.executionProgress?.repairFailure;if(!failure)return;
  const retained=active()?.results?.findLast(r=>r.code===failure.code&&String(r.out??"").endsWith(failure.out??"")&&String(r.err??"").endsWith(failure.err??""));
  const result=retained??failure;
  return {code:result.code,tests:result.tests,out:boundedDiagnostic(result.out,5000),err:boundedDiagnostic(result.err,2000)};
 }
 function repairFocus(){
  if(!checkRepair())return null;
  const task=active(),failure=repairDiagnostic()??task.results?.findLast(r=>sourceFailure(r,task));
  if(!failure)return null;
  const diagnostic=boundedDiagnostic(failure.out+"\n"+failure.err,5000);
  const candidates=[...diagnostic.matchAll(/File "([^"]+)", line (\d+)/g)].reverse();
  const error=[...diagnostic.matchAll(/^(?:E\s+)?([\w.]*Error:.*)$/gm)].at(-1)?.[1];
  for(const match of /^(?:SyntaxError|IndentationError|TabError):/.test(error??"")?candidates.slice(0,1):[]){
   const candidate=resolve(work,match[1]),absolute=existsSync(candidate)?realpathSync(candidate):candidate;
   const path=relative(work,absolute);
   if(!pathOK(path)||!matches(path,task.files))continue;
   if(!existsSync(absolute)||!realpathSync(absolute).startsWith(work+"/")||!lstatSync(absolute).isFile()||lstatSync(absolute).size>128000)continue;
   const source=readFileSync(absolute,"utf8");if(source.includes("\0"))continue;
   const line=Number(match[2]);if(!Number.isSafeInteger(line)||line<1)continue;const lines=source.split("\n"),start=Math.max(0,line-5),end=Math.min(lines.length,line+4);
   return {path,line,error:error??"Source check failed",startLine:start+1,source:lines.slice(start,end).join("\n").slice(0,3000),diagnostic:diagnostic.slice(-2000)};
  }
  return {error:error??"Source check failed",diagnostic:diagnostic.slice(-2000)};
 }
 const phase=()=>needsReview()?"reconcile":needsRoadmap()?"roadmap":needsBrief()?"brief":state.roadmap?.length&&!state.tasks.length?"prepare":active()?(active().tdd&&!active().red?"red":"implement"):state.tasks.length?"complete":"prepare";
 const readReceipts=()=> (state.executionProgress?.targetedReads??[]).slice(-8).flatMap(r=>{
  try{const [path,sha256,offset,limit,pattern]=JSON.parse(r.key);return [{path,sha256,offset,limit,deliveriesRemaining:Math.max(0,2-(r.deliveries??1)),...(pattern?{pattern}:{})}];}catch{return [];}
 });
 const nextAction=()=>state.executionProgress?.task===active()?.id&&state.executionProgress?.blocker&&!needsReview()?"A real check is blocked: "+state.executionProgress.blocker+". Use task_patch for a targeted repair: include_files adds the reported drift paths; test_files names executable behavior tests; optional add_checks adds acceptance checks. Existing scope, requirements, checks and baseline are retained. task_context supplies remaining current source snapshots. Preserve unrelated files and verified history; do not repeat red/status.":checkRepair()&&!needsReview()?"The last check found a source/test failure requiring an edit in the current files. Fix the reported file with scoped edit/write before checking again. Checks are paused until an artifact changes; this is implementation work, not a specification revision.":checkDue()&&!needsReview()?"A scoped edit followed exhausted discovery. Run task_check now before more exploration: red if the current tests lack red evidence, otherwise verify. Keep the existing task and requirements; do not restart planning.":state.executionProgress?.task===active()?.id&&(state.executionProgress?.completedCalls??0)>=24?"24 tool results without an artifact change. Stop inspection; use supplied source for a scoped edit/write, then task_check. A checkpoint does not reopen reads.":forceEdit()?"Inspection budget exhausted without an artifact change. Implement the active task with scoped write/edit, or run plan red/verify to execute its checks. If a behavior test is missing, use write_task_test with complete content. Do not rewrite existing tests just to unlock tools. Open-ended Bash/search/research are paused. Native read remains available for explicit workspace source or validation dependencies: eight chunks and 32000 characters per unchanged task artifact state. Use task_context for bounded current task file snapshots, then scoped edit/write and task_check. A verified scope/check-specification blocker exposes task_patch (include_files and test_files) for a bounded active-task repair; it does not reopen Bash discovery. Use read to inspect dependencies; do not write probe scripts.":({reconcile:(online?(researchReady()?"Research evidence is sufficient; open-ended review research is paused. ":reviewResearch().exhausted?"Review research budget is exhausted; do not retry sources. Reconcile from existing evidence or report incomplete with the actual source blocker. ":"Review research allows at most eight attempts, including failed or duplicate calls. Reuse observed evidence. "):"")+"Review the existing intent, roadmap, task specs and progress against the latest user request. Use plan reconcile with request_id, summary, and decision continue/update/import. Preserve verified history; update unfinished specs or append new tasks before implementing.",roadmap:"Use plan roadmap now: intent and items, one title per todo. Do not inspect the repository first.",brief:"Resolve material product questions with plan brief; keep the roadmap visible.",prepare:"Inspect only what is needed to prepare one scoped task per roadmap item, then call plan prepare.",red:"Task preparation is complete. Start immediately: write the active task's failing behavior test, then call plan red. Do not reread the roadmap or redesign the project.",implement:"Implement the active task now, then call plan verify. Start the next task's red/green cycle immediately after verification.",complete:"All tasks verified."}[phase()]);
 const status=()=>({phase:phase(),nextAction:nextAction(),executionProgress:state.executionProgress?{task:state.executionProgress.task,calls:state.executionProgress.calls,completedCalls:state.executionProgress.completedCalls??0,targetedReads:state.executionProgress.targetedReads?.length??0,targetedChars:state.executionProgress.targetedChars??0,readReceipts:readReceipts(),contextReads:state.executionProgress.contextVersion===3?(state.executionProgress.contextReads??0):0,replans:state.executionProgress.replans??0,inspectUntil:state.executionProgress.inspectUntil??0,blocker:state.executionProgress.blocker??null,revisionAttempts:state.executionProgress.revisionAttempts??0,patchAttempts:state.executionProgress.patchAttempts??0,patchFailures:state.executionProgress.patchFailures??0,checkRepair:checkRepair(),repair:repairFocus(),checkDue:checkDue()}:null,forceEdit:forceEdit(),needsReview:needsReview(),review:state.review??null,existingPlan:state.existingPlan??null,needsRoadmap:needsRoadmap(),roadmap:state.roadmap??[],intent:state.intent,online,tasks:state.tasks.map(t=>t.id===active()?.id||needsReview()?{id:t.id,title:t.title,status:t.status,kind:t.kind,tdd:!!t.tdd,files:t.files,done_when:t.done_when,checks:t.checks,test_files:t.test_files,redAttempted:!!t.redAttemptedFingerprint&&state.executionProgress?.task===t.id&&t.redAttemptedFingerprint===fingerprintOf(state.executionProgress.fingerprint??{}),red:t.red?{recorded:true,current:redCurrent(t),awaitingEdit:!!t.red.artifactFingerprint&&!!state.executionProgress?.fingerprint&&state.executionProgress?.task===t.id&&t.red.artifactFingerprint===fingerprintOf(state.executionProgress.fingerprint),checks:t.red.results.map(r=>({code:r.code,tests:r.tests}))}:null,results:t.results?.map(r=>({code:r.code,tests:r.tests})),publication:t.publication}:{id:t.id,title:t.title,status:t.status,publication:t.publication}),active:active()?.id??null,reviewResearch:reviewResearch(),research:{searches:state.research?.searches?.length??0,pages:state.research?.pages?.length??0},brief:state.brief??null,needsBrief:needsBrief(),clarification:state.clarification??null,planDirectory:PLAN});
 function save(){mkdirSync(dirname(stateFile),{recursive:true,mode:0o700});writeFileSync(stateFile+".tmp",JSON.stringify(state),{mode:0o600});renameSync(stateFile+".tmp",stateFile);}
 function safeDir(path){
  if(existsSync(path)){const s=lstatSync(path);if(!s.isDirectory()||s.isSymbolicLink())throw Error("Unsafe planning directory");}
  else mkdirSync(path,{mode:0o700});
 }
 function put(path,content){const tmp=path+".write-"+randomUUID();writeFileSync(tmp,content,{flag:"wx",mode:0o600});renameSync(tmp,path);}
 function render(){
  if(state.existingPlan)return; // Do not overwrite a copied roadmap until explicit import/reconciliation.
  if(!state.intent&&!state.roadmap?.length&&!state.clarification&&!state.brief)return;
  const root=join(work,PLAN);safeDir(join(work,".agentbox"));safeDir(root);safeDir(join(root,"tasks"));
  if(state.clarification||state.brief)put(join(root,"BRIEF.md"),"# Product brief\n\n"+(state.brief?.intent?`## Goal\n\n${state.brief.intent}\n\n## User workflow\n\n${state.brief.user_flow}\n\n## Success criteria\n\n${state.brief.success}\n\n## Assumptions\n\n${state.brief.assumptions.join("\n")}\n\n`:"" )+[...(state.clarificationHistory??[]),...(state.clarification?[state.clarification]:[])].map(round=>`## Questions\n\n${round.questions.map((q,i)=>`${i+1}. ${q}`).join("\n")}\n\n${round.waiting?"Waiting for the user's reply. Implementation is paused.":"## User reply\n\n"+round.reply}`).join("\n\n" )+"\n");
  if(state.review)put(join(root,"REVIEW.md"),"# Request reconciliation\n\n"+JSON.stringify({current:state.review,history:state.reviews??[]},null,2)+"\n");
  if(!state.intent)return;
  put(join(root,"INTENT.md"),`# Intent\n\n${state.intent}\n\n## User requests\n\n${state.requests.join("\n\n")}\n`);
  put(join(root,"SOURCES.md"),"# Research evidence\n\n"+[...(state.research?.searches??[]),...(state.research?.pages??[])].map(r=>JSON.stringify(r)).join("\n\n")+"\n");
  const todos=state.roadmap??state.tasks.map(t=>({id:t.id,title:t.title}));
  put(join(root,"ROADMAP.md"),"# Roadmap\n\n"+todos.map(item=>{const t=state.tasks.find(t=>t.id===item.id);return `- [${t&&["verified","done"].includes(t.status)?"x":" "}] ${t?`[${item.id}: ${item.title}](tasks/${item.id}.md)`:`${item.id}: ${item.title} — task not prepared`}`;}).join("\n")+"\n\nChecked means verified; publication status is available through plan status.\n");
  for(const t of state.tasks)put(join(root,"tasks",t.id+".md"),`# ${t.title}\n\nStatus: ${["verified","done"].includes(t.status)?"verified":t.status}\n\nKind: ${t.kind}\n\nFiles: ${t.files.join(", ")}\n\n## Done when\n\n${t.done_when}\n\n## Test cycle\n\n${t.tdd?(t.red?"Red observed; implement and verify green.":"Write a failing behavior test and call plan red before implementation."):"Acceptance verification required."}\n\n## Required checks\n\n${t.checks.map(c=>JSON.stringify(c.argv)).join("\n")}\n\n## Red evidence\n\n${(t.red?.results??[]).map(r=>`Exit ${r.code}; tests ${r.tests}\n\n\`\`\`text\n${(r.out+"\n"+r.err).slice(-2000)}\n\`\`\``).join("\n")}\n\n## Green evidence\n\n${(t.results??[]).map(r=>`Exit ${r.code}; tests ${r.tests}\n\n\`\`\`text\n${(r.out+"\n"+r.err).slice(-4000)}\n\`\`\``).join("\n")}\n`);
 }
 function syncProgress(task,fingerprint,discovery=false){
     const old=state.executionProgress;
     const changed=old?.task===task.id&&!same(old.fingerprint,fingerprint);
     const calls=old?.task===task.id&&!changed?old.calls:0;
     if(changed&&(state.checkDue===task.id||old.checkRepair===fingerprintOf(old.fingerprint)||(old.calls??0)>=Math.max(8,old.inspectUntil??0)||(old.completedCalls??0)>=24))state.checkDue=task.id;
     state.executionProgress={...(old?.task===task.id&&!changed?old:{}),task:task.id,fingerprint,calls:calls+(discovery?1:0)};
     if(changed)onEvent("implementation_progress",{task:task.id});
     if(calls<8&&(state.executionProgress?.calls??0)>=8)onEvent("inspection_budget_exhausted",{task:task.id,calls:state.executionProgress.calls});
     save();
 }
 function taskOverview(task,tree,request={}){
    const paths=Object.keys(tree).filter(p=>matches(p,task.files));
    const requested=request.path;
    const wanted=requested&&pathOK(requested)&&matches(requested,task.files)?requested:undefined;
    const warning=requested&&!wanted?"Requested priority is not an explicit scoped file; supplied the safe scoped overview instead.":undefined;
    const selected=[...new Set([...(wanted?[wanted]:[]),...(task.test_files??[]),...task.files.filter(p=>!p.endsWith("/")),...paths])];
    let remaining=18000;const files=[];
    for(const name of selected){
     if(!remaining||files.length>=40)break;
     const path=resolve(work,name);
     if(!existsSync(path)){files.push({path:name,missing:true});continue;}
     const real=realpathSync(path),st=lstatSync(path);
     if(!real.startsWith(work+"/")||!st.isFile()||st.isSymbolicLink()||st.size>128000){files.push({path:name,omitted:true});continue;}
     const content=readFileSync(path,"utf8");
     if(content.includes("\0")){files.push({path:name,binary:true});continue;}
     const offset=name===wanted&&Number.isSafeInteger(request.offset)?Math.max(0,request.offset):0;
     const excerpt=content.slice(offset,offset+Math.min(remaining,name===wanted?12000:5000));remaining-=excerpt.length;
     files.push({path:name,sha256:createHash("sha256").update(content).digest("hex"),offset,content:excerpt,truncated:offset+excerpt.length<content.length});
    }
    const driftPaths=Object.keys({...task.baseline,...tree}).filter(p=>task.baseline[p]!==tree[p]&&!matches(p,task.files));
    const classify=path=>!tree[path]?"removed":!task.baseline[path]?"added":"modified";
    const drift=driftPaths.slice(0,60).map(path=>({path,change:classify(path)}));
    const groups=new Map();
    for(const path of driftPaths){const scope=path.includes("/")?path.split("/")[0]+"/":path;const group=groups.get(scope)??{include:scope,paths:0,changes:new Set()};group.paths++;group.changes.add(classify(path));groups.set(scope,group);}
    const scope_suggestions=[...groups.values()].sort((a,b)=>b.paths-a.paths||a.include.localeCompare(b.include)).slice(0,16).map(group=>({...group,changes:[...group.changes].sort()}));
    return {paths:paths.slice(0,80),paths_total:paths.length,files,drift,drift_total:driftPaths.length,scope_suggestions,warning,next:"Use these current files for a scoped edit/write, then task_check. Missing files are implementation work, not a reason to restart discovery."};
 }
 async function run(request,signal) {
  if(closed)throw Error("Planning session is closed");
  if(busy&&request.action==="request"&&request.userInput===true){controller?.abort();await operation;}
  if(closed)throw Error("Planning session is closed");
  if(busy)throw Error("A plan operation is already running");busy=true;
  const external=signal;controller=new AbortController();const cancel=()=>controller.abort();external?.addEventListener("abort",cancel,{once:true});if(external?.aborted)cancel();signal=controller.signal;const deadline=setTimeout(()=>controller.abort(),900000);
  let finish;operation=new Promise(resolve=>{finish=resolve;});
  try {
   if(signal.aborted)throw Error("Planning cancelled");
   const action=request.action;
   if(JSON.stringify(request).length>64000)throw Error("Plan request exceeds 64 KiB");
   if(action==="status"){if(needsReview()&&!state.review.progress)state.review.progress=audit();return status();}
   if(action==="worker_checkpoint"||action==="worker_repair_fallback"){
    const task=active();
    if(!task||needsReview()||needsBrief()||state.clarification?.waiting)throw Error("Worker recovery requires a reconciled active task");
    const tree=snapshot(work),fingerprint=scoped(tree,task.files);
    // Match failures can only prioritize an already authorized source file.
    const path=request.path;
    if(path!==undefined&&(!pathOK(path)||!matches(path,task.files)))throw Error("Worker recovery target is outside active task scope");
    syncProgress(task,fingerprint);
    const receipt=(action==="worker_repair_fallback"?recordRepairFallback:recordWorkerRecovery)(state,task,fingerprint,{kind:request.kind,message:request.message,path});
    save();onEvent("worker_checkpoint",receipt);
    return {...status(),checkpoint:{version:1,request:state.requests.at(-1),intent:state.intent,task:status().tasks.find(t=>t.id===task.id),phase:phase(),nextAction:nextAction(),failure:receipt.failure,recovery:{attempt:receipt.attempts,limit:3,key:receipt.key,repairMode:receipt.repairFallback||receipt.nativeRepair?"native":"structured",...(receipt.repairFallback?{repairPath:receipt.repairFallback.path}:{})},context:taskOverview(task,tree,{path:path??receipt.repairFallback?.path}),diagnostic:repairDiagnostic()??(task.red?.artifactFingerprint===fingerprintOf(fingerprint)?task.red.results:task.results??task.red?.results)?.map(r=>({code:r.code,tests:r.tests,out:boundedDiagnostic(r.out),err:boundedDiagnostic(r.err,1000)}))}};
   }
   if(action==="task_edit"){
    const task=active(),name=request.path;
    if(!task||needsReview()||needsBrief()||state.clarification?.waiting||!pathOK(name)||!matches(name,task.files))throw Error("Line edit is outside active implementation scope");
    const path=resolve(work,name),real=realpathSync(path),st=lstatSync(path);
    if(real!==path||!st.isFile()||st.isSymbolicLink()||st.size>128000)throw Error("Line edits require an existing regular workspace file without symlinks");
    const before=readFileSync(path,"utf8");if(before.includes("\0")||before.includes("\ufffd"))throw Error("Line edit requires UTF-8 text");
    const tree=snapshot(work);syncProgress(task,scoped(tree,task.files));
    if(task.tdd&&!redCurrent(task)&&task.redAttemptedFingerprint!==fingerprintOf(state.executionProgress.fingerprint)&&!task.test_files?.includes(name))throw Error("Run the prerequisite red check before a source line edit");
    const after=replaceLines(before,request);
    if(readFileSync(path,"utf8")!==before)throw Error("Source changed during line edit; nothing applied");
    // Preserve existing permissions, including executable bits.
    const tmp=path+".write-"+randomUUID();
    try{writeFileSync(tmp,after,{flag:"wx",mode:st.mode&0o777});chmodSync(tmp,st.mode&0o777);if(readFileSync(path,"utf8")!==before)throw Error("Source changed during line edit; nothing applied");renameSync(tmp,path);}finally{rmSync(tmp,{force:true});}
    syncProgress(task,scoped(snapshot(work),task.files));
    onEvent("task_line_edit",{task:task.id,path:name,start_line:request.start_line,end_line:request.end_line});
    return {...status(),edit:{path:name,sha256:createHash("sha256").update(after).digest("hex")}};
   }
   if(action==="progress"){
    const task=active();
    if(task?.kind==="code"&&!needsReview()&&!needsBrief()){
     syncProgress(task,scoped(snapshot(work),task.files),request.discovery===true);
     if(request.completed===true){state.executionProgress.completedCalls=(state.executionProgress.completedCalls??0)+1;save();}
    }
    return status();
   }
   if(action==="task_patch"){
    const task=active(),progress=state.executionProgress;
    if(needsReview()||needsBrief()||!task||progress?.task!==task.id||!progress.blocker)throw Error("No verified specification blocker is waiting for repair");
    if(progress.patchFailureVersion!==1){progress.patchFailureVersion=1;progress.patchFailures=0;onEvent("targeted_repair_counter_migrated",{task:task.id,previousAttempts:progress.patchAttempts??0});save();}
    if(progress.patchFailures>=3)throw Error("Targeted task repair allowance exhausted after three failed/non-progressing attempts; task remains incomplete");
    progress.patchAttempts=(progress.patchAttempts??0)+1;save();
    try{
    if(!Array.isArray(request.include_files)||!request.include_files.every(pathOK))throw Error("include_files must contain project-relative scope paths");
    const files=[...new Set([...task.files,...request.include_files])];
    if(!Array.isArray(request.test_files)||!request.test_files.every(pathOK))throw Error("test_files must name explicit project-relative tests");
    const test_files=[...new Set([...(task.test_files??[]),...request.test_files])];
    const additions=request.add_checks??[];
    if(!Array.isArray(additions))throw Error("add_checks must be check objects with argv arrays");
    const checks=[...task.checks];for(const check of additions)if(!checks.some(old=>same(old.argv,check.argv)))checks.push(check);
    const revised=prepareTask({...task,files,test_files,checks},task.id,task.baseline);
    if(same(task.files,files)&&same(task.test_files,test_files)&&same(task.checks,checks)&&task.tdd===revised.tdd)throw Error("Repair must change scope, explicit test files or checks; do not repeat the same repair");
    const now=snapshot(work);
    if(/^Changes outside active task scope:/.test(progress.blocker)){
     const changed=Object.keys({...task.baseline,...now}).filter(p=>task.baseline[p]!==now[p]);
     const before=changed.filter(p=>!matches(p,task.files)).length,after=changed.filter(p=>!matches(p,files)).length;
     if(after>=before)throw Error("Scope repair must reduce actual out-of-scope drift; adding unrelated paths is not progress. Use the reported drift or scope_suggestions.");
    }
    const context=taskOverview(revised,now);
    state.tasks=state.tasks.map(t=>t.id===task.id?revised:t);
    progress.fingerprint=scoped(now,files);progress.blocker=null;save();render();
    onEvent("blocked_task_patched",{task:task.id,attempts:progress.patchAttempts,include_files:request.include_files});return {...status(),context};
    }catch(e){progress.patchFailures++;save();throw e;}
   }
   if(action==="task_revise"){
    const task=active(),progress=state.executionProgress;
    if(needsReview()||needsBrief()||!task||progress?.task!==task.id||!progress.blocker)throw Error("No verified specification blocker is waiting for revision");
    if((progress.revisionAttempts??0)>=3)throw Error("Task revision allowance exhausted; task remains incomplete");
    progress.revisionAttempts=(progress.revisionAttempts??0)+1;save();
    const revised=prepareTask(request.task,task.id,task.baseline),now=snapshot(work);
    const dirty=Object.keys({...task.baseline,...now}).filter(p=>task.baseline[p]!==now[p]&&matches(p,task.files));
    if(dirty.some(p=>!matches(p,revised.files)))throw Error("Updated scope would orphan existing task changes; include them or resolve them first");
    state.tasks=state.tasks.map(t=>t.id===task.id?revised:t);
    if(state.roadmap)state.roadmap=state.roadmap.map(t=>t.id===task.id?{...t,title:revised.title}:t);
    progress.fingerprint=scoped(now,revised.files);progress.blocker=null;
    save();render();onEvent("blocked_task_revised",{task:task.id,attempts:progress.revisionAttempts});return status();
   }
   if(action==="recover"){
    if(!forceEdit())throw Error("A discovery recovery is only available after exhaustion");
    const progress=state.executionProgress;
    if((progress.replans??0)>=1)throw Error("Discovery recovery exhausted without an artifact change. Work remains incomplete; implement the scoped files or split the task before retrying.");
    progress.replans=1;progress.inspectUntil=progress.calls+4;save();
    onEvent("bounded_replan",{task:active().id,reason:text(request.reason,"replanning reason"),inspectUntil:progress.inspectUntil});
    return status();
   }
   if(action==="task_read"){
    const task=active();
    if(!task||task.kind!=="code"||needsReview()||needsBrief()||state.clarification?.waiting||(!forceEdit()&&!state.executionProgress?.blocker))throw Error("Bounded source reads require active implementation recovery after request reconciliation");
    const progress=state.executionProgress;
    if((progress.completedCalls??0)>=24)throw Error("24 tool results without an artifact change. Stop inspection; use supplied source for a scoped edit, then task_check. Checkpoint refresh cannot replenish this allowance.");
    if(typeof request.path!=="string"||!request.path.length||(!request.path.startsWith("/")&&!pathOK(request.path))||request.path.split("/").some(p=>ignored.has(p)&&![".venv","node_modules"].includes(p)))throw Error("Read requires an explicit workspace source file");
    const path=resolve(work,request.path),real=realpathSync(path);
    if(!real.startsWith(work+"/"))throw Error("Read path escapes the workspace. Workspace: "+work+". Use a workspace-relative source path from the actual check traceback; installed dependencies inside .venv/node_modules are readable within the same bounded allowance.");
    const name=relative(work,real).replaceAll("\\","/");
    if(!pathOK(name)||name.split("/").some(p=>ignored.has(p)&&![".venv","node_modules"].includes(p)))throw Error("Read target must be workspace source or dependency source, outside Git, planning and generated caches");
    const dependency=name.split("/").some(p=>[".venv","node_modules"].includes(p));
    if(dependency&&!/\.(?:py|pyi|js|mjs|cjs|ts|tsx|jsx|json|md|txt)$/.test(name))throw Error("Dependency reads require a source or documentation file");
    const st=lstatSync(real),maxBytes=dependency?2*1024*1024:128000;
    if(!st.isFile()||st.size>maxBytes)throw Error("Read requires a text file no larger than "+maxBytes+" bytes");
    const source=readFileSync(real,"utf8");
    if(source.includes("\0")||source.includes("\ufffd"))throw Error("Read requires a UTF-8 text file");
    const offset=request.offset??1,limit=request.limit??200;
    if(!Number.isSafeInteger(offset)||offset<1||!Number.isSafeInteger(limit)||limit<1)throw Error("Read offset and limit must be positive line counts");
    const hash=createHash("sha256").update(source).digest("hex");
    const pattern=request.pattern;
    if(pattern!==undefined&&(typeof pattern!=="string"||!pattern.length||pattern.length>200))throw Error("Read pattern must be 1..200 literal characters");
    const key=JSON.stringify([name,hash,offset,Math.min(limit,200),...(pattern===undefined?[]:[pattern])]);
    const prior=(progress.targetedReads??[]).find(r=>r.key===key),reused=!!prior;
    if(prior&&(prior.deliveries??1)>=2)throw Error("This unchanged source chunk was already delivered twice. Reuse the supplied source for a scoped edit, then task_check. A different offset or literal search is available for genuinely missing evidence; do not repeat this read.");
    if(!reused&&((progress.targetedReads?.length??0)>=8||(progress.targetedChars??0)>=32000))throw Error("Bounded read allowance exhausted; implement from supplied source and run task_check");
    const cap=reused?prior.chars:Math.min(12000,32000-(progress.targetedChars??0));
    const lines=source.split("\n");
    const found=pattern===undefined?null:lines.flatMap((line,i)=>i>=offset-1&&line.includes(pattern)?[i]:[]);
    const indexes=pattern===undefined?lines.map((_,i)=>i).slice(offset-1,offset-1+Math.min(limit,200)):found.slice(0,Math.min(limit,200));
    const selected=indexes.map(i=>pattern===undefined?lines[i]:String(i+1)+": "+lines[i]);
    let content="",count=0;
    for(const line of selected){const next=(count?"\n":"")+line;if(content.length+next.length>cap)break;content+=next;count++;}
    if(selected.length&&!count)throw Error("Source line exceeds the bounded read character allowance; use an existing task snapshot for this file");
    if(!reused){progress.targetedReads??=[];progress.targetedReads.push({key,chars:content.length,deliveries:1});progress.targetedChars=(progress.targetedChars??0)+content.length;}else prior.deliveries=(prior.deliveries??1)+1;
    save();
    const truncated=pattern===undefined?(indexes[count-1]??(offset-2))+1<lines.length:found.length>count;
    onEvent("task_read",{task:task.id,path:name,offset,lines:count,chars:content.length,reused});
    return {...status(),read:{path:name,startLine:offset,content,truncated,...(truncated?{nextOffset:(indexes[count-1]??(offset-2))+2}:{}),reusedAllowance:reused}};
   }
   if(action==="task_context"){
    if(!forceEdit()&&!state.executionProgress?.blocker)throw Error("Task context is only available during exhausted discovery or verified specification recovery");
    const progress=state.executionProgress;
    if(progress.contextVersion!==3){progress.contextVersion=3;progress.contextReads=0;}
    if((progress.contextReads??0)>=2)throw Error("Task context allowance exhausted. Implement from the supplied files or run task_check; do not repeat discovery.");
    progress.contextReads=(progress.contextReads??0)+1;save();
    const context=taskOverview(active(),snapshot(work),request);
    onEvent("task_context",{task:active().id,reads:progress.contextReads,paths:context.files.map(f=>f.path)});
    return {...status(),context};
   }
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
    const answering=state.clarification?.waiting&&request.userInput===true;
    if(answering){state.clarification={...state.clarification,waiting:false,reply:message};onEvent("clarification_reply",{reply:message});}
    if(request.userInput===true){
     if(state.requests.at(-1)!==message){state.research={searches:[],pages:[]};state.reviewResearch={calls:0,signatures:[]};state.requests.push(message);state.requests=state.requests.slice(-8);}
     if(requireRoadmap&&(state.intent||state.tasks.length||state.existingPlan)&&!answering){state.review={waiting:true,request_id:reviewID(),request:message,reason:state.existingPlan?"import_existing_plan":"user_request",progress:audit()};onEvent("request_review_needed",state.review);}
     else if(state.review?.waiting){if(answering)state.review.answers=[...(state.review.answers??[]),message].slice(-8);else state.review.request=message;state.review.progress=audit();}
    }
    save();render();return status();
   }
   if(action==="reconcile"){
    if(!needsReview())throw Error("No user request is waiting for reconciliation");
    if(state.clarification?.waiting)throw Error("Waiting for the user's reply; keep reconciliation paused");
    if(request.request_id!==state.review.request_id)throw Error("Stale request review. Current request_id is "+state.review.request_id+". Reconcile the latest user request with this exact token; do not repeat the old token.");
    const summary=text(request.summary,"specification comparison and progress summary");
    if(!["continue","update","import"].includes(request.decision))throw Error("Reconciliation decision is continue, update or import");
    if(state.existingPlan&&request.decision!=="import")throw Error("Import the existing Markdown plan into unverified tasks; checkboxes are not verification evidence");
    const echoesExisting=values=>Array.isArray(values)&&values.every(candidate=>{
     const matches=state.tasks.filter(t=>candidate.id?t.id===candidate.id:t.title===candidate.title);
     if(matches.length!==1)return false;
     const old=matches[0];return Object.keys(candidate).every(key=>["id","title","kind","files","test_files","done_when","checks"].includes(key)&&same(candidate[key],old[key]));
    });
    if(request.decision==="continue"&&((request.tasks?.length&&!echoesExisting(request.tasks))||(request.updates?.length&&!echoesExisting(request.updates))||(request.items?.length&&!same(request.items,(state.roadmap??[]).map(t=>t.title)))))throw Error("Use decision update to change task specifications");
    if(request.decision==="update"&&online){
     if(!state.research?.searches?.length)throw Error("Use web_search for solutions matching the updated user request before preparing new or changed tasks");
     if(state.research.searches.some(r=>r.ok)&&!state.research.pages?.some(r=>r.ok))throw Error("Use web_fetch to read a matching source for the updated request");
    }
    const now=snapshot(work);let tasks=state.tasks,roadmap=state.roadmap??tasks.map(t=>({id:t.id,title:t.title})),intent=state.intent;
    if(request.decision!=="continue"){
     intent=text(request.intent,"updated intent");
     const additions=request.tasks??[],updates=request.updates??[];
     if(!Array.isArray(additions)||!Array.isArray(updates)||additions.length>12||updates.length>12)throw Error("Provide at most 12 new tasks and 12 task updates per request");
     const ids=new Set();tasks=state.tasks.map(t=>({...t}));
     for(const update of updates){
      const old=tasks.find(t=>t.id===update.id);
      if(!old||old.status==="done"||old.status==="verified"||ids.has(update.id))throw Error("Updates must name distinct unfinished task IDs; completed work needs a new follow-up task");
      ids.add(update.id);const revised=prepareTask(update,old.id,old.baseline);
      const dirty=Object.keys({...old.baseline,...now}).filter(p=>old.baseline[p]!==now[p]&&matches(p,old.files));
      if(dirty.some(p=>!matches(p,revised.files)))throw Error("Updated scope would orphan existing task changes; include them or resolve them first");
      tasks[tasks.findIndex(t=>t.id===old.id)]=revised;
     }
     let seq=Math.max(0,...tasks.map(t=>Number(t.id)));
     for(const addition of additions){if(tasks.some(t=>t.status!=="done"&&t.status!=="verified"&&t.title===addition.title))throw Error("An unfinished task with this title already exists; use updates with its existing ID, not tasks");if(addition.id&&tasks.some(t=>t.id===addition.id))throw Error("Existing task IDs belong in updates, not tasks; preserve the original task baseline");const t=prepareTask(addition,String(++seq).padStart(3,"0"),now);if(request.decision==="import"){t.imported=true;t.tdd=false;}tasks.push(t);}
     if(request.decision==="import"&&(!state.existingPlan||!tasks.length||updates.length))throw Error("Import requires existing Markdown and newly specified tasks for verification");
     if(request.items){
      if(tasks.length||!Array.isArray(request.items)||!request.items.length||request.items.length>12)throw Error("Todo-only updates apply before task preparation");
      roadmap=request.items.map((title,i)=>({id:String(i+1).padStart(3,"0"),title:text(title,"roadmap title").slice(0,200)}));
     }else if(tasks.length)roadmap=tasks.map(t=>({id:t.id,title:t.title}));
     if(!additions.length&&!updates.length&&!request.items)throw Error("Update needs new tasks, unfinished task updates, or unprepared roadmap items");
    }
    const review={...state.review,waiting:false,decision:request.decision,summary,progress:audit()};
    state={...state,intent,tasks,roadmap,review,existingPlan:null,brief:state.brief&&request.decision!=="continue"?{...state.brief,intent,user_flow:request.user_flow?text(request.user_flow,"user workflow"):state.brief.user_flow,success:request.success?text(request.success,"success criteria"):tasks.map(t=>t.done_when).join("; ").slice(0,16000)}:state.brief,reviews:[...(state.reviews??[]),review].slice(-20)};
    // An explicit user-reviewed replacement repairs stale specification blockers,
    // but a scope expansion is not an implementation artifact or a new read budget.
    const current=active(),progress=state.executionProgress;
    if(current&&request.updates?.some(t=>t.id===current.id)&&progress?.task===current.id){
     progress.fingerprint=scoped(now,current.files);progress.blocker=null;
    }
    save();render();onEvent("request_reconciled",review);return (checkRepair()||forceEdit())&&current?{...status(),context:taskOverview(current,now)}:status();
   }
   if(needsReview()&&["roadmap","prepare","propose","revise","red","verify"].includes(action))throw Error("Reconcile the latest user request with the existing roadmap and task specifications first; use plan reconcile");
   if(action==="roadmap") {
    if(state.clarification?.waiting)throw Error("Waiting for the user's reply; do not replace the roadmap");
    if(state.tasks.length)throw Error("Tasks already exist; use revise to update unfinished work");
    if(!Array.isArray(request.items)||!request.items.length||request.items.length>12)throw Error("Provide 1–12 roadmap todo titles");
    const items=request.items.map((title,i)=>({id:String(i+1).padStart(3,"0"),title:text(title,"roadmap title").slice(0,200)}));
    if(new Set(items.map(i=>i.title)).size!==items.length)throw Error("Roadmap titles must be distinct");
    state.intent=text(request.intent,"intent");state.roadmap=items;save();render();onEvent("roadmap_created",status());return status();
   }
   if(["brief","clarify","prepare","propose","revise","red","verify"].includes(action)&&needsRoadmap())throw Error("Start with plan roadmap: intent and items (todo titles). Each todo will receive a task before implementation.");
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
   if(action==="review_research") {
    if(!needsReview()||!online)throw Error("Review research is not available");
    if(!["web_search","web_fetch"].includes(request.tool))throw Error("Invalid review research tool");
    const budget=state.reviewResearch??={calls:0,signatures:[]};
    if(researchReady())throw Error("Research evidence is sufficient. Use plan reconcile now with the current review token; use updates for existing task IDs, tasks only for NEW work.");
    if(budget.calls>=8)throw Error("Review research budget exhausted. Reconcile from the recorded evidence or report incomplete with the actual source blocker.");
    budget.calls++;
    const signature=JSON.stringify([request.tool,request.input]);
    const duplicate=budget.signatures.includes(signature);budget.signatures.push(signature);save();
    if(duplicate)throw Error("Duplicate review research is paused. Reuse the recorded source evidence and reconcile, or choose a different relevant source within the remaining budget.");
    return status();
   }
   if(action==="research") {
    state.research??={searches:[],pages:[]};
    const list=request.tool==="web_search"?state.research.searches:state.research.pages;
    list.push({input:request.input,ok:request.ok,result:String(request.result).slice(0,12000)});if(list.length>12)list.shift();save();return status();
   }
   if(["prepare","propose","revise","red","verify"].includes(action)&&state.clarification?.waiting)throw Error("Waiting for the user to answer the product questions. Keep implementation paused; do not invent answers.");
   if(["prepare","propose","revise","red","verify"].includes(action)&&needsBrief())throw Error("First use plan brief to record the goal, user_flow, success criteria, assumptions and questions. Resolve material product choices with the user before committing to a roadmap.");
   if(action==="prepare"||action==="propose"||action==="revise") {
    if(online&&!state.research?.searches?.length)throw Error("Use web_search through SearXNG for matching solutions before proposing the plan");
    if(online&&state.research.searches.some(s=>s.ok)&&!state.research.pages?.some(p=>p.ok))throw Error("Read a matching source with web_fetch before choosing the implementation");
    if(["propose","prepare"].includes(action)&&active())throw Error("An unfinished plan exists; revise it or finish its active task");
    const intent=text(request.intent,"intent");
    if(!Array.isArray(request.tasks)||!request.tasks.length||request.tasks.length>12)throw Error("Provide 1–12 tasks");
    if(requireRoadmap&&!state.roadmap?.length&& !state.tasks.length)throw Error("Create a roadmap before preparing tasks");
    const baseline=snapshot(work),done=state.tasks.filter(t=>t.status==="done");
    const tasks=request.tasks.map((t,index)=>prepareTask(t,String(done.length+index+1).padStart(3,"0"),index===0&&active()?active().baseline:baseline));
    if(action!=="revise"&&state.roadmap&&(tasks.length+done.length!==state.roadmap.length||[...done,...tasks].some((t,i)=>t.title!==state.roadmap[i].title)))throw Error("Prepare exactly one task per roadmap todo, in roadmap order, using the same titles. Use roadmap to change todos before preparation.");
    if(action==="revise"&&state.roadmap)state.roadmap=[...done,...tasks].map(t=>({id:t.id,title:t.title}));
    state={...state,intent,tasks:[...done,...tasks]};save();render();onEvent("plan_proposed",status());return status();
   }
   if(!["red","verify"].includes(action))throw Error("Use roadmap, brief, prepare, red, verify, status or revise");
   const task=active();if(!task)throw Error("No active task");
   const specificationError=message=>{
    if(state.executionProgress?.task!==task.id)state.executionProgress={task:task.id,fingerprint:scoped(snapshot(work),task.files),calls:0};
    state.executionProgress.blocker=message;save();
    return Error(message);
   };
   const before=snapshot(work),changed=Object.keys({...task.baseline,...before}).filter(p=>task.baseline[p]!==before[p]);
   if(task.imported&&!Object.keys(before).some(p=>matches(p,task.files)))throw Error("Imported task has no existing artifact in its scope");
   if(!task.imported&&!changed.some(p=>matches(p,task.files)))throw Error("No task artifact changed; scaffolding or an unchanged test run cannot complete a task");
   if(changed.some(p=>!matches(p,task.files)))throw specificationError("Changes outside active task scope: "+changed.filter(p=>!matches(p,task.files)).slice(0,10).join(", "));
   if(action==="red") {
    if(!task.tdd)throw Error("Red checks apply to code tasks prepared with the roadmap workflow");
    syncProgress(task,scoped(before,task.files));
    task.redAttemptedFingerprint=fingerprintOf(scoped(before,task.files));save();
    const results=[];
    for(const check of task.checks){
     const r=await runCheck(check.argv,signal);if(state.checkDue===task.id){delete state.checkDue;save();}results.push({...r,tests:testCount(r.out+"\n"+r.err)});
    }
    if(!same(before,snapshot(work)))throw Error("Project changed during red checks; rerun on stable sources");
    if(!results.some(r=>r.code!==0&&r.tests>0&&/AssertionError|ERR_ASSERTION|\bassert\b|\bFAIL(?:ED)?\b/.test(r.out+"\n"+r.err)&&!/ImportError|ModuleNotFoundError|ERR_MODULE_NOT_FOUND|SyntaxError|command not found|No such file or directory/.test(r.out+"\n"+r.err))){
     const perCheck=Math.floor(7800/results.length);
     const diagnostics=results.map((r,i)=>{
      const heading=`Check ${i+1}: ${JSON.stringify(task.checks[i].argv).slice(0,400)}; exit ${r.code}; tests ${r.tests}`;
      return heading+"\n"+(r.out+"\n"+r.err).slice(-(perCheck-heading.length-1));
     }).join("\n");
     const syntaxFailure=results.some(r=>sourceFailure(r,task));
     if(syntaxFailure){syncProgress(task,scoped(before,task.files));state.executionProgress.checkRepair=fingerprintOf(state.executionProgress.fingerprint);const failed=results.find(r=>sourceFailure(r,task));state.executionProgress.repairFailure={code:failed.code,tests:failed.tests,out:boundedDiagnostic(failed.out,5000),err:boundedDiagnostic(failed.err,2000)};save();}
     onEvent("task_red_rejected",{id:task.id,results});
     throw Error("Red requires an executed test failing on a behavior assertion, not a missing dependency, syntax error or empty suite. Fix the concrete check failure below (add a minimal implementation stub if needed), then run red again. No red evidence was recorded for this attempt.\n"+diagnostics+(syntaxFailure?"\nCURRENT SOURCE TO REPAIR (checks pause until an edit):\n"+JSON.stringify(taskOverview(task,before)).slice(0,20000):""));
    }
    syncProgress(task,scoped(before,task.files));
    task.red={results,artifactFingerprint:fingerprintOf(state.executionProgress.fingerprint),testSnapshot:Object.fromEntries(Object.entries(before).filter(([p])=>matches(p,task.test_files)))};save();render();onEvent("task_red",{id:task.id,results});return {...status(),context:taskOverview(task,before)};
   }
   if(task.tdd){
    if(!task.red)throw Error("Run plan red first to observe the active task's failing behavior test");
    const tests=Object.fromEntries(Object.entries(before).filter(([p])=>matches(p,task.test_files)));
    if(!same(tests,task.red.testSnapshot))throw Error("Tests changed after red; run plan red again before green verification");
   }
   syncProgress(task,scoped(before,task.files));
   task.results=[];task.status="pending";save();render();
   for(const check of task.checks) {
    if(signal.aborted)throw Error("Verification cancelled");
    const r=await runCheck(check.argv,signal);if(state.checkDue===task.id){delete state.checkDue;save();}const result={...r,tests:testCount(r.out+"\n"+r.err)};task.results.push(result);onEvent("task_check",{id:task.id,argv:check.argv,...result});
    if(result.code!==0) {const repair=task.kind==="code"&&sourceFailure(result,task);if(repair){syncProgress(task,scoped(before,task.files));state.executionProgress.checkRepair=fingerprintOf(state.executionProgress.fingerprint);state.executionProgress.repairFailure={code:result.code,tests:result.tests,out:boundedDiagnostic(result.out,5000),err:boundedDiagnostic(result.err,2000)};}save();render();throw Error("Verification failed or executed no tests; active task remains "+task.id+"\n"+(result.out+"\n"+result.err).slice(-2000)+(repair?"\nCURRENT SOURCE TO REPAIR (checks pause until an edit):\n"+JSON.stringify(taskOverview(task,before)).slice(0,20000):""));}
   }
   if(task.kind==="code"&&!task.results.some(r=>r.tests>0)){save();render();throw specificationError("Code task checks executed no tests; task remains active. Use plan revise to put implementation and its tests in the SAME active task scope, declare a real test runner, implement the tests, then verify again.");}
   const assertUnchanged=async()=>{if(signal.aborted)throw Error("Verification cancelled by a newer request");if(!same(before,snapshot(work)))throw Error("Project changed during verification/publication; rerun its checks");};
   await assertUnchanged();if(state.executionProgress?.task===task.id)state.executionProgress.blocker=null;task.status="verified";save();render();
   try {task.publication=await publish({title:task.title,files:[...task.files,PLAN+"/"],assertUnchanged,signal});}
   catch(e){task.publication={mode:"failed",error:e.message};save();throw e;}
   if(task.publication.mode==="pushed"){state.publicationContext.initialProject=false;state.publicationContext.initialDirty=[];}
   task.verifiedSnapshot=scoped(before,task.files);task.status="done";const next=active();if(next)next.baseline=snapshot(work);save();render();onEvent("task_done",{id:task.id,publication:task.publication});return status();
  }finally{clearTimeout(deadline);external?.removeEventListener("abort",cancel);controller=null;busy=false;finish();}
 }
 return {run,status,close:async()=>{closed=true;controller?.abort();await operation;}};
}
export function planningEnabled(args,user,env=process.env){return env.AGENTBOX_DELEGATION_CHILD!=="1"&&!env.AGENTBOX_TRACE_PHASE&&(args.plan??user.planning??true);}
