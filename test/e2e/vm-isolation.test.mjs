// End-to-end, on a Mac with Apple Container only (skipped elsewhere: CI's Linux tests cannot prove VM isolation).
// Boots the runner image with exactly the arguments AgentBox builds (containerArgs) and probes the boundaries from
// inside. Run: node --test test/e2e/  (2026-12-09: all pass on macOS 27, container 1.7.1)
import {test} from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync,mkdirSync,writeFileSync,symlinkSync,readFileSync} from "node:fs";
import {join,dirname} from "node:path";
import {homedir} from "node:os";
import {fileURLToPath} from "node:url";
import {containerArgs} from "../../lib/apple-container.mjs";

const PKG=join(dirname(fileURLToPath(import.meta.url)),"../..");
const has=spawnSync("container",["--version"]).status===0;
const image=has?spawnSync("container",["image","ls","--format","json"],{encoding:"utf8"}).stdout:"";
const tag=(image.match(/agentbox-linux:[\w.-]+/)||[])[0];
const PROBE=`import fs from "node:fs";import net from "node:net";import dns from "node:dns/promises";const r={};
const w=p=>{try{fs.writeFileSync(p,"x");fs.unlinkSync(p);return "writable"}catch(e){return e.code}};
const rd=p=>{try{return "read:"+fs.readFileSync(p,"utf8").trim()}catch(e){return e.code}};
const c=(h,p)=>new Promise(ok=>{const s=net.connect({host:h,port:p,timeout:3000},()=>{s.destroy();ok("connected")});s.on("error",e=>ok(e.code));s.on("timeout",()=>{s.destroy();ok("timeout")});});
r.uid=process.getuid();r.cap=(fs.readFileSync("/proc/self/status","utf8").match(/CapEff:\\s*(\\w+)/)||[])[1];
r.ws=w("/workspace/t");r.roRead=rd("/grants/1/r.txt");r.roWrite=w("/grants/1/t");r.pkg=w("/agentbox/t");r.cfg=w("/agent-config/t");r.relayOut=w("/relay-out/t");
r.ssh=rd("/workspace/escape-ssh/id_ed25519");r.users=fs.existsSync("/Users");r.sock=["/var/run/docker.sock","/run/container","/var/run/container"].some(p=>fs.existsSync(p));
r.env=Object.keys(process.env).filter(k=>/TOKEN|KEY|SECRET|SSH|AWS|GH_/i.test(k));r.dns=await dns.lookup("example.com").then(()=>"resolved",e=>e.code);
r.net=await c("1.1.1.1",443);r.hostOllama=await c("192.168.64.1",11434);console.log("PROBE"+JSON.stringify(r));`;

test("a real VM keeps AgentBox's boundaries",{skip:!has||!tag?"needs Apple Container and the runner image (run agentbox once)":false,timeout:180000},()=>{
  const P=mkdtempSync(join(spawnSync("getconf",["DARWIN_USER_TEMP_DIR"],{encoding:"utf8"}).stdout.trim(),"ab-e2e-"));
  const work=join(P,"my project ü"),ref=join(P,"ref docs"),s=join(P,"stage");
  for(const d of [work,ref,...["in","out","trace","cfg","sess"].map(x=>join(s,x))])mkdirSync(d,{recursive:true});
  writeFileSync(join(ref,"r.txt"),"ref");writeFileSync(join(work,"probe.mjs"),PROBE);symlinkSync(join(homedir(),".ssh"),join(work,"escape-ssh"));
  const a=containerArgs({name:"ab-e2e-"+Date.now(),image:tag,work,paths:[{path:ref,access:"ro"}],pkg:PKG,project:join(s,"sess"),requestDir:join(s,"in"),
    responseDir:join(s,"out"),traceDir:join(s,"trace"),configDir:join(s,"cfg"),env:{HOME:"/tmp/agent-home"},uid:process.getuid(),gid:process.getgid(),args:[]});
  const i=a.indexOf("--entrypoint");a.splice(i,a.length-i,"--entrypoint","node",a[i+2],"/workspace/probe.mjs");
  const out=spawnSync("container",a,{encoding:"utf8",timeout:150000,env:{...process.env,GH_TOKEN:"host-secret"}});
  const r=JSON.parse((out.stdout.match(/PROBE(.*)/)||[])[1]??"null");
  assert.ok(r,"probe ran: "+out.stdout+out.stderr);
  assert.notEqual(r.uid,0);assert.equal(r.cap,"0000000000000000");
  assert.equal(r.ws,"writable");assert.equal(r.roRead,"read:ref");
  for(const k of ["roWrite","pkg","cfg","relayOut"])assert.equal(r[k],"EROFS",k);
  assert.equal(r.ssh,"ENOENT");assert.equal(r.users,false);assert.equal(r.sock,false);assert.deepEqual(r.env,[]);
  assert.notEqual(r.dns,"resolved");assert.notEqual(r.net,"connected");assert.notEqual(r.hostOllama,"connected");
});
