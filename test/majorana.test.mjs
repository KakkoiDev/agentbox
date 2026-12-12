import {test} from "node:test";
import assert from "node:assert/strict";
import {chmodSync,mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {tempDir} from "./temp-dir.mjs";
import {majoranaArgs,setupMajorana,majoranaCmd} from "../lib/majorana.mjs";

function fixture() {
  const state=tempDir("ab-majorana-"), c={context:32768,parallel:2,port:18990};
  for(const name of ["server","model","draft"]) {
    c[name]=join(state,name+" with spaces");writeFileSync(c[name],"fixture");
  }
  chmodSync(c.server,0o700);
  return {state,c};
}
test("Majorana setup preserves other providers and registers the actual per-request context",()=>{
  const {state,c}=fixture();mkdirSync(join(state,"pi"));
  const path=join(state,"pi/models.json"), original={extra:true,providers:{other:{apiKey:"preserved"},majorana:{models:[{id:"other-model"}]}}};
  writeFileSync(path,JSON.stringify(original));
  setupMajorana(state,c);
  const actual=JSON.parse(readFileSync(path));
  assert.equal(actual.extra,true);assert.deepEqual(actual.providers.other,original.providers.other);
  assert.equal(actual.providers.majorana.models.length,2);
  const fast=actual.providers.majorana.models.find(m=>m.id==="majorana-1-fast");
  assert.equal(fast.contextWindow,32768);assert.equal(fast.reasoning,false);
  const args=majoranaArgs(c);
  assert.equal(args[args.indexOf("-c")+1],"65536");
  assert.equal(args[args.indexOf("--parallel")+1],"2");
  assert.equal(args[args.indexOf("--host")+1],"127.0.0.1");
  assert.equal(args[args.indexOf("-m")+1],c.model);
  setupMajorana(state,c);
  assert.equal(JSON.parse(readFileSync(path)).providers.majorana.models.length,2,"idempotent registration");
});
test("Majorana rejects missing files and invalid capacity before replacing configuration",()=>{
  const {state,c}=fixture();setupMajorana(state,c);
  const path=join(state,"majorana.json"), before=readFileSync(path,"utf8");
  for(const invalid of [{parallel:0},{parallel:3},{context:65536},{context:"8192oops"},{port:80},{model:join(state,"missing")}])
    assert.throws(()=>setupMajorana(state,{...c,...invalid}));
  assert.equal(readFileSync(path,"utf8"),before);
});
test("Majorana setup rejects unknown or incomplete options",async()=>{
  const {state}=fixture();
  for(const args of [["setup","--parallel"],["setup","--unknown","1"],["setup","--port","--context"],["serve","extra"]])
    await assert.rejects(majoranaCmd(args,{state,output:()=>{}}));
});
