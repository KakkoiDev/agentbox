import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {openTmuxTaskView} from "../lib/delegation-tmux.mjs";
import {tempDir} from "./temp-dir.mjs";
test("tmux task views use a background window in the resolved session and close only their window",()=>{
  const folder=tempDir("ab-task-view-"),calls=[];
  const run=(command,args)=>{assert.equal(command,"tmux");calls.push(args);return {status:0,stdout:args[0]==="display-message"?"$4\n":args[0]==="new-window"?"@27\n":""};};
  const view=openTmuxTaskView({folder,id:"abcdefghi",model:"ollama/model;$(bad)",seconds:30,pkg:"/package with spaces",session:"work",run});
  view.write(Buffer.from("child output\n"));assert.match(readFileSync(join(folder,"live.log"),"utf8"),/child output/);
  const create=calls.find(c=>c[0]==="new-window");assert.equal(create[create.indexOf("-t")+1],"$4:");
  assert.ok(create.includes("/package with spaces/lib/delegation-tmux-monitor.mjs"));assert.ok(create.includes("-d"));
  view.close();assert.deepEqual(calls.at(-1),["kill-window","-t","@27"]);
});
test("missing tmux or an invalid session cannot launch a task window",()=>{
  for(const result of [{status:1,stderr:"no session"},{status:0,stdout:"not-an-id"}])
    assert.throws(()=>openTmuxTaskView({run:()=>result}));
});
