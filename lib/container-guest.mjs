// Runs inside the isolated Linux VM. It has no network route in default mode.
import http from "node:http";
import { randomBytes } from "node:crypto";
import { writeFileSync, renameSync, readFileSync, existsSync, openSync, readSync, closeSync, mkdirSync, copyFileSync } from "node:fs";
import { spawn } from "node:child_process";
const pause=ms=>new Promise(ok=>setTimeout(ok,ms));
const deadline=Number(process.env.AGENTBOX_CONTAINER_DEADLINE);
const maxBody=16*1024*1024;
mkdirSync(process.env.HOME,{recursive:true,mode:0o700});
mkdirSync(process.env.PI_CODING_AGENT_DIR,{recursive:true,mode:0o700});
for(const file of ["models.json","settings.json"])copyFileSync("/agent-config/"+file,process.env.PI_CODING_AGENT_DIR+"/"+file);
const server=http.createServer(async(req,res)=>{
  if(req.method!=="POST"||req.url!=="/v1/chat/completions"){res.writeHead(404);res.end();return;}
  let bytes=0,chunks=[],fd;
  try{
    for await(const chunk of req){bytes+=chunk.length;if(bytes>maxBody)throw Error("request too large");chunks.push(chunk);}
    const id=randomBytes(16).toString("hex"),stem="/relay-out/"+id;
    writeFileSync("/relay-in/"+id+".tmp",Buffer.concat(chunks),{flag:"wx",mode:0o600});
    renameSync("/relay-in/"+id+".tmp","/relay-in/"+id+".json");
    while(!existsSync(stem+".head")){
      if(res.destroyed||Date.now()>=deadline)throw Error("relay timeout");await pause(20);
    }
    const head=JSON.parse(readFileSync(stem+".head","utf8"));
    res.writeHead(head.status,{"Content-Type":head.content_type,"Cache-Control":"no-cache"});
    fd=openSync(stem+".body","r");
    let pos=0;
    const buf=Buffer.alloc(65536);
    while(!res.destroyed&&Date.now()<deadline){
      const n=readSync(fd,buf,0,buf.length,pos);
      if(n){pos+=n;if(!res.write(Buffer.from(buf.subarray(0,n))))await new Promise(ok=>{res.once("drain",ok);res.once("close",ok);});continue;}
      if(existsSync(stem+".end")){
        const end=JSON.parse(readFileSync(stem+".end","utf8"));
        if(pos===end.bytes&&end.ok){res.end();return;}
        throw Error("incomplete inference");
      }
      await pause(20);
    }
    throw Error("relay timeout");
  }catch(e){if(!res.headersSent){res.writeHead(502,{"Content-Type":"application/json"});res.end(JSON.stringify({error:"local inference relay failed"}));}else res.destroy();}
  finally{if(fd!==undefined)closeSync(fd);}
});
server.listen(11434,"127.0.0.1",()=>{
  const child=spawn("pi",process.argv.slice(2),{stdio:"inherit"});
  for(const sig of ["SIGINT","SIGTERM","SIGHUP"])process.on(sig,()=>child.kill(sig));
  child.once("error",()=>{server.close();process.exit(1);});
  child.once("exit",(code,signal)=>{server.close();process.exit(code??(signal?1:0));});
});
