// agentbox's private SearXNG (owner, 2026-12-10: "local SearXNG" for web_search; keep the Mac lean). A meta-search
// server in its own Apple container, started when a session with the web tools goes online and stopped when the last
// agentbox session ends. Queries go from it to the search engines (DuckDuckGo, Google, ...) with no account or key;
// nothing is logged (metrics off). Sessions in the VM reach it at its container address, native ones at 127.0.0.1:8888.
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

/** Start SearXNG if it is not running; its address for the VM ({vm, host}), or throws with the reason. */
export async function ensureSearxng(dir) {
  let ip = searxngAddress(ls());
  if (!ip) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const settings = join(dir, "settings.yml");
    if (!existsSync(settings)) writeFileSync(settings, settingsYaml(randomBytes(32).toString("hex")), { mode: 0o600 });
    const r = spawnSync("container", ["run", "-d", "--rm", "--name", NAME, "-p", "127.0.0.1:8888:8080",
      "--mount", `type=bind,source=${dir},target=/etc/searxng`, "--memory", "512M", "--cpus", "1", IMAGE], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`could not start SearXNG: ${(r.stderr || r.stdout || "").trim().slice(-300)}`);
  }
  for (let i = 0; i < 40; i++) {   // first start: about 5 s
    ip = searxngAddress(ls());
    try { if ((await fetch(`${HOST_URL}/healthz`, { signal: AbortSignal.timeout(2000) })).ok && ip) return { vm: `http://${ip}:8080`, host: HOST_URL }; } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("SearXNG did not answer in 20 s");
}

/** Stop SearXNG when no other agentbox session is running (keep the Mac lean). */
export function stopSearxngIfIdle() {
  const now = ls();
  if (searxngAddress(now) && otherSessions(now) === 0) spawnSync("container", ["stop", NAME], { encoding: "utf8" });
}
