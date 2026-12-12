import {test} from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {writeFileSync,readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {join} from "node:path";
import {CODING_HANDOFF,installCodingHandoff,defaultCodingHandoff} from "../extensions/coding-handoff/handoff.mjs";
import {tempDir} from "./temp-dir.mjs";

test("handoff reaches the model while preserving existing prompt and phase restrictions",()=>{
  let hook;
  installCodingHandoff({on:(name,fn)=>{assert.equal(name,"before_agent_start");hook=fn;}});
  const base="Existing project rules. Review only; do not change files.";
  const result=hook({systemPrompt:base});
  assert.ok(result.systemPrompt.startsWith(base+"\n\n"));
  for(const rule of ["acceptance rules","cache hits","historical receipt","identity separate from evidence",
    "empty filtered evidence","next update after prior success","available to the checking repository",
    "standard test runner","executed test count","local versus live verification",
    "reject known-bad outputs","complete response and protocol","result ingestion"]) {
    assert.ok(result.systemPrompt.includes(rule),rule);
  }
  assert.match(result.systemPrompt,/current phase's file\/tool restrictions/);
  assert.equal(hook({systemPrompt:result.systemPrompt}),undefined,"do not duplicate an existing handoff");
  assert.equal(hook({}),undefined);
});

test("default handoff selection is enabled, optional and deduplicated",()=>{
  const selected=defaultCodingHandoff("/fixture",[],{});
  assert.deepEqual(selected.map(e=>e.part),["coding-handoff"]);
  assert.equal(selected[0].path,join("/fixture","extensions/coding-handoff/index.ts"));
  assert.deepEqual(defaultCodingHandoff("/fixture",[],{AGENTBOX_CODING_HANDOFF:"0"}),[]);
  assert.deepEqual(defaultCodingHandoff("/fixture",["coding-handoff"],{}),[]);
});

let runtimeAvailable=true;
try { import.meta.resolve("@kakkoidev/ai-core/harness"); }
catch(error) {
  if(error.code!=="ERR_MODULE_NOT_FOUND") throw error;
  runtimeAvailable=false;
}
test("CLI selects the handoff for a default local model even without coding-boost",
  {skip:runtimeAvailable ? false : "installed CLI integration requires private ai-core runtime"},()=>{
  const root=tempDir("ab-handoff-"),config=join(root,"config.json");
  writeFileSync(config,"{}");
  const cli=fileURLToPath(new URL("../bin/agentbox.mjs",import.meta.url));
  function parts(extraEnv={}) {
    const output=execFileSync(process.execPath,[cli,"harness","-m","ollama/flint-1.1:40b-ud-q3_k_xl","--json"],{
      encoding:"utf8",env:{...process.env,AGENTBOX_CONFIG:config,AGENTBOX_CODING_HANDOFF:"1",...extraEnv}});
    return JSON.parse(output).extensions;
  }
  const defaults=parts();
  assert.equal(defaults.filter(e=>e.part==="coding-handoff").length,1);
  assert.ok(defaults.find(e=>e.part==="coding-handoff").path.endsWith("extensions/coding-handoff/index.ts"));
  assert.ok(!defaults.some(e=>e.part==="coding-boost"));
  assert.ok(!parts({AGENTBOX_CODING_HANDOFF:"0"}).some(e=>e.part==="coding-handoff"));
  writeFileSync(config,JSON.stringify({extensions:["coding-handoff"]}));
  assert.equal(parts().filter(e=>e.part==="coding-handoff").length,1);
});

test("direct build runner also hands the guidance extension to each Pi process",()=>{
  const root=tempDir("ab-handoff-build-"),script=join(root,"fake-pi.mjs"),calls=join(root,"calls.jsonl");
  writeFileSync(script,`import {appendFileSync} from 'node:fs';
appendFileSync(process.env.HANDOFF_TEST_CALLS,JSON.stringify(process.argv.slice(2))+'\\n');
console.log(JSON.stringify({type:'message_end',message:{role:'assistant',content:[{type:'text',text:'fixture: no plan written'}]}}));\n`);
  const runner=fileURLToPath(new URL("../lib/build-main.mjs",import.meta.url));
  for(const setting of ["1","0"]) {
    writeFileSync(calls,"");
    execFileSync(process.execPath,[runner,"--",process.execPath,script],{cwd:root,encoding:"utf8",env:{
      ...process.env,HANDOFF_TEST_CALLS:calls,AGENTBOX_BUILD_REQUEST:"handoff fixture "+setting,
      AGENTBOX_CODING_HANDOFF:setting,AGENTBOX_TRACE:"off",AGENTBOX_DEADLINE:"",
      AGENTBOX_BUILD_OPTS:JSON.stringify({explore:false,reuse:false,reviews:0,tries:1,finalReview:false})}});
    const invocations=readFileSync(calls,"utf8").trim().split("\n").map(JSON.parse);
    assert.ok(invocations.length>0);
    for(const args of invocations) {
      assert.equal(args.some(arg=>arg.endsWith("extensions/coding-handoff/index.ts")),setting!=="0");
    }
  }
});
