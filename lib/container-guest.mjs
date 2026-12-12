// Runs inside the isolated Linux VM. It has no network route in default mode.
import http from "node:http";
import { randomBytes } from "node:crypto";
import { writeFileSync, renameSync, readFileSync, existsSync, openSync, readSync, closeSync, mkdirSync, copyFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { streamResponse } from "./relay-stream.mjs";
const pause=ms=>new Promise(ok=>setTimeout(ok,ms));
const deadline=Number(process.env.AGENTBOX_CONTAINER_DEADLINE);
const maxBody=16*1024*1024;
mkdirSync(process.env.HOME,{recursive:true,mode:0o700});
mkdirSync(process.env.PI_CODING_AGENT_DIR,{recursive:true,mode:0o700});
for(const file of ["models.json","settings.json"])copyFileSync("/agent-config/"+file,process.env.PI_CODING_AGENT_DIR+"/"+file);
const server=http.createServer(async(req,res)=>{
  if(req.method!=="POST"||req.url!=="/v1/chat/completions"){res.writeHead(404);res.end();return;}
  let bytes=0,chunks=[];
  let id;
  const requestDeadline=Math.min(deadline,Date.now()+1800000);
  try{
    for await(const chunk of req){bytes+=chunk.length;if(bytes>maxBody)throw Error("request too large");chunks.push(chunk);}
    id=randomBytes(16).toString("hex");const stem="/relay-out/"+id;
    writeFileSync("/relay-in/"+id+".tmp",Buffer.concat(chunks),{flag:"wx",mode:0o600});
    renameSync("/relay-in/"+id+".tmp","/relay-in/"+id+".json");
    while(!existsSync(stem+".head")){
      if(res.destroyed||Date.now()>=requestDeadline)throw Error("relay timeout");await pause(20);
    }
    const head=JSON.parse(readFileSync(stem+".head","utf8"));
    res.writeHead(head.status,{"Content-Type":head.content_type,"Cache-Control":"no-cache"});
    await streamResponse({stem,deadline:requestDeadline,closed:()=>res.destroyed,
      write:chunk=>res.write(chunk)?undefined:new Promise(ok=>{res.once("drain",ok);res.once("close",ok);})});
    res.end();
  }catch(e){if(!res.headersSent){res.writeHead(502,{"Content-Type":"application/json"});res.end(JSON.stringify({error:"local inference relay failed"}));}else res.destroy();}
  finally {
    // Only acknowledge after streaming has closed its file descriptor. The host
    // owns response deletion; the guest's response mount stays read-only.
    if(id)try{writeFileSync("/relay-in/"+id+".ack","",{flag:"wx",mode:0o600});}catch{}
  }
});
server.listen(11434,"127.0.0.1",()=>{
  const child=spawn("pi",process.argv.slice(2),{stdio:"inherit"});
  for(const sig of ["SIGINT","SIGTERM","SIGHUP"])process.on(sig,()=>child.kill(sig));
  child.once("error",()=>{server.close();process.exit(1);});
  child.once("exit",(code,signal)=>{server.close();process.exit(code??(signal?1:0));});
});
