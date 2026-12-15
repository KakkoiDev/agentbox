// Isolated live-model regression. Never uses or resets an existing workflow.
// Usage: node tools/bench-continuation-repair.mjs /absolute/python [model-id]
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,cpSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,basename} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createWorkflow} from '../lib/workflow.mjs';
import {serveDelegation} from '../lib/delegation.mjs';
import {runProcess} from '../lib/workflow-git.mjs';
let python=process.argv[2];const sourcePython=python,model=process.argv[3]??'flint-1.1:40b-ud-q3_k_xl-agentbox-c32k';
if(!python?.startsWith('/'))throw Error('Supply an absolute Python executable with Textual installed');
const root=mkdtempSync(join(tmpdir(),'agentbox-live-continuation-')),work=join(root,'work'),agent=join(root,'pi');
mkdirSync(work);mkdirSync(agent);console.log('Artifacts: '+root);
const libraries=spawnSync(sourcePython,['-c','import textual, rich, json, sys; from pathlib import Path; print(json.dumps({"version":f"{sys.version_info.major}.{sys.version_info.minor}","sources":[str(Path(m.__file__).parent) for m in (textual, rich)]}))'],{encoding:'utf8'});
if(libraries.status!==0)throw Error(libraries.stderr);
const libraryInfo=JSON.parse(libraries.stdout),venv=join(work,'.venv');
const created=spawnSync(sourcePython,['-m','venv','--system-site-packages',venv],{encoding:'utf8'});
if(created.status!==0)throw Error(created.stderr);
python=join(venv,'bin/python');
const dependencyPath=join(venv,'lib/python'+libraryInfo.version+'/site-packages');
for(const source of libraryInfo.sources)cpSync(source,join(dependencyPath,basename(source)),{recursive:true,filter:p=>!p.split('/').includes('__pycache__')});
// Reuse auxiliary installed dependencies, while Textual/Rich and their trace
// paths belong to this fixture. No outside interpreter path in the model task.
writeFileSync(join(dependencyPath,'fixture-dependencies.pth'),resolve(libraryInfo.sources[0],'..')+'\n');
const events=[],stateFile=join(root,'workflow.json');let checks=0;
const manager=createWorkflow({work,stateFile,requireRoadmap:true,onEvent:(kind,data)=>events.push({kind,data}),runCheck:(argv,signal)=>{checks++;return runProcess(argv[0],argv.slice(1),work,{signal,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',PYTHONPATH:dependencyPath}});}});
writeFileSync(join(work,'screen.py'),'from textual.app import App\nclass MainApp(App):\n    pass\n');
const tests='import unittest\nfrom screen import MainApp\nclass Behavior(unittest.TestCase):\n def test_title(self): self.assertEqual(MainApp().title, "Nav")\n';
writeFileSync(join(work,'test_screen.py'),tests);
await manager.run({action:'roadmap',intent:'Construct MainApp normally with its displayed title Nav',items:['Construct the app with title Nav']});
await manager.run({action:'prepare',intent:'Construct MainApp normally with its displayed title Nav',tasks:[{title:'Construct the app with title Nav',kind:'code',files:['screen.py','test_screen.py'],test_files:['test_screen.py'],done_when:'MainApp constructs without recursion and app.title is the string Nav. Preserve the behavior test.',checks:[{argv:[python,'-m','unittest','test_screen']}]}]});
writeFileSync(join(work,'test_screen.py'),tests+'\n');await manager.run({action:'red'});
writeFileSync(join(work,'screen.py'),'from textual.app import App\nclass MainApp(App):\n    def title(self):\n        return "Nav"\n');
try{await manager.run({action:'verify'});throw Error('Expected initial Textual failure');}catch(e){if(!/Verification failed/.test(e.message))throw e;}
for(let i=0;i<8;i++)await manager.run({action:'progress',discovery:true});
await manager.run({action:'task_context'});await manager.run({action:'task_context'});
const baseline=JSON.parse(readFileSync(stateFile)).tasks[0].baseline;
const extension=join(root,'extension.ts');
writeFileSync(extension,`import {writeFileSync} from 'node:fs';
import planning from ${JSON.stringify(resolve('extensions/planning/index.ts'))};
import {installKeepGoing,options} from ${JSON.stringify(resolve('extensions/pi-core/keep-going/keep-going.mjs'))};
export default function(pi){
 let count=0;
 pi.on('before_provider_request',e=>({...e.payload,messages:e.payload.messages.map(m=>['system','developer'].includes(m.role)&&typeof m.content==='string'?{...m,content:m.content.split('\\n\\n## Project planning')[0]}:m)}));
 planning(pi);installKeepGoing(pi,options({PI_KEEP_GOING_TURN_SECONDS:'60'}));
 pi.on('before_provider_request',e=>{writeFileSync(${JSON.stringify(root)}+'/request-'+(++count)+'.json',JSON.stringify(e.payload));});
}`);
writeFileSync(join(agent,'settings.json'),JSON.stringify({retry:{enabled:false}}));
writeFileSync(join(agent,'models.json'),JSON.stringify({providers:{live:{baseUrl:'http://127.0.0.1:11434/v1',api:'openai-completions',apiKey:'ollama',models:[{id:model,name:'Live Flint',reasoning:true,input:['text'],contextWindow:32768,maxTokens:4096,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}}]}}}));
const thinking=process.env.AGENTBOX_LIVE_THINKING??'high',timeout=Number(process.env.AGENTBOX_LIVE_TIMEOUT_MS??240000);
if(!Number.isFinite(timeout)||timeout<1000||timeout>600000)throw Error('Live timeout must be 1000..600000 milliseconds');
const broker=await serveDelegation(manager,join(root,'plan.sock'));
try{
 const result=await runProcess('pi',['--model','live/'+model,'--thinking',thinking,'-e',extension,'-p','continue'],work,{timeout,env:{...process.env,PI_CODING_AGENT_DIR:agent,AGENTBOX_PLAN_SOCKET:broker.socket,AGENTBOX_CHECKPOINT_WORKERS:'1'}});
 writeFileSync(join(root,'output.log'),result.out+result.err);
 const saved=JSON.parse(readFileSync(stateFile));
 const summary={model,thinking,timeout,exit:result.code,active:manager.status().active,checks,baselinePreserved:JSON.stringify(saved.tasks[0].baseline)===JSON.stringify(baseline),testsPreserved:readFileSync(join(work,'test_screen.py'),'utf8')===tests+'\n',source:readFileSync(join(work,'screen.py'),'utf8'),events};
 writeFileSync(join(root,'result.json'),JSON.stringify(summary,null,2));
 console.log(JSON.stringify({...summary,events:undefined}));
 if(result.code!==0||summary.active!==null||!summary.testsPreserved||!summary.baselinePreserved)process.exitCode=1;
}finally{await broker.close();}
