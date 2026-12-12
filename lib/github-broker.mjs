// GitHub for a sandboxed agent, without giving it the token (owner, 2026-12-07: agents push and merge pull requests on
// the owner's personal GitHub account). The agentbox launcher (outside the sandbox) runs this broker for the session's
// lifetime on a unix socket in the session's temp folder; the github part (extensions/github) gives the model tools that
// ask it. The broker runs git and gh in the project folder with the person's own gh login, and only these actions:
//
//   status     the branch, its remote, ahead/behind, the PR for the branch and its checks
//   push       the current branch to origin (never the default branch, never forced)
//   pr_create  a PR from the current branch (base: the default branch unless given)
//   pr_checks  the checks of the branch's PR (or a PR number)
//   pr_merge   squash-merge a PR of LOGIN's repository: with merge "checks", only when every check passed; never with "never";
//              the merged PR's head branch is deleted (the only branch deletion there is)
//
// The rules, enforced here: origin must be github.com/LOGIN/<repo> (the personal account only); the folder must be the
// session's folder or a granted read-write one; no default-branch push, no force, no other git or gh command. Every
// action is appended to ~/.local/state/agentbox/github.jsonl (time, folder, repo, action, result).
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { createServer, createConnection } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const ACTIONS = ["status", "push", "pr_create", "pr_checks", "pr_merge"];
export const LOG = () => process.env.AGENTBOX_GITHUB_LOG || join(homedir(), ".local/state/agentbox/github.jsonl");

