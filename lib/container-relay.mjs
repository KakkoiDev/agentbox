// A networkless guest requests only chat completions through two scoped mounts.
// The guest cannot select a host URL, HTTP method, port, model or credentials.
import { createHash } from "node:crypto";
import { constants, openSync, closeSync, fstatSync, readSync, writeFileSync, readdirSync, renameSync, unlinkSync, existsSync } from "node:fs";
import { join } from "node:path";

const ID = /^[a-f0-9]{32}$/;
const MAX_REQUEST = 16 * 1024 * 1024, MAX_RESPONSE = 32 * 1024 * 1024;
const KEYS = new Set(["model","messages","tools","tool_choice","temperature","top_p","max_tokens","max_completion_tokens","stream","stream_options","reasoning_effort","think","stop","seed","presence_penalty","frequency_penalty","response_format","parallel_tool_calls"]);
const delay = ms => new Promise(ok => setTimeout(ok,ms));
export function validatedChat(raw, model, maxTokens=8192) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.model !== model || !Array.isArray(raw.messages)) throw Error("invalid model or messages");
  for(const msg of raw.messages){
    if(!msg||typeof msg!=="object")throw Error("invalid chat message");
    if(Array.isArray(msg.content))for(const part of msg.content){
      if(!part||typeof part!=="object")throw Error("invalid message part");
      if(part.type==="image_url"){
        const url=typeof part.image_url==="string"?part.image_url:part.image_url?.url;
        if(typeof url!=="string"||!/^data:image\/(png|jpeg|webp|gif);base64,/i.test(url))throw Error("only inline images are allowed");
      }else if(part.type!=="text"&&part.type!=="input_text")throw Error("unsupported message part");
    }
  }
  const body = Object.fromEntries(Object.entries(raw).filter(([k])=>KEYS.has(k)));
  for(const key of ["max_tokens","max_completion_tokens"]) if(key in body && (!Number.isSafeInteger(body[key]) || body[key]<1)) throw Error("invalid token limit");
  const cap=Math.min(maxTokens,body.max_tokens??maxTokens,body.max_completion_tokens??maxTokens);
  if("max_completion_tokens" in body) body.max_completion_tokens=cap;
  else body.max_tokens=cap;
  if("max_tokens" in body) body.max_tokens=cap;
  return body;
}
export function upstreamPort(value) {
  if(value===undefined||value==="")return 11434;
  if(!/^\d+$/.test(String(value))||Number(value)<1||Number(value)>65535)throw Error("invalid local Switchboard port");
  return Number(value);
}
function readRequest(path) {
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const st=fstatSync(fd);
    if(!st.isFile()||st.nlink!==1||st.size>MAX_REQUEST)throw Error("unsafe request file");
    // bounded read, even if a guest changes the file concurrently.
    const buf=Buffer.alloc(st.size+1);let at=0;
    while(at<buf.length){const n=readSync(fd,buf,at,buf.length-at,at);if(!n)break;at+=n;}
    if(at!==st.size)throw Error("request changed while reading");
    return JSON.parse(buf.subarray(0,at).toString("utf8"));
  } finally {closeSync(fd);}
}
function atomic(path,value) {
  const tmp=path+".tmp";
  writeFileSync(tmp,JSON.stringify(value),{mode:0o600,flag:"wx"});
  renameSync(tmp,path);
}
export function startRelay({requests,responses,model,port=11434,deadline=Date.now()+1800000,requestTimeoutMs=1800000,maxRequests=120,maxTokens=8192,maxTotalBytes=256*1024*1024,responseRetentionMs=300000,maxRetainedResponses=8,trace,fetcher=fetch}) {
  if (!Number.isFinite(responseRetentionMs) || responseRetentionMs < 0 || !Number.isSafeInteger(maxRetainedResponses) || maxRetainedResponses < 1) throw Error("invalid relay retention limits");
  let stopped=false,active=null,task=null,served=0,totalBytes=0;
  const completed=new Map();
  const remove=path=>{try{unlinkSync(path);}catch{}};
  function retire(id) {
    for (const suffix of [".body", ".head", ".end", ".head.tmp", ".end.tmp"]) remove(join(responses,id+suffix));
    for (const suffix of [".json", ".tmp", ".ack"]) remove(join(requests,id+suffix));
    completed.delete(id);
  }
  function reap() {
    for (const [id,finished] of completed) {
      if (existsSync(join(requests,id+".ack")) || Date.now()-finished >= responseRetentionMs || completed.size > maxRetainedResponses) retire(id);
    }
  }
  async function handle(id) {
    const controller=new AbortController();active=controller;
    const requestDeadline=Math.min(deadline,Date.now()+requestTimeoutMs);
    const timer=setTimeout(()=>controller.abort(),Math.max(1,requestDeadline-Date.now()));
    let fd,bytes=0,header=false;
    const stem=join(responses,id);
    try {
      if(++served>maxRequests||Date.now()>=deadline||totalBytes>=maxTotalBytes)throw Error("inference allowance exhausted");
      const body=validatedChat(readRequest(join(requests,id+".json")),model,maxTokens);
      if(port!==11434)body._switchboard_budget={deadline_unix:requestDeadline/1000,priority:1,local_only:true,max_output_tokens:maxTokens};
      trace?.record("container_inference_start",{request_id:id,model,stream:Boolean(body.stream)},body,true);
      const res=await fetcher("http://127.0.0.1:"+port+"/v1/chat/completions",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal:controller.signal,redirect:"error"});
      fd=openSync(stem+".body",constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY,0o600);
      atomic(stem+".head",{status:res.status,content_type:res.headers.get("content-type")??"application/json"});
      header=true;
      const hash=createHash("sha256");
      if(res.body)for await(const chunk of res.body){
        bytes+=chunk.length;totalBytes+=chunk.length;if(bytes>MAX_RESPONSE||totalBytes>maxTotalBytes)throw Error("response exceeds relay limit");
        writeFileSync(fd,chunk);hash.update(chunk);
      }
      atomic(stem+".end",{ok:true,bytes});
      trace?.record("container_inference_end",{request_id:id,status:res.status,bytes,sha256:hash.digest("hex")},undefined,true);
    }catch(error){
      try{
        if(!header){fd=openSync(stem+".body","wx",0o600);const data=Buffer.from(JSON.stringify({error:"local inference request refused or failed"}));writeFileSync(fd,data);bytes=data.length;atomic(stem+".head",{status:502,content_type:"application/json"});}
        atomic(stem+".end",{ok:!header,bytes});
      }catch{}
      trace?.record("container_inference_error",{request_id:id},{message:String(error.message)},true);
    }finally{
      clearTimeout(timer);if(fd!==undefined)closeSync(fd);active=null;
      remove(join(requests,id+".json"));
      completed.set(id,Date.now());reap();
    }
  }
  async function loop(){
    while(!stopped&&Date.now()<deadline){
      reap();
      // Only regular files named by a random request ID are ever read.
      let names;
      try{names=readdirSync(requests);}catch{break;}
      const acknowledged=new Set();
      for(const name of names){
        if(!name.endsWith(".ack"))continue;
        const id=name.slice(0,-4);
        if(ID.test(id)){acknowledged.add(id);retire(id);}
      }
      for(const name of names){
        if(stopped||Date.now()>=deadline)break;
        if(!name.endsWith(".json"))continue;
        const id=name.slice(0,-5);
        if(!ID.test(id)||completed.has(id)||acknowledged.has(id))continue;
        if(existsSync(join(requests,id+".ack"))){retire(id);continue;}
        await handle(id);
      }
      await delay(20);
    }
  }
  task=loop();
  return {async close(){stopped=true;active?.abort();await task;},get served(){return served;}};
}
