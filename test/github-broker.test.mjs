// The GitHub broker's rules, with a fake git and gh on PATH (no network, nothing pushed): only the owner's repositories,
// only the session's folders, never the default branch, never forced, merge only when every check passed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBroker, serveBroker, ask, repoOf } from "../lib/github-broker.mjs";

const FAKE = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const S = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, "utf8"));
const tool = path.basename(process.argv[1]), a = process.argv.slice(2), line = a.join(" ");
fs.appendFileSync(process.env.FAKE_CALLS, tool + " " + line + "\\n");
const out = (s, code = 0) => { if (s !== undefined) process.stdout.write(typeof s === "string" ? s + "\\n" : JSON.stringify(s) + "\\n"); process.exit(code); };
if (tool === "git") {
  if (line === "rev-parse --show-toplevel") out(S.top ?? process.cwd());
  if (line === "remote get-url origin") out(S.origin);
  if (line === "remote get-url --push --all origin") out((S.pushUrls ?? [S.origin]).join("\\n"));
  if (line === "rev-parse --abbrev-ref HEAD") out(S.branch);
  if (a[0] === "fetch") out();
  if (a[0] === "rev-list") out("1 2");
  if (line === "status --porcelain") out(" M a.txt");
  if (a[0] === "push") out();
} else {
  if (a[0] === "repo" && a[1] === "view") out({ defaultBranchRef: { name: "main" } });
  if (a[0] === "pr" && a[1] === "view") S.pr ? out({statusCheckRollup:(S.checks ?? []).map(c => ({
    __typename:"CheckRun",status:c.bucket==="pending"?"IN_PROGRESS":"COMPLETED",
    conclusion:({pass:"SUCCESS",skipping:"SKIPPED",fail:"FAILURE",cancel:"CANCELLED"})[c.bucket] ?? "UNKNOWN"
  })),...S.pr}) : out(undefined, 1);
  if (a[0] === "pr" && a[1] === "checks") out(S.checks ?? [], (S.checks ?? []).some((c) => c.bucket === "pending") ? 8 : 0);
  if (a[0] === "pr" && a[1] === "create") out("https://github.com/" + a[a.indexOf("--repo") + 1] + "/pull/7");
  if (a[0] === "pr" && a[1] === "merge") {
    if(S.currentHead && a[a.indexOf("--match-head-commit")+1] !== S.currentHead) {
      process.stderr.write("pull request head changed");out(undefined,1);
    }
    out();
  }
}
process.stderr.write("fake " + tool + ": unexpected " + line + "\\n"); process.exit(2);
`;

function setup(state) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "gh-broker-")));
  const bin = join(root, "bin"), work = join(root, "work"), other = join(root, "other");
  for (const d of [bin, work, other]) mkdirSync(d);
  for (const t of ["git", "gh"]) { writeFileSync(join(bin, t), FAKE); chmodSync(join(bin, t), 0o755); }
  const files = { state: join(root, "state.json"), calls: join(root, "calls.txt"), log: join(root, "github.jsonl") };
  writeFileSync(files.calls, "");
  const set = (s) => writeFileSync(files.state, JSON.stringify({ origin: "git@github.com:me/app.git", branch: "feature", ...s }));
  set(state);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_STATE: files.state, FAKE_CALLS: files.calls };
  const broker = (o = {}) => createBroker({ owner: "me", merge: "checks", folders: [work], env, log: files.log, ...o });
  const calls = () => readFileSync(files.calls, "utf8");
  return { root, work, other, set, broker, calls, files };
}

const PR = { number: 7, url: "https://github.com/me/app/pull/7", state: "OPEN", title: "x", headRefName: "feature", headRefOid:"a".repeat(40), baseRefName: "main", isCrossRepository: false, headRepositoryOwner: { login: "me" } };

test("repoOf: GitHub remotes in their forms; anything else is not one", () => {
  assert.equal(repoOf("git@github.com:me/app.git").full, "me/app");
  assert.equal(repoOf("https://github.com/Me/my.app").full, "Me/my.app");
  assert.equal(repoOf("ssh://git@github.com/me/app.git/").full, "me/app");
  assert.equal(repoOf("https://x-token@github.com/me/app.git").owner, "me");
  assert.equal(repoOf("https://gitlab.com/me/app.git"), null);
  assert.equal(repoOf("git@github.com.evil.com:me/app.git"), null);
});

test("push: the current branch to origin, never forced; logged", async () => {
  const s = setup();
  const r = await s.broker().handle({ action: "push", cwd: s.work });
  assert.deepEqual(r, { ok: true, result: { pushed: "feature", repo: "me/app" } });
  const push = s.calls().split("\n").find((l) => l.startsWith("git push"));
  assert.equal(push, "git push --set-upstream origin refs/heads/feature:refs/heads/feature");
  assert.doesNotMatch(s.calls(), /--force|-f |\+refs/);
  const log = readFileSync(s.files.log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(log.at(-1).action, "push"); assert.equal(log.at(-1).repo, "me/app"); assert.equal(log.at(-1).result, "ok"); assert.equal(log.at(-1).folder, s.work);
  assert.ok(log.at(-1).time);
});

test("push: refused on the default branch, in another owner's repository, outside the granted folders", async () => {
  const s = setup({ branch: "main" });
  let r = await s.broker().handle({ action: "push", cwd: s.work });
  assert.equal(r.ok, false); assert.match(r.error, /default branch/);
  s.set({ origin: "https://github.com/someorg/app.git" });
  r = await s.broker().handle({ action: "push", cwd: s.work });
  assert.match(r.error, /only me's own repositories/);
  s.set({ origin: "https://gitlab.com/me/app.git" });
  assert.match((await s.broker().handle({ action: "push", cwd: s.work })).error, /not a GitHub repository/);
  s.set({});
  assert.match((await s.broker().handle({ action: "push", cwd: s.other })).error, /not this session's folder/);
  assert.match((await s.broker().handle({ action: "push", cwd: "/" })).error, /not this session's folder/);
  assert.doesNotMatch(s.calls(), /git push/);
  const log = readFileSync(s.files.log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(log.every((e) => e.result === "refused"));
});

test("only the five actions: anything else is refused before git or gh runs", async () => {
  const s = setup();
  for (const action of ["delete_branch", "api", "push --force", undefined]) {
    const r = await s.broker().handle({ action, cwd: s.work, args: ["--force"] });
    assert.equal(r.ok, false); assert.match(r.error, /unknown action/);
  }
  assert.equal(s.calls(), "");
  assert.throws(() => s.broker({ owner: "me; rm -rf" }), /GitHub login/);
  assert.throws(() => s.broker({ merge: "always" }), /checks or never/);
});

test("pr_create: from the branch to the default branch; a base given is checked", async () => {
  const s = setup();
  const r = await s.broker().handle({ action: "pr_create", cwd: s.work, title: "Add carts", body: "why" });
  assert.equal(r.ok, true); assert.equal(r.result.url, "https://github.com/me/app/pull/7"); assert.equal(r.result.base, "main");
  assert.match(s.calls(), /gh pr create --repo me\/app --head feature --base main --title Add carts --body why/);
  assert.match((await s.broker().handle({ action: "pr_create", cwd: s.work, title: "x", base: "--admin" })).error, /base --admin is not allowed/);
  assert.match((await s.broker().handle({ action: "pr_create", cwd: s.work })).error, /needs a title/);
});

test("status: branch, ahead/behind, the PR and its checks", async () => {
  const s = setup({ pr: PR, checks: [{ name: "test", bucket: "pass", state: "SUCCESS" }, { name: "lint", bucket: "pending", state: "IN_PROGRESS" }] });
  const r = await s.broker().handle({ action: "status", cwd: s.work });
  assert.equal(r.ok, true);
  assert.equal(r.result.branch, "feature"); assert.equal(r.result.default_branch, "main");
  assert.equal(r.result.ahead, 2); assert.equal(r.result.behind, 1); assert.equal(r.result.uncommitted, 1);
  assert.deepEqual(r.result.pr.checks, { total: 2, passed: 1, skipped: 0, failed: 0, pending: 1 });
});

test("pr_merge: only when every check passed; never with merge never; never another repository's PR", async () => {
  const s = setup({ pr: PR, checks: [{ name: "test", bucket: "pass" }, { name: "lint", bucket: "fail" }] });
  let r = await s.broker().handle({ action: "pr_merge", cwd: s.work });
  assert.match(r.error, /not every check passed.*1 failed/);
  s.set({ pr: PR, checks: [{ name: "test", bucket: "pass" }, { name: "lint", bucket: "pending" }] });
  assert.match((await s.broker().handle({ action: "pr_merge", cwd: s.work })).error, /1 pending/);
  s.set({ pr: PR, checks: [] });
  assert.match((await s.broker().handle({ action: "pr_merge", cwd: s.work })).error, /no passing check/);
  s.set({ pr: PR, checks: [{ name: "docs", bucket: "skipping" }] });
  assert.match((await s.broker().handle({ action: "pr_merge", cwd: s.work })).error, /no passing check/);
  s.set({ pr: { ...PR, isCrossRepository: true, headRepositoryOwner: { login: "stranger" } }, checks: [{ name: "test", bucket: "pass" }] });
  assert.match((await s.broker().handle({ action: "pr_merge", cwd: s.work })).error, /another repository/);
  s.set({ pr: PR, checks: [{ name: "test", bucket: "pass" }] });
  assert.match((await s.broker({ merge: "never" }).handle({ action: "pr_merge", cwd: s.work })).error, /merging is off/);
  assert.doesNotMatch(s.calls(), /pr merge/);
  r = await s.broker().handle({ action: "pr_merge", cwd: s.work });
  assert.equal(r.ok, true); assert.equal(r.result.merged, 7); assert.equal(r.result.deleted_branch, "feature");
  assert.match(s.calls(), /gh pr merge 7 --repo me\/app --squash --delete-branch --match-head-commit a{40}/);
  s.set({ pr: { ...PR, state: "MERGED" }, checks: [] });
  assert.match((await s.broker().handle({ action: "pr_merge", cwd: s.work })).error, /is MERGED/);
});

test("push: inspect every push URL and refuse redirects outside the approved repository", async () => {
  const s=setup();
  for(const pushUrls of [["https://github.com/other/app.git"],["https://github.com/me/different.git"],
    ["/tmp/not-github.git"],["git@github.com:me/app.git","https://github.com/other/app.git"],[]]) {
    s.set({pushUrls});
    const result=await s.broker().handle({action:"push",cwd:s.work});
    assert.equal(result.ok,false);assert.match(result.error,/push URL/);
  }
  assert.doesNotMatch(s.calls(),/git push --/);
  s.set({pushUrls:["https://github.com/me/app.git"]});
  assert.equal((await s.broker().handle({action:"push",cwd:s.work})).ok,true);
  assert.match(s.calls(),/git remote get-url --push --all origin/);
});

test("a subfolder grant does not grant its parent repository; a granted root works",async()=>{
  const s=setup();const sub=join(s.work,"sub");mkdirSync(sub);s.set({top:s.work});
  const result=await s.broker({folders:[sub]}).handle({action:"push",cwd:sub});
  assert.equal(result.ok,false);assert.match(result.error,/repository root/);
  assert.doesNotMatch(s.calls(),/git push/);
  assert.equal((await s.broker().handle({action:"push",cwd:sub})).ok,true);
});

test("merge pins the PR snapshot head and refuses a concurrent head change",async()=>{
  const s=setup({pr:PR,checks:[{bucket:"pass"}],currentHead:"b".repeat(40)});
  const result=await s.broker().handle({action:"pr_merge",cwd:s.work});
  assert.equal(result.ok,false);assert.match(result.error,/head changed/);
  assert.match(s.calls(),/--match-head-commit a{40}/);
  assert.doesNotMatch(s.calls(),/gh pr checks/);
});

test("merge requires a complete head/check snapshot and rejects unknown or failing outcomes",async()=>{
  const s=setup();
  for(const pr of [{...PR,headRefOid:undefined},{...PR,statusCheckRollup:null},
    {...PR,statusCheckRollup:[{__typename:"Unknown",state:"SUCCESS"}]},
    {...PR,statusCheckRollup:[{__typename:"CheckRun",status:"COMPLETED",conclusion:"UNKNOWN"}]}]) {
    s.set({pr,checks:[{bucket:"pass"}]});
    assert.equal((await s.broker().handle({action:"pr_merge",cwd:s.work})).ok,false);
  }
  assert.doesNotMatch(s.calls(),/gh pr merge/);
  s.set({pr:{...PR,statusCheckRollup:[{__typename:"StatusContext",state:"SUCCESS"},
    {__typename:"CheckRun",status:"COMPLETED",conclusion:"SKIPPED"}]}});
  assert.equal((await s.broker().handle({action:"pr_merge",cwd:s.work})).ok,true);
});

test("the socket: the github part asks, the broker answers; no broker, a clear error", async () => {
  const s = setup();
  const sock = join(s.root, "g.sock");
  const srv = await serveBroker(s.broker(), sock);
  try {
    const r = await ask(sock, { action: "push", cwd: s.work });
    assert.equal(r.ok, true);
    assert.equal((await ask(sock, { action: "nope", cwd: s.work })).ok, false);
  } finally { await srv.close(); }
  assert.ok(!existsSync(sock));
  assert.match((await ask(sock, { action: "status" })).error, /not reachable/);
});