/** "OWNER/REPO" of a GitHub remote URL (ssh, https, ssh://), or null for anything else. */
export function repoOf(url) {
  const m = String(url ?? "").trim().match(/^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/(?:[^@/]+@)?github\.com\/)([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/);
  return m ? { owner: m[1], name: m[2], full: `${m[1]}/${m[2]}` } : null;
}

const inside = (p, d) => p === d || p.startsWith(d.endsWith("/") ? d : d + "/");
const real = (p) => { try { return realpathSync(p); } catch { return null; } };
const SAFE_REF = /^(?!-)(?!.*\.\.)[A-Za-z0-9._\/-]{1,200}$/;
class Refused extends Error {}
const refuse = (m) => { throw new Refused(m); };

/**
 * @param {object} o
 * @param {string} o.owner       the GitHub login whose repositories this session may push to and merge in
 * @param {"checks"|"never"} [o.merge]
 * @param {string[]} o.folders   the folders it may act in: the session's folder and the granted read-write ones
 * @param {object} [o.env]       the environment git and gh run with (PATH: the person's own git and gh)
 * @param {string} [o.log]       the audit log (jsonl)
 */
export function createBroker({ owner, merge = "never", folders, env = process.env, log = LOG(), trace = null }) {
  if (!owner || !/^[A-Za-z0-9-]{1,39}$/.test(owner)) throw new Error(`--github-owner: a GitHub login, not "${owner ?? ""}"`);
  if (!["checks", "never"].includes(merge)) throw new Error(`--github-merge: checks or never, not "${merge}"`);
  const allowed = folders.map(real).filter(Boolean);

  const run = (cmd, args, cwd) => {
    const r = spawnSync(cmd, args, { cwd, env: { ...env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" }, encoding: "utf8", timeout: 120000, maxBuffer: 16 << 20 });
    return { code: r.status ?? 1, out: (r.stdout || "").trim(), err: (r.stderr || (r.error ? String(r.error.message) : "")).trim() };
  };
  const ok = (r, what) => { if (r.code !== 0) refuse(`${what} failed: ${(r.err || r.out).split("\n").slice(-3).join(" ")}`); return r.out; };
  const git = (cwd, ...a) => run("git", a, cwd);
  const gh = (cwd, ...a) => run("gh", a, cwd);
  const json = (s, what) => { try { return JSON.parse(s); } catch { refuse(`${what}: unreadable answer from gh`); } };

  function context(cwd) {
    const dir = real(cwd || "");
    if (!dir || !allowed.some((d) => inside(dir, d))) refuse(`${cwd} is not this session's folder or a granted read-write folder`);
    const top = real(ok(git(dir, "rev-parse", "--show-toplevel"), "git rev-parse"));
    if (!top || !allowed.some((d) => inside(top, d))) refuse("repository root is outside this session's read-write folders");
    const url = ok(git(dir, "remote", "get-url", "origin"), "git remote get-url origin");
    const repo = repoOf(url);
    if (!repo) refuse(`origin (${url}) is not a GitHub repository`);
    if (repo.owner.toLowerCase() !== owner.toLowerCase()) refuse(`origin is ${repo.full}: only ${owner}'s own repositories (the personal account), not ${repo.owner}'s`);
    const branch = ok(git(dir, "rev-parse", "--abbrev-ref", "HEAD"), "git rev-parse");
    const def = json(ok(gh(dir, "repo", "view", repo.full, "--json", "defaultBranchRef"), "gh repo view"), "gh repo view").defaultBranchRef?.name;
    if (!def) refuse(`could not read ${repo.full}'s default branch`);
    return { dir: top, repo, branch, def };
  }

  const prFor = (c, ref) => {
    const r = gh(c.dir, "pr", "view", String(ref), "--repo", c.repo.full, "--json", "number,url,state,title,headRefName,headRefOid,baseRefName,isCrossRepository,headRepositoryOwner,mergeable,statusCheckRollup");
    return r.code === 0 ? json(r.out, "gh pr view") : null;
  };
  const checksOf = (c, n) => {
    const r = gh(c.dir, "pr", "checks", String(n), "--repo", c.repo.full, "--json", "name,state,bucket,link");
    if (r.code !== 0 && !r.out.startsWith("[")) return /no checks/i.test(r.err + r.out) ? [] : refuse(`gh pr checks failed: ${r.err || r.out}`);
    return json(r.out || "[]", "gh pr checks");
  };
  const summary = (checks) => {
    const by = (b) => checks.filter((x) => x.bucket === b).length;
    return { total: checks.length, passed: by("pass"), skipped: by("skipping"), failed: by("fail") + by("cancel"), pending: by("pending") };
  };

  const handlers = {
    status(c) {
      ok(git(c.dir, "fetch", "--quiet", "origin"), "git fetch");
      const up = git(c.dir, "rev-list", "--left-right", "--count", `origin/${c.branch}...HEAD`);
      const [behind, ahead] = up.code === 0 ? up.out.split(/\s+/).map(Number) : [null, null];
      const pr = c.branch === c.def ? null : prFor(c, c.branch);
      return { repo: c.repo.full, folder: c.dir, branch: c.branch, default_branch: c.def, on_origin: up.code === 0, ahead, behind,
        uncommitted: ok(git(c.dir, "status", "--porcelain"), "git status").split("\n").filter(Boolean).length,
        pr: pr && { number: pr.number, url: pr.url, state: pr.state, title: pr.title, checks: pr.state === "OPEN" ? summary(checksOf(c, pr.number)) : null } };
    },
    push(c) {
      if (c.branch === "HEAD") refuse("not on a branch (detached HEAD): create one first (git switch -c NAME)");
      if (c.branch === c.def) refuse(`${c.branch} is the default branch: work on another branch and open a pull request`);
      if (!SAFE_REF.test(c.branch)) refuse(`branch name ${c.branch} is not allowed`);
      const urls = ok(git(c.dir, "remote", "get-url", "--push", "--all", "origin"), "git push URL lookup").split("\n").filter(Boolean);
      if (urls.length !== 1 || repoOf(urls[0])?.full.toLowerCase() !== c.repo.full.toLowerCase())
        refuse("origin must have exactly one push URL for " + c.repo.full);
      ok(git(c.dir, "push", "--set-upstream", "origin", `refs/heads/${c.branch}:refs/heads/${c.branch}`), "git push");
      return { pushed: c.branch, repo: c.repo.full };
    },
    pr_create(c, p) {
      if (c.branch === c.def || c.branch === "HEAD") refuse(`a pull request needs a branch other than the default (${c.def})`);
      const base = p.base ? String(p.base) : c.def;
      if (!SAFE_REF.test(base)) refuse(`base ${base} is not allowed`);
      const title = String(p.title ?? "").trim();
      if (!title) refuse("a pull request needs a title");
      const url = ok(gh(c.dir, "pr", "create", "--repo", c.repo.full, "--head", c.branch, "--base", base, "--title", title, "--body", String(p.body ?? "")), "gh pr create");
      return { url: url.split("\n").pop(), head: c.branch, base };
    },
    pr_checks(c, p) {
      const pr = prFor(c, p.number ?? c.branch) ?? refuse(`no pull request for ${p.number ?? c.branch}`);
      const checks = checksOf(c, pr.number);
      return { number: pr.number, url: pr.url, state: pr.state, ...summary(checks), checks: checks.map((x) => ({ name: x.name, bucket: x.bucket, state: x.state })) };
    },
    pr_merge(c, p) {
      if (merge === "never") refuse("merging is off for this session (--github-merge never): ask the person to merge it");
      const pr = prFor(c, p.number ?? c.branch) ?? refuse(`no pull request for ${p.number ?? c.branch}`);
      if (pr.state !== "OPEN") refuse(`pull request #${pr.number} is ${pr.state}`);
      if (pr.isCrossRepository || (pr.headRepositoryOwner?.login ?? owner).toLowerCase() !== owner.toLowerCase())
        refuse(`pull request #${pr.number} comes from another repository: only ${owner}'s own branches are merged`);
      if (!/^[a-f0-9]{40}$/.test(pr.headRefOid ?? "")) refuse("pull request head commit is missing or invalid");
      if (!Array.isArray(pr.statusCheckRollup)) refuse("pull request check snapshot is missing");
      // Read checks and head identity in the same PR snapshot. A separate checks call
      // could return results for a newer head than the one being authorized.
      const s = summary(pr.statusCheckRollup.map(check => {
        let bucket = "fail";
        if (check?.__typename === "CheckRun") {
          if (["QUEUED", "IN_PROGRESS", "WAITING", "PENDING", "REQUESTED"].includes(check.status)) bucket = "pending";
          else if (check.status === "COMPLETED") bucket = ({SUCCESS:"pass",NEUTRAL:"skipping",SKIPPED:"skipping"})[check.conclusion] ?? "fail";
        } else if (check?.__typename === "StatusContext") {
          bucket = ({SUCCESS:"pass",PENDING:"pending",EXPECTED:"pending"})[check.state] ?? "fail";
        }
        return {bucket};
      }));
      // "only when checks pass" needs checks: a repository without CI is never merged by the agent (2026-12-07)
      if (!s.passed) refuse(`#${pr.number} has no passing check (${s.total} checks): with "merge only when checks pass" a PR needs CI that passed. Add a CI workflow, or leave the merge to the owner`);
      if (s.failed || s.pending || s.passed + s.skipped !== s.total) refuse(`not every check passed on #${pr.number} (${s.passed} passed, ${s.failed} failed, ${s.pending} pending of ${s.total}): wait (gh_pr_checks) or fix them`);
      ok(gh(c.dir, "pr", "merge", String(pr.number), "--repo", c.repo.full, "--squash", "--delete-branch", "--match-head-commit", pr.headRefOid), "gh pr merge");
      return { merged: pr.number, url: pr.url, deleted_branch: pr.headRefName, checks: s };
    },
  };

  const audit = (e) => {
    try { mkdirSync(dirname(log), { recursive: true }); appendFileSync(log, JSON.stringify({ time: new Date().toISOString(), ...e }) + "\n"); } catch {}
  };

  /** One request {action, cwd, ...params} -> {ok: true, result} | {ok: false, error}. Never throws. */
  async function handle(req) {
    const action = req?.action;
    const started = performance.now();
    trace?.record("broker_call", { action }, req, true);
    let c = null;
    try {
      if (!ACTIONS.includes(action)) refuse(`unknown action ${action}: ${ACTIONS.join(", ")}`);
      c = context(req.cwd);
      const result = handlers[action](c, req);
      audit({ folder: c.dir, repo: c.repo.full, action, result: "ok", detail: result });
      trace?.record("broker_result", { action, ok: true, duration_ms: Math.round(performance.now() - started) }, result, true);
      return { ok: true, result };
    } catch (e) {
      const error = e instanceof Refused ? e.message : `broker error: ${e.message}`;
      audit({ folder: c?.dir ?? req?.cwd ?? null, repo: c?.repo?.full ?? null, action: action ?? null, result: "refused", error });
      trace?.record("broker_result", { action, ok: false, duration_ms: Math.round(performance.now() - started) }, { error }, true);
      return { ok: false, error };
    }
  }
  return { handle, owner, merge, folders: allowed };
}

/** Serve a broker on a unix socket (one JSON request per line, one JSON answer per line). Returns { close }. */
export function serveBroker(broker, socket) {
  rmSync(socket, { force: true });
  const server = createServer((conn) => {
    let buf = "";
    conn.on("data", async (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let req;
        try { req = JSON.parse(line); } catch { conn.write(JSON.stringify({ ok: false, error: "not JSON" }) + "\n"); continue; }
        conn.write(JSON.stringify(await broker.handle(req)) + "\n");
      }
    });
    conn.on("error", () => {});
  });
  return new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(socket, () => ok({ socket, close: () => new Promise((r) => server.close(() => { rmSync(socket, { force: true }); r(); })) }));
  });
}

/** Ask the broker (the github part, inside the sandbox). */
export function ask(socket, req, timeout = 300000) {
  return new Promise((ok) => {
    const c = createConnection(socket);
    let buf = "";
    const t = setTimeout(() => { c.destroy(); ok({ ok: false, error: "the GitHub broker did not answer" }); }, timeout);
    c.on("connect", () => c.write(JSON.stringify(req) + "\n"));
    c.on("data", (d) => {
      buf += d;
      const i = buf.indexOf("\n");
      if (i >= 0) { clearTimeout(t); c.end(); try { ok(JSON.parse(buf.slice(0, i))); } catch { ok({ ok: false, error: "unreadable answer" }); } }
    });
    c.on("error", (e) => { clearTimeout(t); ok({ ok: false, error: `the GitHub broker is not reachable (${e.code || e.message}): start agentbox with --github` }); });
  });
}
