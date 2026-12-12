import { spawnSync, spawn } from "node:child_process";
import { randomUUID,createHash } from "node:crypto";
import { mkdirSync,writeFileSync,readFileSync,readSync,readdirSync,lstatSync,realpathSync,rmSync,existsSync,openSync,closeSync,fstatSync,constants,chmodSync } from "node:fs";
import { join,resolve,relative,dirname,isAbsolute } from "node:path";
import { startRelay,upstreamPort } from "./container-relay.mjs";
import { sanitize } from "./trace.mjs";
import { sessionLimits, scheduleDeadline, cleanupContainer } from "./container-lifecycle.mjs";

export function backendFor({asked,configured,noSandbox=false}={}){
  const backend=asked??(noSandbox?"native":configured??"apple-container");
  if(!["apple-container","native"].includes(backend))throw Error("backend must be apple-container or native");
  if(noSandbox&&backend!=="native")throw Error("--sandbox off requires native backend");
  return backend;
}
const inside=(p,root)=>p===root||p.startsWith(root+"/");
export function projectState(state,work){return join(state,"container-projects",createHash("sha256").update(work).digest("hex"));}
function dir(p){mkdirSync(p,{recursive:true,mode:0o700});const s=lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink()||(process.getuid&&s.uid!==process.getuid()))throw Error("unsafe private state folder");chmodSync(p,0o700);return p;}
function mount(source,target,ro=false){
  if(!isAbsolute(source)||/[\r\n,]/.test(source)||/[\r\n,]/.test(target))throw Error("unsupported mount path");
  return ["--mount","type=bind,source="+source+",target="+target+(ro?",readonly":"")];
}
// A whole home folder (or the root) is never mounted, however it was granted (defense in depth beside grantedPaths).
const homeLevel=p=>p==="/"||p==="/root"||p==="/var/root"||/^\/(Users|home)(\/[^/]+)?$/.test(p);
// The mounts of a run: the workspace first, then each grant at /grants/N (N = its place among the grants). A grant
// inside a writable grant (or the workspace inside one) is not mounted again: it is that grant's subfolder, so nested
// grants mean what they mean natively. Writes under a read-only grant cannot be expressed and are refused.
export function mountPlan(work,paths){
  if(homeLevel(work))throw Error("VM workspace must be a project folder, not a home folder or the root");
  const grants=[];
  for(const [i,p] of paths.entries()){
    if(homeLevel(p.path))throw Error("refused grant "+p.path+": a whole home folder or the root");
    if(p.path===work||inside(p.path,work)){if(p.access==="ro")throw Error("read-only grant overlaps writable workspace");continue;}
    grants.push({host:p.path,guest:"/grants/"+(i+1),access:p.access});
  }
  const ws={host:work,guest:"/workspace",access:"rw"};
  const roots=grants.filter(g=>!grants.some(o=>o!==g&&inside(g.host,o.host)));
  for(const g of [ws,...grants]){
    if(roots.includes(g))continue;
    const outer=roots.find(r=>inside(g.host,r.host));
    if(!outer)continue;
    if(outer.access==="ro"&&g.access==="rw")throw Error((g===ws?"workspace ":"writable grant ")+g.host+" is inside read-only grant "+outer.host);
    g.mount=false;g.guest=outer.guest+g.host.slice(outer.host.length);
  }
  return [ws,...grants];
}
export function translatePath(path,map){
  const abs=resolve(path);
  const m=map.filter(x=>inside(abs,x.host)).sort((a,b)=>b.host.length-a.host.length)[0];
  if(!m)throw Error("path is outside granted VM folders: "+path);
  return m.guest+(abs===m.host?"":abs.slice(m.host.length));
}
export function containerArgs({name,image,work,paths,pkg,project,requestDir,responseDir,traceDir,configDir,env,net,tty,uid,gid,cpus=2,memory="2G",args}){
  if(!Number.isInteger(cpus)||cpus<1||cpus>8||!["1G","2G","3G","4G","6G","8G"].includes(memory))throw Error("invalid VM resource limit");
  const map=mountPlan(work,paths);
  const result=["run","--rm","--name",name,"--network",net?"default":"none",...(!net?["--no-dns"]:[]),"--cpus",String(cpus),"--memory",memory,
    "--cap-drop","ALL","--user",uid+":"+gid,"--workdir",map[0].guest,"--interactive",...(tty?["--tty"]:[]),
    ...map.filter(m=>m.mount!==false).flatMap(m=>mount(m.host,m.guest,m.access==="ro")), ...mount(pkg,"/agentbox",true),...mount(project,"/agent-state/sessions"),
    ...mount(configDir,"/agent-config",true),...mount(requestDir,"/relay-in"),...mount(responseDir,"/relay-out",true),...mount(traceDir,"/trace-stage")];
  for(const [key,value] of Object.entries(env))result.push("--env",key+"="+value);
  result.push("--entrypoint","node",image,"/agentbox/lib/container-guest.mjs",...args);
  return result;
}
function checked(command,args,opts={}){
  const r=spawnSync(command,args,{stdio:"inherit",timeout:600000,...opts});
  if(r.status!==0)throw Error(command+" "+args.slice(0,2).join(" ")+" failed; no fallback to native");
  return r;
}
export function ensureContainer(pkg,version){
  if(process.platform!=="darwin"||process.arch!=="arm64")throw Error("Apple Container requires Apple Silicon macOS 26+; explicitly select --backend native for Mac-only tasks");
  const v=spawnSync("sw_vers",["-productVersion"],{encoding:"utf8"});
  if(v.status!==0||Number(v.stdout.split(".")[0])<26)throw Error("Apple Container requires macOS 26+");
  const cli=spawnSync("container",["--version"],{encoding:"utf8"});
  if(cli.status!==0)throw Error("install Apple's signed container package: https://github.com/apple/container/releases");
  checked("container",["system","start"]);
  const pi=spawnSync("pi",["--version"],{encoding:"utf8"});
  const piVersion=pi.stdout?.trim().match(/\b\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?\b/)?.[0];
  if(pi.status!==0||!piVersion)throw Error("cannot determine installed Pi version for Linux image");
  const recipe=createHash("sha256").update(readFileSync(join(pkg,"container/Dockerfile"))).digest("hex").slice(0,12);
  const image="agentbox-linux:"+version+"-pi-"+piVersion+"-"+recipe;
  const inspect=spawnSync("container",["image","inspect",image],{stdio:"ignore",timeout:15000});
  if(inspect.status!==0){
    console.error("agentbox: building the Linux runner image (first use; downloads dependencies on host)");
    checked("container",["build","--tag",image,"--file",join(pkg,"container/Dockerfile"),"--build-arg","PI_VERSION="+piVersion,join(pkg,"container")]);
  }
  return image;
}
export function guestOptions(rest,pkg,map){
  const result=[];
  // Pi arguments are guest-local; explicit file/extension options are translated.
  // All unrecognized options go only to Pi, never to the host container CLI.
  for(let i=0;i<rest.length;i++){
    const arg=rest[i];
    if(arg==="--"){result.push(...rest.slice(i));break;}
    if(["-e","--extension","--skill","--session-dir","--session"].includes(arg)){
      const value=rest[++i];if(!value)throw Error("missing "+arg+" path");
      const abs=resolve(value);
      if(arg==="-e"||arg==="--extension"){
        if(!inside(abs,pkg))throw Error("VM extensions must come from installed AgentBox; use native for external extensions");
        result.push(arg,"/agentbox"+abs.slice(pkg.length));
      }else result.push(arg,translatePath(value,map));
    }else result.push(arg);
  }
  return result;
}
export function isolatedEnv(host,values){
  const result={HOME:"/tmp/agent-home",PI_CODING_AGENT_DIR:"/tmp/agent-pi",TMPDIR:"/tmp",
    AGENTBOX_TRACE_ROOT:"/trace-stage",AGENTBOX_STAY_INSIDE:"1",PI_OFFLINE:"1",...values};
  // Forward only documented numeric budget and known research controls, never auth or arbitrary env.
  for(const key of ["AGENTBOX_DEADLINE","PI_EXEC_BUDGET","PI_EXEC_MAX_TOOLS","PI_EXEC_MAX_REASONING_CHARS","PI_EXEC_MAX_OUTPUT_TOKENS","PI_EXEC_MAX_TOTAL_OUTPUT_TOKENS","PI_EXEC_FINALIZE_SECONDS","PI_EXEC_TELEMETRY","PI_GUARD_SUMMARIZE_THOUGHT","AGENTBOX_TRACE_PARENT","AGENTBOX_TRACE_PHASE","AGENTBOX_TRACE_TODO","AGENTBOX_TRACE_ASSIGNMENT"]){
    if(typeof host[key]==="string"&&host[key].length<=256)result[key]=host[key];
  }
  // agentbox's SearXNG for web_search (lib/searxng.mjs): an http address on the VM network, nothing else
  if(/^http:\/\/[0-9.]{7,15}:\d{2,5}$/.test(host.AGENTBOX_SEARXNG??""))result.AGENTBOX_SEARXNG=host.AGENTBOX_SEARXNG;
  if(host.AGENTBOX_WEB_ONLINE==="1")result.AGENTBOX_WEB_ONLINE="1";
  return result;
}
function importGuestTrace(stage,trace){
  if(!trace)return;
  // A guest may tamper with its own staged records. Treat them as untrusted
  // diagnostics; preserve original timestamps but never trust paths or claims.
  const root=join(stage,trace.runId);
  try{
    if(!lstatSync(root).isDirectory()||lstatSync(root).isSymbolicLink())return;
    for(const name of readdirSync(root).filter(n=>/^pi-[a-f0-9-]{36}\.jsonl$/i.test(n)).slice(0,8)){
      const fd=openSync(join(root,name),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      try{
        const st=fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.size>64*1024*1024)continue;
        const buf=Buffer.alloc(st.size+1);let n=0;
        while(n<buf.length){const got=readSync(fd,buf,n,buf.length-n,n);if(!got)break;n+=got;}
        if(n!==st.size)continue;
        const raw=buf.subarray(0,n).toString("utf8");
        for(const line of raw.split("\n")){
          if(!line)continue;
          try{const e=JSON.parse(line);if(e.schema!==1||e.run_id!==trace.runId||typeof e.event!=="string")continue;
            trace.record(e.event,{...sanitize(e.metadata),guest_timestamp:e.timestamp,guest_elapsed_ms:e.elapsed_ms,guest_seq:e.seq,guest_untrusted:true},e.content);
          }catch{}
        }
      }finally{closeSync(fd);}
    }
  }catch{}
}
export async function runAppleContainer({pkg,version,state,work,paths,cfg,model,thinking,exts,rest,hostEnv,user,net,trace}){
  const tty=Boolean(process.stdin.isTTY&&process.stdout.isTTY);
  const limits=sessionLimits({env:hostEnv,args:rest,tty});
  const {deadline}=limits;
  if(!model.startsWith("ollama/")||/cloud|remote/i.test(model))throw Error("VM backend currently supports local Ollama only; use --backend native explicitly for hosted models");
  const id=model.slice(7),entry=cfg.providers?.ollama?.models?.find(m=>m.id===id);
  if(!entry)throw Error("exact local Ollama model not found");
  const local=await fetch("http://127.0.0.1:11434/api/tags",{signal:AbortSignal.timeout(5000),redirect:"error"});
  const tags=local.ok?(await local.json()).models:[],tag=tags?.find(x=>x.name===id||x.model===id);
  if(!tag?.digest||tag.remote_model||tag.remote_host)throw Error("model not verified as installed locally");
  const map=mountPlan(work,paths);
  const extensions=exts.map(e=>{
    const path=realpathSync(e.path);
    if(!inside(path,pkg))throw Error("external extension requires native backend");
    return ["-e","/agentbox"+path.slice(pkg.length)];
  }).flat();
  const options=guestOptions(rest,pkg,map);
  const image=ensureContainer(pkg,version);
  dir(join(state,"container-projects"));
  const project=dir(projectState(state,work));const sessions=dir(join(project,"sessions"));
  const stage=dir(join(dir(join(state,"container-runs")),randomUUID()));
  const requests=dir(join(stage,"requests")),responses=dir(join(stage,"responses")),traceStage=dir(join(stage,"traces")),configDir=dir(join(stage,"config"));
  const config={providers:{ollama:{api:"openai-completions",apiKey:"ollama",baseUrl:"http://127.0.0.1:11434/v1",
    compat:cfg.providers.ollama.compat,models:[entry]}}};
  writeFileSync(join(configDir,"models.json"),JSON.stringify(config),{mode:0o600});
  // Copy the read-only config inside the guest to its ephemeral private home.
  // Never write host files inside a guest-writable persistent session directory.
  writeFileSync(join(configDir,"settings.json"),JSON.stringify({quietStartup:"header",httpIdleTimeoutMs:1800000}),{mode:0o600});
  const maxTokens=Math.min(16384,Math.max(1,Number(hostEnv.PI_EXEC_MAX_OUTPUT_TOKENS)||8192));
  const env=isolatedEnv(hostEnv,{AGENTBOX_TRACE:trace?.mode??"off",AGENTBOX_TRACE_RUN_ID:trace?.runId??randomUUID(),
    AGENTBOX_CONTAINER_DEADLINE:String(deadline),PI_STAY_INSIDE_ROOTS:map.slice(1).map(m=>m.guest).join(":")});
  const hint="Linux VM workspace mapping (use these paths):\n"+map.map(m=>m.host+" -> "+m.guest+" ("+m.access+")").join("\n");
  const args=["--model",model,...(thinking?["--thinking",thinking]:[]),"--offline","--no-extensions","--no-skills","--no-prompt-templates",
    "--session-dir","/agent-state/sessions","--append-system-prompt",hint,...extensions,...options];
  const name="agentbox-"+randomUUID().slice(0,18);
  const argv=containerArgs({name,image,work,paths,pkg,project:sessions,requestDir:requests,responseDir:responses,traceDir:traceStage,configDir,
    env,net,tty,uid:process.getuid(),gid:process.getgid(),cpus:user.container?.cpus??2,memory:user.container?.memory??"2G",args});
  const port=upstreamPort(hostEnv.AGENTBOX_SWITCHBOARD_PORT??user.container?.switchboardPort);
  const relay=startRelay({requests,responses,model:id,port,...limits,maxTokens,trace});
  let child,cancelDeadline=()=>{},stopping=false,stopReason;
  const stop=(reason)=>{if(stopping)return;stopping=true;stopReason=reason;
    if(reason==="deadline")console.error("agentbox: session deadline reached; stopping VM (resume with agentbox -c)");
    trace?.record("container_stop",{reason},undefined,true);
    spawnSync("container",["stop",name],{stdio:"ignore",timeout:10000});child?.kill("SIGTERM");};
  const signalHandlers=new Map(["SIGINT","SIGTERM","SIGHUP"].map(sig=>[sig,()=>stop(sig)]));
  for(const [sig,handler] of signalHandlers)process.on(sig,handler);
  try{
    trace?.record("container_start",{name,network:net?"online":"none",cpus:user.container?.cpus??2,memory:user.container?.memory??"2G"},undefined,true);
    child=spawn("container",argv,{stdio:"inherit"});
    cancelDeadline=scheduleDeadline(deadline,()=>stop("deadline"));
    const result=await new Promise((ok,reject)=>{child.once("error",reject);child.once("close",(code,signal)=>{ok({code:stopReason==="deadline"?124:code,signal,...(stopReason?{reason:stopReason}:{})});});});
    trace?.record("container_exit",result,undefined,true);
    return result;
  }finally{
    cancelDeadline();for(const [sig,handler] of signalHandlers)process.removeListener(sig,handler);
    await relay.close();
    const removed=cleanupContainer(name);
    importGuestTrace(traceStage,trace);
    // On a normal --rm exit the staging is no longer needed. On uncertain cleanup,
    // leave it private for the operator rather than race a still-running guest.
    if(removed)try{rmSync(stage,{recursive:true,force:true});}catch{}
    else console.error("agentbox: VM cleanup uncertain; inspect "+name+" and private stage "+stage);
  }
}
