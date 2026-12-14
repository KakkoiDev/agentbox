import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,readFileSync,existsSync,statSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {tempDir} from './temp-dir.mjs';
const script=resolve('bin/agentbox-supervisor.py');
function fixture(){
 const root=tempDir('ab-supervisor-'),repo=join(root,'repo'),state=join(root,'state'),fake=join(root,'codex');mkdirSync(join(repo,'docs'),{recursive:true});writeFileSync(join(repo,'docs/supervisor-prompt.md'),'Monitor only this fixture.');
 writeFileSync(fake,`#!/usr/bin/python3\nimport os,sys,time\nfrom pathlib import Path\np=Path(sys.argv[sys.argv.index('--output-last-message')+1]);p.write_text(sys.stdin.read());Path(os.environ['SUPERVISOR_STARTED']).write_text('started');time.sleep(float(os.environ.get('SUPERVISOR_SLEEP','0')));print('{"type":"fixture_complete"}')\n`,{mode:0o700});
 const args=[script,'--repo',repo,'--state',state,'--codex',fake];const env={...process.env,SUPERVISOR_STARTED:join(root,'started')};return {root,repo,state,args,env};
}
test('supervisor retains private, separate report/event logs and records successful completion',()=>{
 const f=fixture(),r=spawnSync('python3',f.args,{env:f.env,encoding:'utf8'});assert.equal(r.status,0,r.stderr);
 const result=JSON.parse(readFileSync(join(f.state,'last-run.json'),'utf8'));assert.equal(result.status,'completed');assert.equal(readFileSync(join(result.run_dir,'report.md'),'utf8'),'Monitor only this fixture.');assert.match(readFileSync(join(result.run_dir,'events.jsonl'),'utf8'),/fixture_complete/);assert.equal(statSync(join(result.run_dir,'report.md')).mode&0o077,0);
});
test('supervisor time limit ends an unattended check and records the timeout',()=>{
 const f=fixture(),r=spawnSync('python3',[...f.args,'--timeout','1'],{env:{...f.env,SUPERVISOR_SLEEP:'30'},encoding:'utf8',timeout:5000});assert.equal(r.status,1,r.stderr);assert.equal(JSON.parse(readFileSync(join(f.state,'last-run.json'),'utf8')).status,'timed_out');
});
test('overlapping scheduled checks skip rather than launching concurrent repairs',async()=>{
 const f=fixture(),first=spawn('python3',f.args,{env:{...f.env,SUPERVISOR_SLEEP:'2'},stdio:'ignore'});const done=once(first,'exit');
 for(let i=0;i<200&&!existsSync(f.env.SUPERVISOR_STARTED);i++)await new Promise(r=>setTimeout(r,10));
 assert.ok(existsSync(f.env.SUPERVISOR_STARTED));const second=spawnSync('python3',f.args,{env:f.env,encoding:'utf8'});assert.equal(second.status,0,second.stderr);assert.match(second.stdout,/already running/);assert.deepEqual(await done,[0,null]);
});
