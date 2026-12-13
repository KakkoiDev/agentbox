// Reuse configured or local SearXNG first; the shared container survives agent sessions.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const NAME = "agentbox-searxng";
export const IMAGE = "docker.io/searxng/searxng:latest";
export const HOST_URL = "http://127.0.0.1:8888";

export function settingsYaml(secret) {
  return `# agentbox's private SearXNG: search for web_search, on this Mac only (written by agentbox).
use_default_settings: true
general:
  instance_name: agentbox-search
  enable_metrics: false
server:
  secret_key: "${secret}"
  limiter: false
  image_proxy: false
  public_instance: false
search:
  safe_search: 0
  formats: [html, json]
ui:
  query_in_title: false
`;
}

// container 1.7.1: [{configuration: {id}, status: {state, networks: [{ipv4Address}]}}]
const running = (ls) => { try { return JSON.parse(ls).filter((c) => c.status?.state === "running"); } catch { return []; } };

/** The address of the running SearXNG container in `container ls --format json`, or null. */
export function searxngAddress(ls) {
  const c = running(ls).find((x) => x.configuration?.id === NAME);
  return c?.status?.networks?.[0]?.ipv4Address?.split("/")[0] ?? null;
}

/** How many agentbox sessions (not SearXNG) are running. */
export const otherSessions = (ls) => running(ls).filter((x) => /^agentbox-/.test(x.configuration?.id ?? "") && x.configuration.id !== NAME).length;

const ls = () => spawnSync("container", ["ls", "--format", "json"], { encoding: "utf8" }).stdout ?? "[]";

export function searchUrl(value) {
 const u=new URL(value);if(!["http:","https:"].includes(u.protocol)||u.username||u.password||u.search||u.hash)throw Error("SearXNG URL must be an http(s) base without credentials/query/fragment");
 return u.href.replace(/\/$/,"");
}
export async function existingSearxng(url,{fetcher=fetch,vmUrl,backend="native"}={}) {
 const host=searchUrl(url);
 try {
  const r=await fetcher(host+"/config",{signal:AbortSignal.timeout(2500)});
  if(!r.ok||!Array.isArray((await r.json()).engines))return null;
 }catch{return null;}
 if(backend!=="native"&&/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::|\/)/.test(host)&&!vmUrl)return null;
 return {host,vm:vmUrl?searchUrl(vmUrl):host,managed:false};
}

/** Prefer an already available service. Shared SearXNG stays up across sessions. */
export async function ensureSearxng(dir,{preferred,vmUrl,backend="native"}={}) {
 for(const candidate of [...new Set([preferred,HOST_URL].filter(Boolean))]) {
  const ip=candidate===HOST_URL?searxngAddress(ls()):null;
  const found=await existingSearxng(candidate,{vmUrl:vmUrl||(ip?`http://${ip}:8080`:undefined),backend});
  if(found)return found;
 }
 let ip=searxngAddress(ls());
 if(!ip) {
  mkdirSync(dir,{recursive:true,mode:0o700});
  const settings=join(dir,"settings.yml");
  if(!existsSync(settings))try{writeFileSync(settings,settingsYaml(randomBytes(32).toString("hex")),{mode:0o600,flag:"wx"});}catch(e){if(e.code!=="EEXIST")throw e;}
  const r=spawnSync("container",["run","-d","--rm","--name",NAME,"-p","127.0.0.1:8888:8080","--mount",`type=bind,source=${dir},target=/etc/searxng`,"--memory","512M","--cpus","1",IMAGE],{encoding:"utf8"});
  if(r.status!==0&&!searxngAddress(ls()))throw Error(`could not start SearXNG: ${(r.stderr||r.stdout||"").trim().slice(-300)}`);
 }
 for(let i=0;i<40;i++) {
  ip=searxngAddress(ls());
  const found=await existingSearxng(HOST_URL,{vmUrl:ip?`http://${ip}:8080`:undefined,backend});
  if(found)return {...found,managed:true};
  await new Promise(r=>setTimeout(r,500));
 }
 throw Error("SearXNG did not answer in 20 s");
}

/** Explicit legacy maintenance helper; sessions no longer stop the shared service. */
export function stopSearxngIfIdle() {
 const now=ls();if(searxngAddress(now)&&otherSessions(now)===0)spawnSync("container",["stop",NAME],{encoding:"utf8"});
}
