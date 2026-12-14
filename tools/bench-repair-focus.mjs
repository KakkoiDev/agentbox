// Local-only A/B diagnostic: proposals are applied to strings for syntax checking, never to the project.
import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,relative} from 'node:path';
import {spawnSync} from 'node:child_process';
const [trace,workspace,file,lineArg]=process.argv.slice(2),line=Number(lineArg);
if(!trace||!workspace||!file||!Number.isSafeInteger(line)||line<1)throw Error('Usage: node tools/bench-repair-focus.mjs trace.jsonl workspace file line');
const work=resolve(workspace),target=resolve(work,file);if(!target.startsWith(work+'/'))throw Error('File must belong to the workspace');
const source=readFileSync(target,'utf8'),lines=source.split('\n'),start=Math.max(0,line-5),excerpt=lines.slice(start,line+4).join('\n');
const events=readFileSync(trace,'utf8').trim().split('\n').map(l=>JSON.parse(l)),request=events.filter(e=>e.event==='provider_request').at(-1)?.content;
if(!request)throw Error('No provider request');
const root=mkdtempSync(join(tmpdir(),'agentbox-repair-focus-')),reports=[];
for(const focused of process.argv.includes("--narrow")?[true]:[false,true]){
 const payload=structuredClone(request);payload.stream=false;delete payload.stream_options;payload.seed=42;
 const key=payload.max_completion_tokens!==undefined?'max_completion_tokens':'max_tokens';payload[key]=Math.min(payload[key]??2048,2048);
 if(focused){
  if(process.argv.includes('--narrow'))payload.tools=payload.tools.filter(t=>['edit','write'].includes(t.function?.name)).map(t=>({...t,function:{...t.function,parameters:{...t.function.parameters,properties:{...t.function.parameters.properties,path:{type:'string',enum:[file]}}}}}));
  const next=`Fix ${file}:${line} now: SyntaxError: expected ':'. Use edit with this project-relative path for the smallest source repair, then run task_check. Do not inspect installed libraries or rewrite the test suite for this diagnostic.\nCurrent source starting at line ${start+1}:\n${excerpt}`;
  for(const m of payload.messages)if(['system','developer'].includes(m.role)&&typeof m.content==='string'&&m.content.includes('\nNEXT: ')){m.content=m.content.replace(/\nNEXT: [^\n]*/, '\nNEXT: '+next);if(process.argv.includes('--narrow'))m.content=m.content.replace(/<tools>[\s\S]*?<\/tools>/,'<tools>\nAvailable now: edit, write. Follow their current schemas.\n</tools>').replace(/Tools available for this request:[^\n]*/,'Tools available for this request: edit, write.');}
 }
 const label=focused?'focused':'baseline';writeFileSync(join(root,label+'-request.json'),JSON.stringify(payload),{mode:0o600});
 const began=Date.now(),response=await fetch('http://127.0.0.1:11434/v1/chat/completions',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(90000)}),text=await response.text();
 writeFileSync(join(root,label+'-response.json'),text,{mode:0o600});const result=JSON.parse(text),calls=result.choices?.[0]?.message?.tool_calls??[];
 let repaired=false;
 for(const call of calls){
  let args;try{args=JSON.parse(call.function.arguments);}catch{continue;}
  if(call.function.name!=='edit'||typeof args.path!=='string'||relative(work,resolve(work,args.path))!==relative(work,target))continue;
  let candidate=source,valid=true;for(const edit of args.edits??[args]){if(typeof edit.oldText!=='string'||typeof edit.newText!=='string'||!candidate.includes(edit.oldText)){valid=false;break;}candidate=candidate.replace(edit.oldText,edit.newText);}
  if(valid&&candidate!==source&&spawnSync('python3',['-c','import ast,sys;ast.parse(sys.stdin.read())'],{input:candidate}).status===0)repaired=true;
 }
 const report={focused,narrow:process.argv.includes('--narrow'),http_status:response.status,elapsed_ms:Date.now()-began,finish_reason:result.choices?.[0]?.finish_reason,usage:result.usage,tools:calls.map(c=>c.function?.name),repaired,tools_executed:false};reports.push(report);console.log(JSON.stringify({root,...report}));
}
writeFileSync(join(root,'report.json'),JSON.stringify(reports,null,2),{mode:0o600});

process.exitCode=reports.some(r=>r.focused&&r.repaired)?0:1;
