import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,writeFileSync,realpathSync} from "node:fs";
import {execFileSync,spawnSync} from "node:child_process";
import {join} from "node:path";
import {tempDir} from "./temp-dir.mjs";
import {createBroker} from "../lib/github-broker.mjs";

test("real Git pushurl and pushInsteadOf cannot redirect the broker to a local destination",async()=>{
  const root=realpathSync(tempDir("ab-push-boundary-")),work=join(root,"work"),bin=join(root,"bin"),destination=join(root,"other.git");
  mkdirSync(work);mkdirSync(bin);
  const git=(...args)=>execFileSync("git",args,{cwd:work,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
  git("init","--bare",destination);git("init","-b","feature");
  git("config","user.name","Test");git("config","user.email","test@example.invalid");
  writeFileSync(join(work,"fixture"),"fixture");git("add",".");git("commit","-m","fixture");
  git("remote","add","origin","https://github.com/me/app.git");
  writeFileSync(join(bin,"gh"),`#!${process.execPath}\nconsole.log(JSON.stringify({defaultBranchRef:{name:'main'}}));\n`,{mode:0o700});
  const broker=createBroker({owner:"me",folders:[work],env:{...process.env,PATH:bin+":"+process.env.PATH},log:join(root,"audit.jsonl")});
  git("remote","set-url","--push","origin",destination);
  assert.match((await broker.handle({action:"push",cwd:work})).error,/push URL/);
  git("config","--unset-all","remote.origin.pushurl");
  git("config",`url.${destination}.pushInsteadOf`,"https://github.com/me/app.git");
  assert.match((await broker.handle({action:"push",cwd:work})).error,/push URL/);
  assert.notEqual(spawnSync("git",["--git-dir",destination,"rev-parse","--verify","refs/heads/feature"],{stdio:"ignore"}).status,0);
  const sub=join(work,"sub");mkdirSync(sub);
  const restricted=createBroker({owner:"me",folders:[sub],log:join(root,"restricted.jsonl")});
  assert.match((await restricted.handle({action:"push",cwd:sub})).error,/repository root/);
});
