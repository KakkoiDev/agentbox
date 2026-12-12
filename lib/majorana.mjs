import {spawn} from "node:child_process";
import {accessSync, constants, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync} from "node:fs";
import {homedir} from "node:os";
import {dirname, join, resolve} from "node:path";

export const MAJORANA_HELP = `agentbox majorana setup [--server PATH] [--model PATH] [--draft PATH]
                       [--context 32768] [--parallel 1|2] [--port 18990]
agentbox majorana serve

setup registers majorana/majorana-1-fast without changing your default model.
serve runs the configured local llama.cpp-mach server in the foreground.
In another terminal: agentbox --backend native -m majorana/majorana-1-fast
Requires the patched Inkling adapter; see docs/majorana.md. No weights are downloaded.`;

function integer(value, label, min, max) {
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value)<min || Number(value)>max)
    throw new Error(`${label} must be an integer from ${min} to ${max}`);
  return Number(value);
}
export function validateMajorana(config) {
  const c={...config};
  for (const key of ["server","model","draft"]) {
    if (typeof c[key]!=="string" || !c[key]) throw new Error(`missing ${key} path`);
    c[key]=resolve(c[key]);
    if (!statSync(c[key]).isFile()) throw new Error(`${key} is not a file: ${c[key]}`);
  }
  accessSync(c.server,constants.X_OK);
  c.context=integer(c.context,"context per request",4096,32768);
  c.parallel=integer(c.parallel,"parallel slots",1,2);
  c.port=integer(c.port,"port",1024,65535);
  return c;
}
export function majoranaArgs(c) {
  return ["-m",c.model,"-md",c.draft,"--spec-type","draft-dspark","--spec-draft-n-max","7",
    "--spec-draft-sampling","probabilistic","-ngl","99","-fa","on","-t","4",
    "-c",String(c.context*c.parallel),"--parallel",String(c.parallel),"--host","127.0.0.1",
    "--port",String(c.port),"--alias","majorana-1-fast","--jinja","--reasoning","off","--reasoning-effort","none"];
}
function read(path) { return existsSync(path) ? JSON.parse(readFileSync(path,"utf8")) : {}; }
function atomic(path, data) {
  mkdirSync(dirname(path),{recursive:true});
  const temp=path+`.${process.pid}.tmp`;
  writeFileSync(temp,JSON.stringify(data,null,2)+"\n",{mode:0o600});
  renameSync(temp,path);
}
export function setupMajorana(state, config) {
  const c=validateMajorana(config), path=join(state,"pi","models.json"), models=read(path);
  models.providers??={};
  const old=models.providers.majorana??{};
  const model={id:"majorana-1-fast",name:"Majorana-1 fast (DSpark7)",reasoning:false,input:["text"],
    contextWindow:c.context,maxTokens:Math.min(8192,Math.floor(c.context/2)),
    cost:{input:0,output:0,cacheRead:0,cacheWrite:0},
    compat:{supportsStore:false,supportsDeveloperRole:false,supportsReasoningEffort:false,
      supportsUsageInStreaming:true,supportsStrictMode:false,maxTokensField:"max_tokens"}};
  models.providers.majorana={...old,api:"openai-completions",apiKey:"local",baseUrl:`http://127.0.0.1:${c.port}/v1`,
    models:[...(old.models??[]).filter(m=>m.id!==model.id),model]};
  // Parse and validate everything before replacing either config file.
  atomic(join(state,"majorana.json"),c);
  atomic(path,models);
  return c;
}
export async function majoranaCmd(argv,{state,home=homedir(),output=console.log}={}) {
  const [command,...rest]=argv;
  if (!command || command==="help" || command==="--help") return output(MAJORANA_HELP);
  if(command==="setup") {
    const c={server:join(home,"Code/llama.cpp-mach/build/bin/llama-server"),
      model:join(home,"Models/majorana-1/Majorana-1.gguf"),
      draft:join(home,"Models/majorana-1/dspark-Inkling-2-Mini-BF16-mainline.gguf"),context:32768,parallel:1,port:18990};
    for(let i=0;i<rest.length;i+=2) {
      const key=rest[i].replace(/^--/,"");
      if(!rest[i].startsWith("--") || !Object.hasOwn(c,key) || rest[i+1]===undefined || rest[i+1].startsWith("--"))
        throw new Error(`invalid Majorana setup option: ${rest[i]}`);
      c[key]=rest[i+1];
    }
    const saved=setupMajorana(state,c);
    output(`Registered majorana/majorana-1-fast: ${saved.context} context per request, ${saved.parallel} slot(s).\nStart: agentbox majorana serve\nThen: agentbox --backend native -m majorana/majorana-1-fast`);
    return;
  }
  if(command!=="serve" || rest.length) throw new Error("use agentbox majorana setup or agentbox majorana serve");
  const path=join(state,"majorana.json");
  if(!existsSync(path)) throw new Error("run agentbox majorana setup first");
  const c=validateMajorana(read(path));
  output(`Majorana: http://127.0.0.1:${c.port}, ${c.context} context per request, ${c.parallel} slot(s); Ctrl-C stops the server.`);
  const child=spawn(c.server,majoranaArgs(c),{stdio:"inherit"});
  const signals=["SIGINT","SIGTERM","SIGHUP"];
  const handlers=new Map(signals.map(signal=>[signal,()=>child.kill(signal)]));
  for(const [signal,handler] of handlers) process.on(signal,handler);
  try {
    await new Promise((resolve,reject)=>{
      child.once("error",reject);
      child.once("exit",(code,signal)=>code===0 || signal==="SIGINT" ? resolve() : reject(new Error(`Majorana server exited (${code??signal})`)));
    });
  } finally { for(const [signal,handler] of handlers) process.off(signal,handler); }
}
