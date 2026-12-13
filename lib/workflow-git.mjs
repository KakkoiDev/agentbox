import {spawn} from "node:child_process";
import {realpathSync} from "node:fs";
import {basename,resolve} from "node:path";
import {repoOf} from "./github-broker.mjs";

export function runProcess(command,args,cwd,{env=process.env,signal,timeout=120000}={}) {
 return new Promise(resolve=>{
  let out="",err="",finished=false,stopped=false,timer,killTimer;
  const childEnv={...env};delete childEnv.NODE_TEST_CONTEXT;
  const child=spawn(command,args,{cwd,env:childEnv,detached:true,stdio:["ignore","pipe","pipe"]});
  const stop=()=>{if(!stopped)err+="\nCommand stopped: cancellation, timeout or output cap";stopped=true;try{process.kill(-child.pid,"SIGTERM");}catch{}killTimer??=setTimeout(()=>{try{process.kill(-child.pid,"SIGKILL");}catch{}},250);};
  const finish=(code,error)=>{if(finished)return;finished=true;clearTimeout(timer);clearTimeout(killTimer);signal?.removeEventListener("abort",stop);resolve({code:stopped?(code||124):(code??1),out,err:err+(error?String(error):"")});};
  const capture=key=>chunk=>{if(key==="out")out+=chunk.toString().slice(0,Math.max(0,1024*1024-out.length-err.length));else err+=chunk.toString().slice(0,Math.max(0,1024*1024-out.length-err.length));if(out.length+err.length>=1024*1024){err+="\noutput limit";stop();}};
  child.stdout.on("data",capture("out"));child.stderr.on("data",capture("err"));
  child.once("error",e=>finish(1,e.message));child.once("close",code=>finish(code));
  signal?.addEventListener("abort",stop,{once:true});if(signal?.aborted)stop();timer=setTimeout(stop,timeout);
 });
}
const checked=r=>{if(r.code!==0)throw Error((r.err||r.out||"command failed").slice(-2000));return r.out.trim();};
export function createPublisher({work,enabled=false,owner,initialDirty=[],initialProject,run=runProcess,runLocalGit,onEvent=()=>{}}) {
 work=realpathSync(work);
 return async ({files,assertUnchanged,signal,title="complete verified task"})=>{
  if(!enabled)return {mode:"local_only"};
  if(initialDirty.length)throw Error("Automatic publication paused: repository had preexisting changes. Keep them intact; use a clean checkout or --no-auto-git.");
  const call=async(cmd,args)=>{
   if(signal?.aborted)throw Error("Publication cancelled");onEvent({command:cmd,args});
   const options={signal,env:{...process.env,GH_PROMPT_DISABLED:"1",GIT_TERMINAL_PROMPT:"0"}};
   if(cmd==="git") {
    const hardened=["-c","core.hooksPath=/dev/null","-c","core.fsmonitor=false","-c","core.sshCommand=ssh","-c","credential.helper=","-c","credential.helper=!gh auth git-credential","-c","push.recurseSubmodules=no",...args];
    return runLocalGit&&args[0]!=="push"?runLocalGit(hardened,options):run(cmd,hardened,work,options);
   }
   return run(cmd,args,work,options);
  };
  const git=async(...args)=>checked(await call("git",args));
  const top=await call("git",["rev-parse","--show-toplevel"]);const fresh=top.code!==0;
  if(!fresh&&realpathSync(top.out.trim())!==work)throw Error("Automatic publication requires the repository root as the workspace");
  if(fresh)await git("init","-b","main");
  const login=owner||checked(await call("gh",["api","user","--jq",".login"]));
  if(!/^[A-Za-z0-9-]{1,39}$/.test(login))throw Error("Invalid GitHub owner");
  const origin=await call("git",["remote","get-url","origin"]);
  if(origin.code===0&&repoOf(origin.out)?.owner.toLowerCase()!==login.toLowerCase())throw Error("origin is not a repository of the configured GitHub owner");
  let stagedFiles=files;
  if(initialProject??fresh) {
   const listed=await git("ls-files","--others","--exclude-standard","-z");stagedFiles=[...new Set([...files,...listed.split("\0").filter(Boolean)])];
   const unsafe=stagedFiles.filter(p=>/(^|\/)(?:\.env(?:\.|$)|credentials|id_rsa|id_ed25519)|\.(?:pem|key)$/i.test(p)&&!/(?:example|sample|template)/i.test(p));
   if(unsafe.length)throw Error("Refusing to publish credential-like files: "+unsafe.join(", "));
  }
  const existingIndex=await git("diff","--cached","--name-only","-z");
  if(existingIndex.split("\0").filter(Boolean).some(p=>!stagedFiles.some(f=>p===f||f.endsWith("/")&&p.startsWith(f))))throw Error("Unrelated staged changes must be preserved; publication stopped");
  await assertUnchanged();
  await git("--literal-pathspecs","add","--",...stagedFiles);
  const diff=await call("git",["diff","--cached","--quiet"]);
  if(diff.code===1)await git("commit","-m","agentbox: "+title.split("\n")[0].slice(0,100));else if(diff.code!==0)checked(diff);
  await assertUnchanged();
  await git("diff","--exit-code","HEAD","--",...files);
  if(origin.code!==0) {
   const name=basename(work);if(!/^[A-Za-z0-9._-]{1,100}$/.test(name))throw Error("Workspace name is not a supported repository name");
   const exists=await call("gh",["repo","view",`${login}/${name}`,"--json","nameWithOwner"]);
   if(exists.code===0)throw Error("Repository already exists; configure its origin explicitly before retrying");
   checked(await call("gh",["repo","create",`${login}/${name}`,"--private","--source",work,"--remote","origin"]));
  }
  const urls=(await git("remote","get-url","--push","--all","origin")).split("\n");
  const fetchRepo=repoOf(await git("remote","get-url","origin"));
  if(urls.length!==1||repoOf(urls[0])?.full.toLowerCase()!==fetchRepo?.full.toLowerCase()||fetchRepo?.owner.toLowerCase()!==login.toLowerCase())throw Error("Unapproved GitHub push destination");
  const branch=await git("symbolic-ref","--short","HEAD");
  await assertUnchanged();await git("push","--set-upstream","origin",`refs/heads/${branch}:refs/heads/${branch}`);
  initialProject=false;
  return {mode:"pushed",commit:await git("rev-parse","HEAD"),branch,repo:fetchRepo.full};
 };
}
