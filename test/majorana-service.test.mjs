import {test} from "node:test";
import assert from "node:assert/strict";
import {writeFileSync,chmodSync,existsSync} from "node:fs";
import {createServer} from "node:net";
import {join} from "node:path";
import {ensureMajorana} from "../lib/majorana-service.mjs";
import {tempDir} from "./temp-dir.mjs";

test("plain startup shares one server across concurrent sessions and reuses it",async()=>{
  const probe=createServer();await new Promise(r=>probe.listen(0,"127.0.0.1",r));const port=probe.address().port;
  await new Promise(r=>probe.close(r));
  const state=tempDir("majorana-service-"),server=join(state,"server");
  writeFileSync(server,`#!${process.execPath}\nimport {createServer} from 'node:http';\ncreateServer((q,r)=>{r.setHeader('Content-Type','application/json');r.end(JSON.stringify({data:[{id:'majorana-1-fast'}]}));}).listen(${port},'127.0.0.1');\n`);
  chmodSync(server,0o700);
  for(const name of ["model","draft"])writeFileSync(join(state,name),"fixture");
  writeFileSync(join(state,"majorana.json"),JSON.stringify({server,model:join(state,"model"),draft:join(state,"draft"),port,parallel:2,context:4096}));
  let pid;
  try {
    const results=await Promise.all([ensureMajorana(state,{timeoutMs:5000,output:()=>{}}),ensureMajorana(state,{timeoutMs:5000,output:()=>{}})]);
    assert.equal(results.filter(r=>r.started).length,1);pid=results.find(r=>r.started).pid;
    assert.deepEqual(await ensureMajorana(state),{started:false});
    assert.equal(existsSync(join(state,"majorana-start.lock")),false);
  }finally{if(pid)process.kill(pid,"SIGTERM");}
});
