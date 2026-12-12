import {test} from "node:test";
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {mkdirSync,writeFileSync,realpathSync} from "node:fs";
import {join} from "node:path";
import {tempDir} from "./temp-dir.mjs";

test("native sandbox permits a disposable workspace but not sibling temp files",{skip:process.platform!=="darwin"},async()=>{
  const {sessionProfile}=await import("../lib/sandbox.mjs");
  const root=tempDir("ab-sandbox-temp-"), work=join(root,"workspace"), state=join(root,"state"), tmp=join(root,"own-temp"),ro=join(root,"readonly");
  for(const p of [work,state,tmp,ro])mkdirSync(p);
  writeFileSync(join(work,"input"),"allowed");writeFileSync(join(root,"other"),"denied");
  writeFileSync(join(ro,"input"),"read only");
  const path=join(root,"profile.sb");
  writeFileSync(path,sessionProfile({home:process.env.HOME,work,state,tmp,paths:[{path:ro,access:"ro"}]}));
  assert.equal(execFileSync("sandbox-exec",["-f",path,process.execPath,"-e","console.log(process.cwd())"],{cwd:work,encoding:"utf8"}).trim(),realpathSync(work));
  assert.equal(execFileSync("sandbox-exec",["-f",path,"/bin/cat",join(work,"input")],{encoding:"utf8"}),"allowed");
  assert.equal(execFileSync("sandbox-exec",["-f",path,"/bin/cat",join(ro,"input")],{encoding:"utf8"}),"read only");
  assert.notEqual(spawnSync("sandbox-exec",["-f",path,"/bin/cat",join(root,"other")]).status,0);
  assert.notEqual(spawnSync("sandbox-exec",["-f",path,"/usr/bin/touch",join(ro,"output")]).status,0);
});
