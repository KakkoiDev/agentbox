// github: push and pull requests on the person's own GitHub account, without the token in the sandbox (owner, 2026-12-07).
// Loaded only with `agentbox --github --github-owner LOGIN [--github-merge checks|never]`: the launcher, outside the
// sandbox, runs a broker (lib/github-broker.mjs) on a unix socket (AGENTBOX_GITHUB_SOCKET); these tools ask it. It runs
// git and gh with the person's login and enforces the rules: LOGIN's own repositories only, never the default branch,
// never forced, merge only when every check passed (and only with --github-merge checks).
import { ask } from "../../lib/github-broker.mjs";

type Result = { content: { type: "text"; text: string }[] };
const text = (s: string): Result => ({ content: [{ type: "text", text: s.slice(0, 12000) }] });
const SOCKET = process.env.AGENTBOX_GITHUB_SOCKET || "";

async function call(action: string, params: any = {}): Promise<Result> {
  if (!SOCKET) return text("GitHub is not on for this session (agentbox --github --github-owner LOGIN).");
  const r: any = await ask(SOCKET, { action, cwd: process.cwd(), ...params });
  return text(r.ok ? JSON.stringify(r.result, null, 1) : `Refused: ${r.error}`);
}

const TOOLS = [
  { name: "gh_status", label: "GitHub: status", action: "status",
    description: "The current branch, its remote (LOGIN's repository), ahead/behind origin, uncommitted files, and the pull request for this branch with its checks. Use it before pushing and after.",
    parameters: { type: "object", properties: {} } },
  { name: "git_push", label: "GitHub: push", action: "push",
    description: "Push the current branch to origin (commit first with git). Never the default branch (work on a branch, then open a pull request), never forced.",
    parameters: { type: "object", properties: {} } },
  { name: "gh_pr_create", label: "GitHub: open a pull request", action: "pr_create",
    description: "Open a pull request from the current (pushed) branch. base: the default branch unless given.",
    parameters: { type: "object", properties: { title: { type: "string" }, body: { type: "string" }, base: { type: "string" } }, required: ["title"] } },
  { name: "gh_pr_checks", label: "GitHub: checks", action: "pr_checks",
    description: "The checks of this branch's pull request (or of PR number): passed, failed, pending, by name.",
    parameters: { type: "object", properties: { number: { type: "number" } } } },
  { name: "gh_pr_merge", label: "GitHub: merge", action: "pr_merge",
    description: "Squash-merge this branch's pull request (or PR number) and delete its branch: only when every check passed, and only when the session allows merging (--github-merge checks).",
    parameters: { type: "object", properties: { number: { type: "number" } } } },
];

export default function github(pi: any) {
  for (const t of TOOLS) {
    pi.registerTool({
      name: t.name, label: t.label, description: t.description, promptSnippet: t.description.split(".")[0], parameters: t.parameters,
      async execute(_id: string, p: any): Promise<Result> { return call(t.action, p ?? {}); },
    });
  }
}
