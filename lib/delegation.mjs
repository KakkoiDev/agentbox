import {mirrorChildTraces} from "./delegation-recording.mjs";
import {spawn} from "node:child_process";
import {createHash,randomUUID} from "node:crypto";
import {chmodSync,closeSync,constants,fstatSync,lstatSync,mkdirSync,mkdtempSync,openSync,readFileSync,readdirSync,readSync,rmSync,writeFileSync} from "node:fs";
import {createConnection,createServer} from "node:net";
import {tmpdir} from "node:os";
import {dirname,isAbsolute,join} from "node:path";
import {StringDecoder} from "node:string_decoder";

const MAX_WIRE=1024*1024, MAX_ARTIFACT=32*1024;
function bounded(n,name,min,max) {
  if(!Number.isSafeInteger(n)||n<min||n>max)throw new Error(`${name} must be ${min}–${max}`);
  return n;
}
function relative(path) {
  if(typeof path!=="string"||path.length>180||isAbsolute(path)||path.includes("\\")||
    !path.split("/").every(p=>p && p!=="." && p!==".." && /^[\w.-]+$/.test(p)))
    throw new Error("use a simple relative artifact path without traversal");
  return path;
}
function localProvider(cfg,model) {
  const index=model.indexOf("/"), provider=model.slice(0,index), id=model.slice(index+1), p=cfg.providers?.[provider];
  if(!["ollama","majorana"].includes(provider)||!p?.models?.some(m=>m.id===id))throw new Error("unknown local delegate model");
  const url=new URL(p.baseUrl);
  if(url.protocol!=="http:"||!["localhost","127.0.0.1","[::1]"].includes(url.hostname)||url.username||url.password)
    throw new Error("delegate model must use a local HTTP server");
  return {provider,entry:{...p,models:p.models.filter(m=>m.id===id)}};
}
function artifact(work,path) {
  let current=work;
  for(const part of relative(path).split("/")) {
    current=join(current,part);
    if(lstatSync(current).isSymbolicLink())throw new Error("symlink artifact refused");
  }
  if(!lstatSync(current).isFile())throw new Error("artifact must be a regular file");
  const fd=openSync(current,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const info=fstatSync(fd);
    if(!info.isFile()||info.nlink!==1||info.size>MAX_ARTIFACT)throw new Error("artifact must be a regular text file of at most 32 KiB");
    const bytes=readFileSync(fd);
    if(bytes.length>MAX_ARTIFACT||bytes.includes(0))throw new Error("invalid or oversized text artifact");
    return {path,bytes:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex"),content:bytes.toString("utf8")};
  } finally {closeSync(fd);}
}
function killGroup(child,signal) {
  if(!child?.pid)return;
  try {process.kill(-child.pid,signal);} catch(error) {if(error.code!=="ESRCH")throw error;}
}
function childSteps(state) {
  // Bounded, untrusted diagnostics make a wrong artifact debuggable after cleanup.
  const steps=[];let visited=0,inspected=0,budget=512*1024;
  function visit(path,depth=0) {
    if(depth>3||visited++>=16||inspected>=4||budget<=0)return;
    let entries;try{if(!lstatSync(path).isDirectory()||lstatSync(path).isSymbolicLink())return;entries=readdirSync(path,{withFileTypes:true});}catch{return;}
    for(const entry of entries.slice(0,16)) {
      const file=join(path,entry.name);
      if(entry.isDirectory()){visit(file,depth+1);continue;}
      if(!entry.isFile()||!file.endsWith(".jsonl"))continue;
      if(inspected++>=4||budget<=0)return;
      let fd;
      try {
        fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
        const info=fstatSync(fd);if(!info.isFile()||info.nlink!==1)continue;
        const size=Math.min(info.size,256*1024,budget),buffer=Buffer.alloc(size);budget-=size;
        readSync(fd,buffer,0,size,Math.max(0,info.size-size));
        for(const line of buffer.toString().split("\n")) {
          let row;try{row=JSON.parse(line);}catch{continue;}
          const message=row.message??{};
          if(message.role==="toolResult")steps.push({kind:"result",tool:message.toolName,isError:!!message.isError,text:JSON.stringify(message.content).slice(0,1000)});
          if(message.role==="assistant"&&Array.isArray(message.content))for(const c of message.content)
            if(c.type==="toolCall")steps.push({kind:"call",tool:c.name,arguments:JSON.stringify(c.arguments).slice(0,1000)});
        }
      }catch{}finally{if(fd!==undefined)closeSync(fd);}
    }
  }
  visit(join(state,"pi/sessions"));
  return {source:"untrusted_child_session",steps:steps.slice(-8)};
}
export function createDelegator({pkg,cfg,models=["ollama/lfm2.5:8b-a1b-card"],allowResearch=false,
  maxConcurrent=2,maxTasks=8,maxSeconds=600,launch,openTaskView=()=>null,childTraceMode="off",onRecord=()=>{},onEvent=()=>{}}={}) {
  if(!["full","metadata","off"].includes(childTraceMode))throw new Error("invalid child trace mode");
  bounded(maxConcurrent,"maxConcurrent",1,2);bounded(maxTasks,"maxTasks",1,64);bounded(maxSeconds,"maxSeconds",1,900);
  if(!Array.isArray(models)||!models.length||models.length>8)throw new Error("provide 1–8 allowed delegate models");
  for(const model of models)localProvider(cfg,model);
  const root=mkdtempSync(join(process.platform==="darwin"?"/private/tmp":tmpdir(),"agentbox-delegates-"));chmodSync(root,0o700);
  const active=new Map();let total=0,closed=false;
  async function run(request,signal) {
    if(closed)throw new Error("delegation is closed");
    if(signal?.aborted)throw new Error("delegation cancelled");
    if(active.size>=maxConcurrent)throw new Error("delegate concurrency limit reached; wait for an active task");
    if(total>=maxTasks)throw new Error("delegate session task limit reached");
    if(!request||typeof request!=="object"||Array.isArray(request))throw new Error("invalid delegate request");
    for(const key of Object.keys(request))if(!["task","model","outputs","inputs","seconds","research"].includes(key))throw new Error(`unknown delegate option: ${key}`);
    const model=request.model??models[0];if(!models.includes(model))throw new Error("delegate model is not allowed");
    if(typeof request.task!=="string"||!request.task.trim()||Buffer.byteLength(request.task)>16000)throw new Error("task must be 1–16000 bytes");
    if(request.research!==undefined&&typeof request.research!=="boolean")throw new Error("research must be boolean");
    if(request.research&&!allowResearch)throw new Error("research network is not enabled for this session");
    const seconds=bounded(request.seconds??Math.min(300,maxSeconds),"seconds",1,maxSeconds);
    const outputs=request.outputs??["result.md"];
    if(!Array.isArray(outputs)||!outputs.length||outputs.length>8||new Set(outputs).size!==outputs.length)throw new Error("provide 1–8 unique output paths");
    outputs.forEach(relative);
    const inputs=request.inputs??[];
    if(!Array.isArray(inputs)||inputs.length>8)throw new Error("at most 8 input files");
    let bytes=0;const inputPaths=new Set();
    for(const file of inputs) {
      relative(file?.path);
      if(inputPaths.has(file.path)||typeof file.content!=="string")throw new Error("input paths must be unique and contents must be text");
      inputPaths.add(file.path);bytes+=Buffer.byteLength(file.content);
    }
    if(bytes>MAX_ARTIFACT)throw new Error("input files exceed 32 KiB");
    const id=randomUUID(),folder=join(root,id),work=join(folder,"workspace"),state=join(folder,"state");
    const started=Date.now(),controller=new AbortController();let done;
    const completed=new Promise(resolve=>{done=resolve;});active.set(id,{controller,completed});total++;
    const emit=event=>{try{onEvent(event);}catch{}};
    emit({type:"start",id,model,research:!!request.research,inputs:inputs.map(file=>({path:file.path,bytes:Buffer.byteLength(file.content),sha256:createHash("sha256").update(file.content).digest("hex")}))});
    const cancel=()=>controller.abort();signal?.addEventListener("abort",cancel,{once:true});
    let recordingErrors=0;
    const record=(event,metadata={},content)=>{
      if(childTraceMode==="off")return;
      try{onRecord(event,{id,model,...metadata},content);}catch(error){
        if(recordingErrors++===0)console.error("agentbox: child recording failed: "+error.message);
      }
    };
    let mirror;
    if(childTraceMode!=="off") {
      record("assignment",{research:!!request.research,seconds,outputs,mode:childTraceMode},{task:request.task,inputs});
      mirror=mirrorChildTraces(join(state,"traces"),record);
    }
    const outputDecoders={stdout:new StringDecoder("utf8"),stderr:new StringDecoder("utf8")};
    let view;
    let child,timer,killTimer,status="failed",tail="",outputBytes=0,exitCode=null;
    const stop=()=>{
      try{killGroup(child,"SIGTERM");}catch{}
      killTimer??=setTimeout(()=>{try{killGroup(child,"SIGKILL");}catch{}},250);
    };
    try {
      mkdirSync(work,{recursive:true,mode:0o700});mkdirSync(join(state,"pi"),{recursive:true,mode:0o700});
      for(const file of inputs) {const path=join(work,file.path);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,file.content,{mode:0o600});}
      const {provider,entry}=localProvider(cfg,model);
      writeFileSync(join(state,"pi/models.json"),JSON.stringify({providers:{[provider]:entry}}),{mode:0o600});
      const config=join(folder,"config.json");
      writeFileSync(config,JSON.stringify({issues:false,extensions:request.research?["web"]:[],paths:[]}),{mode:0o600});
      const env={};
      for(const key of ["PATH","HOME","LANG","LC_ALL","TERM","USER","LOGNAME"])if(process.env[key])env[key]=process.env[key];
      Object.assign(env,{AGENTBOX_HOME:state,AGENTBOX_CONFIG:config,AGENTBOX_DELEGATION_CHILD:"1",AGENTBOX_TRACE:childTraceMode,AGENTBOX_ISSUES:"off",AGENTBOX_KITS:"0",
        AGENTBOX_DELEGATE_DEADLINE_MS:String(started+seconds*1000),AGENTBOX_DELEGATE_OWNER_PID:String(process.pid)});
      const ollama=cfg.providers?.ollama?.baseUrl;
      if(ollama)env.OLLAMA_HOST_URL=ollama.replace(/\/v1\/?$/,"");
      try{view=openTaskView({folder,id,model,seconds});}catch(error){emit({type:"view_error",id,message:error.message});}
      const prompt=`Complete this delegated task in this disposable workspace. Inputs are the files provided here. Write these output files: ${outputs.join(", ")}. Verify your work, then finish. The caller will inspect the returned files; your exit status alone is not proof of correctness. Do not start background services or delegate further.\n\n${request.task}`;
      const args=[join(pkg,"bin/agentbox.mjs"),"--backend","native","--sandbox",request.research?"net":"workspace","-m",model,"-t","off","-p",prompt];
      child=launch?launch({cwd:work,env,request}):spawn(process.execPath,[join(pkg,"lib/delegation-worker.mjs"),...args],{cwd:work,env,detached:true,stdio:["ignore","pipe","pipe"]});
      const consume=(stream,chunk)=>{if(childTraceMode!=="off"&&outputBytes<2*1024*1024)try{record("output",{stream,bytes:chunk.length},{text:outputDecoders[stream].write(chunk.subarray(0,2*1024*1024-outputBytes))});}catch{}if(outputBytes<2*1024*1024)view?.write(chunk.subarray(0,2*1024*1024-outputBytes));outputBytes+=chunk.length;tail=(tail+chunk.toString()).slice(-8000);if(outputBytes>2*1024*1024){status="output_limit";stop();}};
      child.stdout?.on("data",chunk=>consume("stdout",chunk));child.stderr?.on("data",chunk=>consume("stderr",chunk));
      child.once("exit",stop);
      controller.signal.addEventListener("abort",()=>{status="cancelled";stop();},{once:true});
      const exited=new Promise((resolve,reject)=>{child.once("error",reject);child.once("close",(code,signal)=>resolve({code,signal}));});
      timer=setTimeout(()=>{status="timed_out";stop();},seconds*1000);
      if(controller.signal.aborted){status="cancelled";stop();}
      const exit=await exited;exitCode=exit.code;
      // Reap any remaining descendants even after an apparently successful parent.
      stop();await new Promise(resolve=>setTimeout(resolve,300));
      if(exit.code!==0||["cancelled","timed_out","output_limit"].includes(status))return {id,model,status,exitCode,artifacts:[],diagnostic:tail,toolHistory:childSteps(state)};
      const artifacts=outputs.map(path=>artifact(work,path));
      if(artifacts.reduce((sum,a)=>sum+a.bytes,0)>MAX_ARTIFACT)throw new Error("combined artifacts exceed 32 KiB");
      record("artifacts",{count:artifacts.length},{artifacts});
      status="completed";
      return {id,model,status,exitCode,delivery:"inline_only",independentlyVerified:false,artifacts,diagnostic:tail,toolHistory:childSteps(state)};
    } catch(error) {return {id,model,status,exitCode,artifacts:[],error:error.message,diagnostic:tail,toolHistory:childSteps(state)};}
    finally {
      clearTimeout(timer);clearTimeout(killTimer);
      try{view?.close();}catch{}
      try{killGroup(child,"SIGKILL");}catch{}
      for(const [stream,decoder] of Object.entries(outputDecoders)) {
        const text=decoder.end();if(text)record("output",{stream,final:true,bytes:0},{text});
      }
      mirror?.close();
      signal?.removeEventListener("abort",cancel);
      try{rmSync(folder,{recursive:true,force:true});}finally{
        emit({type:"end",id,model,status,exitCode,recordingErrors,outputBytes,outputLimitBytes:2*1024*1024,outputTruncated:outputBytes>2*1024*1024,durationMs:Date.now()-started});active.delete(id);done();
      }
    }
  }
  return {run,root,get active(){return active.size;},get total(){return total;},async close(){
    closed=true;for(const job of active.values())job.controller.abort();
    await Promise.all([...active.values()].map(job=>job.completed));rmSync(root,{recursive:true,force:true});
  }};
}

