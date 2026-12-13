import {spawn} from "node:child_process";
import {readFileSync,mkdirSync,openSync,closeSync,unlinkSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {validateMajorana,majoranaArgs} from "./majorana.mjs";

// A shared model server outlives an individual agent session. Only disposable
// agents are reaped when their task ends; killing shared weights breaks peers.
export async function ensureMajorana(state,{timeoutMs=300000,output=console.error}={}) {
  const c=validateMajorana(JSON.parse(readFileSync(join(state,"majorana.json"),"utf8")));
  const end=Date.now()+timeoutMs;
  const base=`http://127.0.0.1:${c.port}`;
  const ready=async()=>{
    let r;
    try {r=await fetch(base+"/v1/models",{signal:AbortSignal.timeout(1500)});}catch{return false;}
    if(r.status===503)return null;
    if(!r.ok)throw new Error(`Majorana port ${c.port} has an unexpected service (${r.status})`);
    const data=await r.json();
    if(!data.data?.some(m=>m.id==="majorana-1-fast"))throw new Error(`Majorana port ${c.port} belongs to another model server`);
    return true;
  };
  const waitExisting=async()=>{
    let status=await ready();
    while(status===null) {
      if(Date.now()>=end)throw new Error("Existing Majorana server is still loading; inspect its log");
      await new Promise(resolve=>setTimeout(resolve,200));status=await ready();
    }
    return status;
  };
  if(await waitExisting())return {started:false};
  mkdirSync(state,{recursive:true});
  const lock=join(state,"majorana-start.lock");
  const pause=()=>new Promise(resolve=>setTimeout(resolve,200));
  let locked=false,child,error;
  try {
    while(!locked) {
      try {const fd=openSync(lock,"wx",0o600);try{writeFileSync(fd,String(process.pid));}finally{closeSync(fd);}locked=true;}
      catch(e) {
        if(e.code!=="EEXIST")throw e;
        try {
          const owner=Number(readFileSync(lock,"utf8"));
          if(Number.isInteger(owner)&&owner>0) {
            try{process.kill(owner,0);}catch(err){if(err.code==="ESRCH")throw new Error("Stale Majorana startup lock: remove "+lock+" after confirming no startup is running");else throw err;}
          }
        }catch(err){if(err.code!=="ENOENT")throw err;}
        if(await ready())return {started:false};
        if(Date.now()>=end)throw new Error("Majorana startup lock timed out; inspect majorana-server.log");
        await pause();
      }
    }
    if(await waitExisting())return {started:false};
    const log=openSync(join(state,"majorana-server.log"),"a",0o600);
    try {
      child=spawn(c.server,majoranaArgs(c),{detached:true,stdio:["ignore",log,log]});
      child.once("error",e=>{error=e;});
      child.unref();
    }finally{closeSync(log);}
    output("agentbox: loading Majorana (shared server; log: "+join(state,"majorana-server.log")+")");
    while(true) {
      if(error)throw error;
      if(child.exitCode!==null||child.signalCode!==null)throw new Error("Majorana server exited; inspect majorana-server.log");
      if(await ready())return {started:true,pid:child.pid};
      if(Date.now()>=end)throw new Error("Majorana startup timed out; inspect majorana-server.log");
      await pause();
    }
  }catch(e){if(child?.pid)try{child.kill("SIGTERM");}catch{}throw e;}
  finally{if(locked)unlinkSync(lock);}
}
