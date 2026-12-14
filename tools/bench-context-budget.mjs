// Explicit local-only diagnostic. Replays a starved wire request without executing tools.
import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {recoverPayloadBudget} from '../lib/context-safety.mjs';
const trace=process.argv[2];
if(!trace)throw Error('Usage: node tools/bench-context-budget.mjs /path/to/pi-trace.jsonl');
const requests=readFileSync(trace,'utf8').trim().split('\n').map(l=>JSON.parse(l)).filter(e=>e.event==='provider_request'&&(e.content.max_tokens??e.content.max_completion_tokens)<512);
const request=requests.at(-1)?.content;if(!request)throw Error('Trace has no starved request');
const baseUrl='http://127.0.0.1:11434/v1';
const recovered=recoverPayloadBudget(request,{api:'openai-completions',baseUrl,contextWindow:32768,maxTokens:16384});
if(!recovered)throw Error('Final payload does not qualify for safe budget recovery');
const key=recovered.max_completion_tokens!==undefined?'max_completion_tokens':'max_tokens';
const root=mkdtempSync(join(tmpdir(),'agentbox-wire-budget-')),started=Date.now();
// Bound the diagnostic inference; production uses the computed ceiling.
const payload={...recovered,[key]:Math.min(2048,recovered[key]),stream:false};delete payload.stream_options;
writeFileSync(join(root,'request.json'),JSON.stringify(payload),{mode:0o600});
const response=await fetch(baseUrl+'/chat/completions',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(90000)});
const text=await response.text();writeFileSync(join(root,'response.json'),text,{mode:0o600});
let result;try{result=JSON.parse(text);}catch{}
const report={root,http_status:response.status,accepted:response.ok,original_limit:request[key],computed_limit:recovered[key],probe_limit:payload[key],elapsed_ms:Date.now()-started,finish_reason:result?.choices?.[0]?.finish_reason,usage:result?.usage,tool_calls:result?.choices?.[0]?.message?.tool_calls?.map(c=>c.function?.name),tools_executed:false};
writeFileSync(join(root,'report.json'),JSON.stringify(report,null,2),{mode:0o600});console.log(JSON.stringify(report));process.exitCode=response.ok?0:1;
