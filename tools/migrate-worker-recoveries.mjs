// One-time repair of v1 mixed counters, from complete retained host trace receipts.
// Default is a dry run. This never changes project files, task specs or baselines.
import {readFileSync,writeFileSync,copyFileSync,renameSync} from 'node:fs';
import {migrateWorkerRecoveries} from '../lib/worker-recovery.mjs';
const args=process.argv.slice(2),apply=args.includes('--apply'),paths=args.filter(a=>a!=='--apply');
if(paths.length<2)throw Error('Usage: node tools/migrate-worker-recoveries.mjs STATE_FILE LAUNCHER_TRACE... [--apply]');
const [path,...traces]=paths,before=readFileSync(path),state=JSON.parse(before);
if(!Array.isArray(state.tasks)||!state.workerRecoveries)throw Error('Not a workflow with recovery receipts');
const events=traces.flatMap(p=>readFileSync(p,'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l))).filter(e=>e.event==='workflow_worker_checkpoint').map(e=>e.content);
const keys=migrateWorkerRecoveries(state,events);
const report=keys.map(key=>({key,old:state.workerRecoveries[key].legacy.attempts,failures:state.workerRecoveries[key].attempts,checkpoints:state.workerRecoveries[key].checkpoints}));
let backup;
if(apply&&keys.length){
 if(!readFileSync(path).equals(before))throw Error('State changed during migration; stop the worker before applying');
 backup=path+'.before-recovery-v2-'+Date.now()+'.json';copyFileSync(path,backup);
 const tmp=path+'.recovery-v2.tmp';writeFileSync(tmp,JSON.stringify(state),{flag:'wx',mode:0o600});renameSync(tmp,path);
}
console.log(JSON.stringify({applied:apply&&keys.length>0,backup,report}));
