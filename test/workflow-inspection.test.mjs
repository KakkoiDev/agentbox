import {test} from 'node:test';import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';import {join} from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {tempDir} from './temp-dir.mjs';
import {createWorkflow} from '../lib/workflow.mjs';
test('workflow inspection is bounded, cancellable and does not create or advance a task',async()=>{
 const work=tempDir('ab-inspect-rpc-');let received;
 const manager=createWorkflow({work,stateFile:join(work,'host.json'),runInspect:async(command,signal,seconds)=>{received={command,signal,seconds};return {code:0,out:'x'.repeat(40000),err:''};}});
 const result=await manager.run({action:'inspect',command:'git status',timeout:999});assert.equal(received.seconds,120);assert.equal(result.out.length,32000);assert.equal(result.truncated,true);assert.equal(manager.status().active,null);assert.equal(manager.status().tasks.length,0);
 const abort=new AbortController();abort.abort();await assert.rejects(manager.run({action:'inspect',command:'echo hi'},abort.signal),/cancelled/);await manager.close();
});
test('actual inspection permits git/diff/import probes while denying project writes and shell escapes',{skip:process.platform!=='darwin'},async()=>{
 const {inspectionProfile}=await import('../lib/workflow-inspection.mjs');
 const root=tempDir('ab-inspect-os-'),work=join(root,'project'),tmp=join(root,'tmp'),grant=join(root,'grant');for(const p of [work,tmp,grant])mkdirSync(p);
 writeFileSync(join(work,'input'),'original');writeFileSync(join(grant,'input'),'granted');
 const profile=join(root,'profile.sb');writeFileSync(profile,inspectionProfile({home:process.env.HOME,work,tmp,paths:[{path:grant,access:'rw'}]}));
 const shell=command=>spawnSync('sandbox-exec',['-f',profile,'/bin/bash','-c',command],{cwd:work,encoding:'utf8'});
 assert.equal(shell('git status --short; git log --oneline -3; git branch --show-current; diff input input; cat input').stdout.trim(),'original');
 assert.equal(shell(`${process.execPath} -e "console.log(require('fs').readFileSync('input','utf8'))"`).stdout.trim(),'original');
 for(const command of ['echo replaced > input','touch new-file','git init',`${process.execPath} -e "require('fs').writeFileSync('input','changed')"`,`touch ${grant}/new-file`])assert.notEqual(shell(command).status,0,command);
 assert.equal(readFileSync(join(work,'input'),'utf8'),'original');assert.equal(shell(`echo cache > '${tmp}/cache'; cat '${tmp}/cache'`).stdout.trim(),'cache');
});
