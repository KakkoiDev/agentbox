import { spawnSync } from "node:child_process";

const HALF_HOUR = 30 * 60 * 1000;
export function sessionLimits({env = {}, args = [], tty = false, now = Date.now()} = {}) {
  const unattended = !tty || args.some(a => ["-p", "--print", "--mode"].includes(a) || a.startsWith("--mode="));
  let deadline = unattended ? now + HALF_HOUR : Infinity;
  if (env.AGENTBOX_DEADLINE !== undefined) {
    const seconds = Number(env.AGENTBOX_DEADLINE);
    if (!Number.isFinite(seconds) || seconds <= 0 || !Number.isSafeInteger(seconds * 1000)) throw Error("invalid agent deadline");
    deadline = seconds * 1000;
  }
  if (deadline <= now) throw Error("agent deadline expired");
  return {deadline, requestTimeoutMs: HALF_HOUR,
    maxRequests: unattended ? 120 : Infinity,
    maxTotalBytes: unattended ? 256 * 1024 * 1024 : Infinity};
}

// Node clamps delays above 2^31-1 to 1 ms. Recheck long deadlines in bounded steps.
export function scheduleDeadline(deadline, stop, {now = Date.now, set = setTimeout, clear = clearTimeout} = {}) {
  let timer, cancelled = false;
  function tick() {
    if (cancelled || !Number.isFinite(deadline)) return;
    const remaining = deadline - now();
    if (remaining <= 0) { stop(); return; }
    timer = set(tick, Math.min(remaining, 2147483647));
  }
  tick();
  return () => { cancelled = true; clear(timer); };
}

export function cleanupContainer(name, run = spawnSync) {
  run("container", ["stop", name], {stdio: "ignore", timeout: 10000});
  const removed = run("container", ["delete", "--force", name], {stdio: "ignore", timeout: 10000});
  if (removed.status === 0) return true;
  // --rm may have removed it already. Only a successful, valid inventory proves absence.
  const inventory = run("container", ["list", "--all", "--format", "json"], {encoding: "utf8", timeout: 10000});
  if (inventory.status !== 0) return false;
  try {
    const rows = JSON.parse(inventory.stdout);
    return Array.isArray(rows) && rows.every(row => row && typeof row.id === "string" && row.id !== name);
  } catch { return false; }
}
