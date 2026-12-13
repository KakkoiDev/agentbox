import {test} from "node:test";
import assert from "node:assert/strict";
import {existingSearxng,searchUrl} from "../lib/searxng.mjs";
test("existing SearXNG is preferred and its VM address is explicit",async()=>{
 const calls=[],fetcher=async url=>{calls.push(url);return {ok:true,json:async()=>({engines:[]})};};
 assert.deepEqual(await existingSearxng("http://127.0.0.1:8888/",{fetcher}),{host:"http://127.0.0.1:8888",vm:"http://127.0.0.1:8888",managed:false});
 assert.equal(calls[0],"http://127.0.0.1:8888/config");assert.equal(await existingSearxng("http://localhost:8888",{fetcher,backend:"apple-container"}),null);
 assert.equal((await existingSearxng("http://localhost:8888",{fetcher,backend:"apple-container",vmUrl:"http://192.168.64.12:8080"})).vm,"http://192.168.64.12:8080");
});
test("an unrelated service is not accepted as SearXNG; credentials are not allowed in its URL",async()=>{
 assert.equal(await existingSearxng("http://localhost:8888",{fetcher:async()=>({ok:true,json:async()=>({hello:"world"})})}),null);
 for(const url of ["file:///tmp","http://user:secret@localhost:8888","http://localhost:8888/?key=secret"])assert.throws(()=>searchUrl(url));
});