export async function serveDelegation(delegator,socket) {
  const clients=new Set();
  const server=createServer(client=>{
    clients.add(client);const controller=new AbortController(),decoder=new StringDecoder("utf8");let data="",started=false,bytes=0;
    client.on("error",()=>{});client.on("close",()=>{clients.delete(client);controller.abort();});
    const initial=setTimeout(()=>client.destroy(),5000);
    client.on("data",async chunk=>{
      if(started)return client.destroy();
      bytes+=chunk.length;if(bytes>MAX_WIRE)return client.destroy();data+=decoder.write(chunk);
      if(!data.includes("\n"))return;
      started=true;clearTimeout(initial);
      try {
        const result=await delegator.run(JSON.parse(data.trim()),controller.signal);
        if(!client.destroyed)client.end(JSON.stringify({ok:true,result})+"\n");
      }catch(error){if(!client.destroyed)client.end(JSON.stringify({ok:false,error:error.message})+"\n");}
    });
    client.once("close",()=>clearTimeout(initial));
  });
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(socket,resolve);});chmodSync(socket,0o600);
  return {socket,async close(){for(const client of clients)client.destroy();await delegator.close();await new Promise(resolve=>server.close(resolve));rmSync(socket,{force:true});}};
}
export function askDelegation(socket,request,signal) {
  return new Promise((resolve,reject)=>{
    const data=JSON.stringify(request)+"\n";if(Buffer.byteLength(data)>MAX_WIRE)return reject(new Error("delegate request too large"));
    if(signal?.aborted)return reject(new Error("delegation cancelled"));
    const client=createConnection(socket),decoder=new StringDecoder("utf8");let buffer="",settled=false,bytes=0;
    const finish=(error,result)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener("abort",cancel);client.destroy();error?reject(error):resolve(result);};
    const cancel=()=>finish(new Error("delegation cancelled"));
    const timer=setTimeout(()=>finish(new Error("delegate broker timed out")),(request.seconds??300)*1000+30000);
    signal?.addEventListener("abort",cancel,{once:true});
    client.on("connect",()=>client.write(data));client.on("error",error=>finish(error));
    client.on("end",()=>{if(!settled)finish(new Error("delegate broker disconnected"));});
    client.on("data",chunk=>{
      bytes+=chunk.length;if(bytes>MAX_WIRE)return finish(new Error("delegate response too large"));buffer+=decoder.write(chunk);
      if(buffer.includes("\n")){try{finish(null,JSON.parse(buffer.trim()));}catch(error){finish(error);}}
    });
  });
}
