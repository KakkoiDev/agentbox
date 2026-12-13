import {test} from "node:test";
import assert from "node:assert/strict";
import {writeFileSync,mkdirSync,readFileSync,existsSync} from "node:fs";
import {join,basename} from "node:path";
import {createPublisher,runProcess} from "../lib/workflow-git.mjs";
import {tempDir} from "./temp-dir.mjs";
const strip=args=>{while(args[0]==="-c")args=args.slice(2);return args;};
async function fixture({fresh=false,initialDirty=[]}={}) {
 const work=tempDir("ab-publish-"),calls=[];
 const git=async(...args)=>{const r=await runProcess("git",args,work);assert.equal(r.code,0,r.err);return r.out.trim();};
 if(!fresh){await git("init","-b","main");await git("config","user.name","Test");await git("config","user.email","test@example.org");}
 const run=async(cmd,args,cwd,opts)=>{
  calls.push({cmd,args});const a=strip(args);
  if(cmd==="gh") {
   if(a[0]==="api")return {code:0,out:"TestOwner",err:""};
   if(a[1]==="view")return {code:1,out:"",err:"not found"};
   if(a[1]==="create"){await git("remote","add","origin",`git@github.com:TestOwner/${basename(work)}.git`);return {code:0,out:"created",err:""};}
  }
  if(cmd==="git"&&a[0]==="push")return {code:0,out:"pushed",err:""};
  return runProcess(cmd,args,cwd,{...opts,env:{...process.env,GIT_AUTHOR_NAME:"Test",GIT_AUTHOR_EMAIL:"test@example.org",GIT_COMMITTER_NAME:"Test",GIT_COMMITTER_EMAIL:"test@example.org"}});
 };
 return {work,calls,git,publish:createPublisher({work,enabled:true,initialDirty,run})};
}
test("verified publishing creates a private repository via gh and pushes without force",async()=>{
 const {work,calls,publish,git}=await fixture({fresh:true});writeFileSync(join(work,"feature.txt"),"implemented");writeFileSync(join(work,"README.md"),"project context");
 const result=await publish({files:["feature.txt"],title:"Implement feature",assertUnchanged:async()=>{}});
 assert.equal(result.mode,"pushed");assert.ok(calls.some(c=>c.cmd==="gh"&&c.args.includes("--private")));
 assert.ok(calls.some(c=>strip(c.args)[0]==="push"&&!c.args.includes("--force")));
 assert.match(await git("show","HEAD:README.md"),/project context/);
});
test("publication preserves preexisting or unrelated staged work and refuses another owner's remote",async()=>{
 const dirty=await fixture({initialDirty:[" M user.txt"]});await assert.rejects(dirty.publish({files:["x"],assertUnchanged:async()=>{}}),/preexisting/);assert.equal(dirty.calls.length,0);
 const f=await fixture();writeFileSync(join(f.work,"feature"),"new");writeFileSync(join(f.work,"unrelated"),"user");await f.git("add","unrelated");
 await assert.rejects(f.publish({files:["feature"],assertUnchanged:async()=>{}}),/Unrelated staged/);
 await f.git("remote","add","origin","git@github.com:OtherOwner/repo.git");await assert.rejects(f.publish({files:["feature"],assertUnchanged:async()=>{}}),/configured GitHub owner/);
});
test("repository hooks never execute in the host publisher",async()=>{
 const f=await fixture();const hook=join(f.work,".git/hooks/pre-commit");writeFileSync(hook,"#!/bin/sh\ntouch hook-ran\n",{mode:0o755});writeFileSync(join(f.work,"feature"),"new");
 await f.publish({files:["feature"],assertUnchanged:async()=>{}});assert.equal(existsSync(join(f.work,"hook-ran")),false);
});
test("a timed out command cannot report successful verification even if its handler exits zero",async()=>{
 const root=tempDir("ab-check-timeout-");const r=await runProcess(process.execPath,["-e","process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},1000)"],root,{timeout:100});assert.notEqual(r.code,0);
});
