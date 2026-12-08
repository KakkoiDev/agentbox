// DGM-inspired research archive. Candidates are data, not executable code.
// The operator supplies a pinned AgentBench checkout and runs in a dedicated research account.
// No automatic promotion, repository write, credential access or production execution.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync, lstatSync, realpathSync, rmSync, chmodSync, openSync, fsyncSync, closeSync } from "node:fs";
import { join, resolve, dirname, isAbsolute } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";

const SCHEMA = 1;
const SAFE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const SHA = /^[a-f0-9]{40}$/;
const THINK = ["off", "minimal", "low", "medium", "high"];
const KNOBS = {
  thinking: v => THINK.includes(v),
  terse: v => typeof v === "boolean",
  draft_after: v => Number.isInteger(v) && v >= 4 && v <= 30,
  edit_hint_after: v => Number.isInteger(v) && v >= 4 && v <= 30,
};
const ENV_KEYS = { draft_after: "PI_KEEP_GOING_DRAFT_AFTER", edit_hint_after: "PI_CODING_EDIT_HINT_AFTER" };
const now = () => new Date().toISOString();
const digest = data => createHash("sha256").update(data).digest("hex");
const canonical = v => JSON.stringify(v, Object.keys(v ?? {}).sort());
const fail = msg => { throw Error(msg); };
function safeId(value, label = "id") {
  if (typeof value !== "string" || !SAFE.test(value)) fail("invalid " + label);
  return value;
}
function integer(value, lo, hi, label) {
  if (!Number.isInteger(value) || value < lo || value > hi) fail(label + " must be an integer " + lo + "–" + hi);
  return value;
}
function obj(v, label) {
  if (!v || typeof v !== "object" || Array.isArray(v)) fail("invalid " + label);
  return v;
}
function only(v, keys, label) {
  obj(v, label);
  for (const key of Object.keys(v)) if (!keys.includes(key)) fail("unknown " + label + " field: " + key);
}
function privateDir(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const st = lstatSync(path);
  if (!st.isDirectory() || st.isSymbolicLink() || (process.getuid && st.uid !== process.getuid())) fail("unsafe archive directory");
  chmodSync(path, 0o700);
}
function read(path) {
  const st = lstatSync(path);
  if (!st.isFile() || st.isSymbolicLink() || st.size > 16 * 1024 * 1024) fail("unsafe or oversized JSON record");
  return JSON.parse(readFileSync(path, "utf8"));
}
function save(path, value) {
  // Write once: immutable records. Refuse to replace a prior experiment or approval.
  const fd = openSync(path, "wx", 0o600);
  try { writeFileSync(fd, JSON.stringify(value, null, 2) + "\n"); fsyncSync(fd); }
  finally { closeSync(fd); }
}
function git(dir, ...args) {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", timeout: 15000, env: { ...cleanEnv(), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" } });
  if (r.status !== 0) fail("cannot verify git checkout: " + args[0]);
  return r.stdout.trim();
}
function cleanEnv(env = process.env) {
  // Do not inherit credentials, GH sockets, arbitrary provider settings or PI overrides.
  const allowed = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TERM"];
  return Object.fromEntries(allowed.filter(k => typeof env[k] === "string").map(k => [k, env[k]]));
}
export function validateSettings(settings) {
  only(settings, Object.keys(KNOBS), "settings");
  const result = {};
  for (const [key,value] of Object.entries(settings)) {
    if (!KNOBS[key](value)) fail("invalid setting " + key);
    result[key] = value;
  }
  if (!Object.hasOwn(result, "thinking") || !Object.hasOwn(result, "terse")) fail("settings need thinking and terse");
  return result;
}
function tasks(v) {
  only(v, ["bench","tasks"], "split");
  // Only reviewed coding suites without media, hosted services or extra network ports.
  if (!/^agentic-v[1-6]$/.test(v.bench)) fail("unsupported research suite");
  if (!Array.isArray(v.tasks) || v.tasks.length < 3 || v.tasks.length > 12 || new Set(v.tasks).size !== v.tasks.length) fail("each split needs 3–12 unique task names");
  return { bench: v.bench, tasks: v.tasks.map(t => safeId(t, "task")) };
}
export function validatePlan(p) {
  only(p, ["evaluator","evaluator_commit","model","development","holdout","timeout_s","repetitions","max_variants","max_wall_s","baseline","research_account_confirmed"], "plan");
  if (typeof p.evaluator !== "string" || !isAbsolute(p.evaluator)) fail("evaluator must be an absolute AgentBench checkout path");
  if (!SHA.test(p.evaluator_commit ?? "")) fail("pin the evaluator to a full git commit");
  if (typeof p.model !== "string" || !/^ollama\/[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/.test(p.model) || /cloud|remote/i.test(p.model)) fail("only explicitly local Ollama models are supported");
  if (p.research_account_confirmed !== true) fail("dedicated unprivileged research account required; confirm in plan");
  const development = tasks(p.development), holdout = tasks(p.holdout);
  if (development.bench === holdout.bench && development.tasks.some(t => holdout.tasks.includes(t))) fail("development and holdout tasks must not overlap");
  return { evaluator: resolve(p.evaluator), evaluator_commit:p.evaluator_commit, model:p.model, development, holdout,
    timeout_s:integer(p.timeout_s,30,1200,"timeout_s"), repetitions:integer(p.repetitions,2,3,"repetitions"),
    max_variants:integer(p.max_variants,1,12,"max_variants"), max_wall_s:integer(p.max_wall_s,60,86400,"max_wall_s"),
    baseline:validateSettings(p.baseline), research_account_confirmed:true };
}
function hashTree(root) {
  const h = createHash("sha256");
  function walk(dir) {
    for (const name of readdirSync(dir).sort()) {
      if (name === "node_modules" || name === ".git") continue;
      const path = join(dir,name), st = lstatSync(path);
      if (st.isSymbolicLink()) fail("symlink in harness source");
      if (st.isDirectory()) walk(path);
      else if (st.isFile()) { h.update(path.slice(root.length) + "\0"); h.update(readFileSync(path)); h.update("\0"); }
    }
  }
  for (const part of ["bin","lib","extensions"]) walk(join(root,part));
  h.update(readFileSync(join(root,"package.json")));
  return h.digest("hex");
}
export function verifyEvaluator(plan, harnessRoot, expectedHash) {
  if (realpathSync(plan.evaluator) !== plan.evaluator) fail("use the canonical evaluator path");
  if (git(plan.evaluator,"rev-parse","HEAD") !== plan.evaluator_commit || git(plan.evaluator,"status","--porcelain","--untracked-files=all")) fail("evaluator commit or worktree differs from pinned clean checkout");
  if (!existsSync(join(plan.evaluator,"agent_bench.py"))) fail("AgentBench evaluator not found");
  const current = hashTree(harnessRoot);
  if (expectedHash && current !== expectedHash) fail("installed harness changed during campaign");
  return current;
}
function campaign(root, id) {
  const dir = join(root,safeId(id,"campaign"));
  const meta = read(join(dir,"plan.json"));
  if (meta.schema !== SCHEMA || meta.id !== id) fail("archive schema mismatch");
  return { dir, plan:validatePlan(meta.plan), harness_hash:meta.harness_hash, meta };
}
function candidate(c, id) {
  const value = read(join(c.dir,"candidates",safeId(id,"candidate") + ".json"));
  if (value.id !== id || value.schema !== SCHEMA) fail("candidate schema mismatch");
  value.settings = validateSettings(value.settings);
  return value;
}
function ids(c) { return readdirSync(join(c.dir,"candidates")).filter(f=>f.endsWith(".json")).map(f=>f.slice(0,-5)).sort(); }
function locked(c, fn) {
  const path = join(c.dir,".lock");
  // An interrupted experiment keeps a started record, and the lock requires operator inspection.
  mkdirSync(path, { mode:0o700 });
  return Promise.resolve().then(fn).finally(()=>rmSync(path,{recursive:true,force:true}));
}
export function initCampaign(root,id,raw,harnessRoot) {
  const plan = validatePlan(raw), hash = verifyEvaluator(plan,harnessRoot);
  privateDir(root);
  const dir = join(root,safeId(id,"campaign")); mkdirSync(dir,{mode:0o700});
  for (const sub of ["candidates","evaluations","approvals"]) privateDir(join(dir,sub));
  save(join(dir,"plan.json"), { schema:SCHEMA,id,created_at:now(),plan,harness_hash:hash });
  save(join(dir,"research-config.json"), { extensions:[], trace:"off", issues:false });
  save(join(dir,"candidates","baseline.json"), { schema:SCHEMA,id:"baseline",parent:null,created_at:now(),hypothesis:"Frozen baseline",settings:plan.baseline });
  return id;
}
export function propose(root,id,parent,patch,hypothesis,evidence=[]) {
  const c=campaign(root,id), p=candidate(c,parent);
  return locked(c,()=>{
    if (existsSync(join(c.dir,"finalist.json"))) fail("campaign sealed for held-out evaluation");
    if (ids(c).length-1>=c.plan.max_variants) fail("variant budget exhausted");
    only(patch,Object.keys(KNOBS),"mutation");
    if (Object.keys(patch).length!==1) fail("change exactly one setting per experiment");
    if (typeof hypothesis!=="string" || !hypothesis.trim() || hypothesis.length>2000) fail("provide a bounded research hypothesis");
    if (!Array.isArray(evidence) || evidence.length>20) fail("invalid evidence references");
    const settings=validateSettings({...p.settings,...patch});
    if (ids(c).some(x=>canonical(candidate(c,x).settings)===canonical(settings))) fail("duplicate configuration already in archive");
    const child="v-"+randomUUID().slice(0,12);
    save(join(c.dir,"candidates",child+".json"),{schema:SCHEMA,id:child,parent,created_at:now(),hypothesis,settings,mutation:patch,evidence:evidence.map(x=>safeId(x,"trace reference"))});
    return child;
  });
}
export function mutationOptions(settings, evidence={}) {
  const result=[];
  const index=THINK.indexOf(settings.thinking);
  if(index>0) result.push({patch:{thinking:THINK[index-1]},hypothesis:"Lower thinking effort may reduce latency without reducing verified correctness."});
  if(!settings.terse) result.push({patch:{terse:true},hypothesis:"A terse execution prompt may reduce unnecessary planning and output."});
  if((settings.draft_after??12)>6) result.push({patch:{draft_after:6},hypothesis:"An earlier draft nudge may shorten exploration before action."});
  if((settings.edit_hint_after??12)>6) result.push({patch:{edit_hint_after:6},hypothesis:"Earlier edit guidance may reduce time spent reading instead of implementing."});
  if(index<THINK.length-1) result.push({patch:{thinking:THINK[index+1]},hypothesis:"Higher effort may improve correctness on difficult tasks."});
  // Observed reasoning is evidence for prioritizing a test, not evidence of causality.
  if((evidence.reasoning_chars??0)>Math.max(5000,(evidence.output_tokens??0)*8)) return result;
  return result.sort((a,b)=>Number(Boolean(b.patch.terse))-Number(Boolean(a.patch.terse)));
}
export function normalizeResult(record, task, plan, settings) {
  obj(record,"benchmark result");
  if(record.task!==task || record.model!==plan.model || record.thinking!==settings.thinking) fail("benchmark result identity mismatch");
  const total=integer(record.hidden_total,1,100000,"hidden_total"), passed=integer(record.hidden_passed,0,total,"hidden_passed");
  if(!Number.isFinite(record.wall_s)||record.wall_s<0||record.wall_s>86400) fail("invalid duration");
  if(typeof record.visible_pass!=="boolean"||typeof record.original_tests_changed!=="boolean"||typeof record.timed_out!=="boolean") fail("missing independent verification fields");
  const clean=record.original_tests_changed===false && record.timed_out===false && record.exit===0;
  return {task,hidden_total:total,hidden_passed:passed,visible_pass:record.visible_pass,timed_out:record.timed_out,
    original_tests_changed:record.original_tests_changed,exit:record.exit,solved:clean&&record.visible_pass&&passed===total,
    wall_s:record.wall_s,tool_calls:Number.isFinite(record.tool_calls)?record.tool_calls:null,
    output_tokens:Number.isFinite(record.output_tokens)?record.output_tokens:null};
}
export function evaluatePair(baseline,variant) {
  if(!Array.isArray(baseline)||!baseline.length||baseline.length!==variant.length) fail("incomplete paired evaluation");
  const reasons=[], wins=[], losses=[];
  let bWall=0,vWall=0,bSolved=0,vSolved=0;
  for(let i=0;i<baseline.length;i++){
    const b=baseline[i],v=variant[i];
    if(b.task!==v.task||b.hidden_total!==v.hidden_total||b.repeat!==v.repeat) fail("paired task or test denominator differs");
    if(v.original_tests_changed || (b.visible_pass&&!v.visible_pass) || v.hidden_passed<b.hidden_passed || (b.solved&&!v.solved) || (v.timed_out&&!b.timed_out)) losses.push(v.task);
    if(v.solved&&!b.solved) wins.push(v.task);
    bSolved+=Number(b.solved);vSolved+=Number(v.solved);bWall+=b.wall_s;vWall+=v.wall_s;
  }
  if(losses.length) reasons.push("correctness, visible tests, timeout or integrity regression");
  const speedup=bWall>0?1-vWall/bWall:0;
  const better=vSolved>bSolved || (vSolved===bSolved&&speedup>=.10);
  if(!better) reasons.push("no verified solved-task gain or >=10% aggregate latency improvement");
  if(vSolved===0) reasons.push("no independently solved tasks");
  return {eligible:reasons.length===0,reasons,wins,losses,baseline_solved:bSolved,variant_solved:vSolved,trials:baseline.length,
    baseline_wall_s:bWall,variant_wall_s:vWall,latency_reduction:speedup};
}
function fileFor(c,id,split){return join(c.dir,"evaluations",safeId(id)+"-"+split+".json");}
function existing(c,id,split){const p=fileFor(c,id,split);return existsSync(p)?read(p):null;}
function sameConditions(a,b) {
  // AgentBench fingerprint covers model digest, engine version and harness identity.
  // Hardware load and temperature are separate experimental confounders.
  if(!a || !b || JSON.stringify(a)!==JSON.stringify(b)) fail("benchmark environment fingerprint drift");
}
function envFor(settings,c) {
  const config=join(c.dir,"research-config.json");
  const frozen=read(config);
  if(JSON.stringify(frozen)!==JSON.stringify({extensions:[],trace:"off",issues:false}))fail("research configuration changed");
  const env={...cleanEnv(),AGENTBOX_CONFIG:config};
  for(const [key,name] of Object.entries(ENV_KEYS)) if(Object.hasOwn(settings,key)) env[name]=String(settings[key]);
  return {...env,AGENTBOX_TRACE:"off",AGENTBOX_ISSUES:"off"};
}
function runProcess(command,args,{cwd,env,timeout,log}) {
  return new Promise((ok,reject)=>{
    const fd=openSync(log,"wx",0o600);
    const child=spawn(command,args,{cwd,env,detached:true,stdio:["ignore",fd,fd]});
    closeSync(fd);
    let expired=false, killTimer;
    const kill=signal=>{try{process.kill(-child.pid,signal);}catch{}};
    const abort=()=>{expired=true;kill("SIGTERM");killTimer=setTimeout(()=>kill("SIGKILL"),2000);};
    const timer=setTimeout(abort,timeout);
    const interrupt=()=>abort();
    process.once("SIGINT",interrupt);process.once("SIGTERM",interrupt);
    const cleanup=()=>{clearTimeout(timer);clearTimeout(killTimer);process.removeListener("SIGINT",interrupt);process.removeListener("SIGTERM",interrupt);};
    child.once("error",e=>{cleanup();reject(e);});
    child.once("close",(code,signal)=>{if(expired)kill("SIGKILL");cleanup();if(expired||code!==0)reject(Error("benchmark interrupted or failed ("+code+"/"+signal+"); inspect "+log));else ok();});
  });
}
async function localModel(model) {
  // Require exact installed model and local endpoint, not an alias that routes to cloud.
  const res=await fetch("http://127.0.0.1:11434/api/tags",{signal:AbortSignal.timeout(5000)});
  if(!res.ok)fail("local Ollama unavailable");
  const data=await res.json(), name=model.slice("ollama/".length);
  const entry=data.models?.find(m=>m.name===name||m.model===name);
  if(!entry || !entry.digest || entry.remote_model || entry.remote_host || /cloud/i.test(entry.name??""))fail("exact local model not installed; cloud is not supported");
  return entry.digest;
}
function installedCli(harnessRoot) {
  const path=spawnSync("which",["agentbox"],{encoding:"utf8",env:cleanEnv()});
  if(path.status!==0||realpathSync(path.stdout.trim())!==realpathSync(join(harnessRoot,"bin/agentbox.mjs")))fail("PATH must resolve to this pinned AgentBox installation");
}
async function execute(c,id,split,harnessRoot) {
  const p=c.plan,v=candidate(c,id),s=p[split];
  if(existing(c,id,split))fail("evaluation already exists; preserve prior evidence");
  const startFile=join(c.dir,"evaluations",id+"-"+split+".started.json");
  if(existsSync(startFile))fail("interrupted evaluation retained; start a new campaign instead of replacing it");
  if(process.platform!=="darwin")fail("AgentBench execution requires the dedicated macOS research account");
  verifyEvaluator(p,harnessRoot,c.harness_hash);installedCli(harnessRoot);
  const modelDigest=await localModel(p.model);
  const prior=readdirSync(join(c.dir,"evaluations")).filter(x=>x.endsWith(".started.json")).map(x=>read(join(c.dir,"evaluations",x)));
  if(prior.some(x=>x.model_digest!==modelDigest))fail("model digest differs from earlier campaign evidence");
  const used=prior.reduce((n,x)=>n+x.reserved_wall_s,0);
  const reserve=s.tasks.length*p.repetitions*(p.timeout_s+90);
  const heldoutReserve=split==="development"?2*p.holdout.tasks.length*p.repetitions*(p.timeout_s+90):0;
  if(used+reserve+heldoutReserve>p.max_wall_s)fail("campaign wall-time allocation exhausted; preserve the held-out budget");
  save(startFile,{schema:SCHEMA,id,split,started_at:now(),reserved_wall_s:reserve,model_digest:modelDigest});
  const all=[], sources=[];let fingerprint=null;
  const started=performance.now(),deadline=started+reserve*1000;
  for(let repeat=0;repeat<p.repetitions;repeat++){
    verifyEvaluator(p,harnessRoot,c.harness_hash);
    if(await localModel(p.model)!==modelDigest)fail("model weights changed");
    const name="evo-"+randomUUID().replaceAll("-","").slice(0,20);
    const path=join(p.evaluator,"results",s.bench+"-"+name);
    if(existsSync(path))fail("benchmark name collision");
    const args=["agent_bench.py","run","--bench",s.bench,"--name",name,"--model",p.model,"--thinking",v.settings.thinking,"--harness","agentbox","--only",s.tasks.join(","),"--timeout",String(p.timeout_s),"--mode","timed","--ollama-url","http://127.0.0.1:11434",...(v.settings.terse?["--terse"]:[])];
    const remaining=deadline-performance.now();
    if(remaining<=0)fail("evaluation wall budget exhausted");
    await runProcess("python3",args,{cwd:p.evaluator,env:envFor(v.settings,c),timeout:remaining,log:join(c.dir,"evaluations",id+"-"+split+"-"+repeat+".log")});
    verifyEvaluator(p,harnessRoot,c.harness_hash);
    const meta=read(join(path,"meta.json"));
    if(meta.bench!==s.bench||meta.model!==p.model||meta.thinking!==v.settings.thinking||meta.timeout_s!==p.timeout_s||Boolean(meta.terse)!==v.settings.terse||!meta.fingerprint?.agentbox_harness||meta.fingerprint.model_digest!==modelDigest)fail("benchmark manifest mismatch");
    for(const [key,envName] of Object.entries(ENV_KEYS)) if(Object.hasOwn(v.settings,key)&&String(meta.evolution_settings?.[envName]??"")!==String(v.settings[key])) {
      // Require the pinned evaluator to attest the exact experimental settings.
      fail("evaluator did not attest "+envName+"; update its manifest support");
    }
    const parts=meta.harness?.extensions?.map(e=>e.part)??[];
    if(Object.hasOwn(v.settings,"draft_after")&&!parts.includes("keep-going"))fail("draft mutation requires keep-going in this model's harness");
    if(Object.hasOwn(v.settings,"edit_hint_after")&&!parts.includes("coding-boost"))fail("edit mutation requires coding-boost in this model's harness");
    if(fingerprint) sameConditions(fingerprint,meta.fingerprint);else fingerprint=meta.fingerprint;
    for(const task of s.tasks){
      const file=join(path,task,"result.json"),raw=readFileSync(file);
      all.push({...normalizeResult(read(file),task,p,v.settings),repeat});
      sources.push({task,repeat,path:file,sha256:digest(raw)});
    }
  }
  if(await localModel(p.model)!==modelDigest)fail("model drift after evaluation");
  save(fileFor(c,id,split),{schema:SCHEMA,id,split,completed_at:now(),settings:v.settings,harness_hash:c.harness_hash,evaluator_commit:p.evaluator_commit,model_digest:modelDigest,fingerprint,results:all,sources});
  return existing(c,id,split);
}
function verifyEvidence(c,e) {
  const variant=candidate(c,e.id), split=c.plan[e.split];
  if(!split||e.schema!==SCHEMA||e.harness_hash!==c.harness_hash||e.evaluator_commit!==c.plan.evaluator_commit||canonical(e.settings)!==canonical(variant.settings))fail("evaluation provenance differs from campaign");
  const count=split.tasks.length*c.plan.repetitions;
  if(e.results?.length!==count||e.sources?.length!==count)fail("incomplete archived evaluation");
  const root=realpathSync(join(c.plan.evaluator,"results"));
  for(let i=0;i<count;i++){
    const expectedTask=split.tasks[i%split.tasks.length],repeat=Math.floor(i/split.tasks.length),src=e.sources[i];
    if(src.task!==expectedTask||src.repeat!==repeat||!isAbsolute(src.path))fail("archived task identity mismatch");
    const path=realpathSync(src.path);
    if(!path.startsWith(root+"/")||path!==src.path||!path.endsWith("/"+expectedTask+"/result.json"))fail("result path outside pinned evaluator results");
    const raw=readFileSync(path);
    if(digest(raw)!==src.sha256)fail("original evaluator evidence changed");
    const normalized={...normalizeResult(read(path),expectedTask,c.plan,variant.settings),repeat};
    if(canonical(normalized)!==canonical(e.results[i]))fail("archived metrics differ from original evidence");
  }
}
function paired(c,a,b) {
  verifyEvidence(c,a);verifyEvidence(c,b);
  if(a.harness_hash!==b.harness_hash||a.evaluator_commit!==b.evaluator_commit||a.model_digest!==b.model_digest)fail("incompatible provenance");
  sameConditions(a.fingerprint,b.fingerprint);
  return evaluatePair(a.results,b.results);
}
export function runEvaluation(root,id,variant,split,harnessRoot) {
  const c=campaign(root,id);
  if(!["development","holdout"].includes(split))fail("invalid split");
  return locked(c,async()=>{
    const sealed=existsSync(join(c.dir,"finalist.json"))?read(join(c.dir,"finalist.json")):null;
    if(split==="development"&&sealed)fail("development closed after finalist selection");
    if(split==="holdout"&&(!sealed||!["baseline",sealed.id].includes(variant)))fail("only the preselected finalist and baseline may run heldout");
    if(variant!=="baseline"&&!existing(c,"baseline",split))fail("evaluate baseline first on the same split");
    return execute(c,variant,split,harnessRoot);
  });
}
export function archiveStatus(root,id) {
  const c=campaign(root,id),baseline=existing(c,"baseline","development");
  const variants=ids(c).map(id=>{
    const v=candidate(c,id),e=existing(c,id,"development");
    let comparison=null;
    if(id!=="baseline"&&baseline&&e)try{comparison=paired(c,baseline,e);}catch(error){comparison={eligible:false,reasons:[error.message]};}
    const started=existsSync(join(c.dir,"evaluations",id+"-development.started.json"));
    return {...v,development_complete:Boolean(e),development_started:started,comparison};
  });
  return {id,model:c.plan.model,harness_hash:c.harness_hash,variants,finalist:existsSync(join(c.dir,"finalist.json"))?read(join(c.dir,"finalist.json")):null};
}
// Select from the whole archive, not just the newest version. Every third proposal
// explores a different evaluated parent, including unsuccessful but informative ones.
export function chooseMutation(status,evidence={}) {
  const evaluated=status.variants.filter(v=>v.development_complete);
  if(!evaluated.some(v=>v.id==="baseline"))fail("evaluate baseline before evolving");
  const tried=new Set(status.variants.map(v=>canonical(v.settings)));
  const ranked=evaluated.slice().sort((a,b)=>{
    const as=a.comparison,bs=b.comparison;
    return Number(Boolean(bs?.eligible))-Number(Boolean(as?.eligible)) ||
      (bs?.variant_solved??-1)-(as?.variant_solved??-1) ||
      (bs?.latency_reduction??-1)-(as?.latency_reduction??-1) || a.id.localeCompare(b.id);
  });
  if(status.variants.length%3===0&&ranked.length>1)ranked.push(ranked.shift());
  for(const parent of ranked)for(const next of mutationOptions(parent.settings,evidence)){
    const settings=validateSettings({...parent.settings,...next.patch});
    if(!tried.has(canonical(settings)))return {parent:parent.id,...next};
  }
  return null;
}
export async function advanceCampaign(root,id,count,harnessRoot,evidence={},traceIds=[]) {
  integer(count,1,3,"cycle count");
  const c=campaign(root,id),out=[];
  for(let i=0;i<count;i++){
    const status=archiveStatus(root,id);
    if(status.finalist)fail("campaign already sealed");
    if(status.variants.length-1>=c.plan.max_variants)break;
    const next=chooseMutation(status,evidence);
    if(!next)break;
    const child=await propose(root,id,next.parent,next.patch,next.hypothesis,traceIds);
    await runEvaluation(root,id,child,"development",harnessRoot);
    out.push({id:child,parent:next.parent,mutation:next.patch});
  }
  return {experiments:out,status:archiveStatus(root,id)};
}
export function selectFinalist(root,id,variant) {
  const c=campaign(root,id);
  return locked(c,()=>{
    if(variant==="baseline")fail("choose a distinct candidate");
    const baseline=existing(c,"baseline","development"),v=existing(c,variant,"development");
    if(!baseline||!v||!paired(c,baseline,v).eligible)fail("candidate has not passed development gate");
    save(join(c.dir,"finalist.json"),{schema:SCHEMA,id:variant,selected_at:now(),development:paired(c,baseline,v)});
    return variant;
  });
}
export function approve(root,id,variant,review) {
  const c=campaign(root,id);
  return locked(c,()=>{
    const finalist=read(join(c.dir,"finalist.json"));
    if(finalist.id!==variant)fail("not the preselected finalist");
    const b=existing(c,"baseline","holdout"),v=existing(c,variant,"holdout");
    if(!b||!v)fail("held-out evaluation incomplete");
    const developmentBaseline=existing(c,"baseline","development");
    if(!developmentBaseline||developmentBaseline.model_digest!==b.model_digest)fail("held-out model differs from development");
    sameConditions(developmentBaseline.fingerprint,b.fingerprint);
    const comparison=paired(c,b,v);
    if(!comparison.eligible)fail("held-out gate failed: "+comparison.reasons.join("; "));
    if(typeof review!=="string"||review.trim().length<10||review.length>2000)fail("provide explicit operator review");
    const proposal={schema:SCHEMA,campaign:id,candidate:variant,reviewed_at:now(),review,settings:candidate(c,variant).settings,
      model:c.plan.model,comparison,development:finalist.development,harness_hash:c.harness_hash,evaluator_commit:c.plan.evaluator_commit,
      note:"Review-only promotion proposal; no production files, model settings or Git branches changed."};
    save(join(c.dir,"approvals",variant+".json"),proposal);
    return proposal;
  });
}
