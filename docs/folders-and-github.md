# Granted folders and GitHub

Asked for on 2026-12-07 (through Minimaton's chat): agents work in folders the owner grants, and push and merge pull
requests on the owner's personal GitHub account. Minimaton calls agentbox with this contract.

## Folders (`lib/paths.mjs`, `lib/sandbox.mjs`)

| Where | Read and write | Read only |
|---|---|---|
| flags (repeatable) | `--allow PATH` | `--allow-read PATH` |
| config `~/.config/agentbox/config.json` | `"paths": [{"path": "...", "access": "rw"}]` | `"access": "ro"` |
| env | `AGENTBOX_PATHS='[{"path": "...", "access": "rw"}]'` | `"access": "ro"` |

Each path is resolved (`~`, relative to the project folder, symlinks to where they lead) and must be an existing folder.
Refused with a clear error: `/`, the home folder itself or a folder holding it, `~/Library`, `~/.ssh`, `~/.gnupg`,
`~/.config`, `~/.aws` (and anything inside them), agentbox's own state (or a folder holding it). The same folder asked
for twice gets read-write if any asks for it. Read-write folders join the profile's writable list (with the project folder
and agentbox's state), read-only ones its readable list; ai-core's secret denials come last, so a grant never opens
keys. `--sandbox off` with granted folders is refused (the grants are what the sandbox opens).

## GitHub (`lib/github-broker.mjs`, `extensions/github`)

    agentbox --github --github-owner LOGIN [--github-merge checks|never]      (config: "github": {"owner", "merge"})

The launcher (outside the sandbox) serves a broker on `<session tmp>/github.sock` for the session's lifetime (the
sandbox allows unix-socket connects); the `github` part, loaded only then, gives the model:

| Tool | What the broker does |
|---|---|
| `gh_status` | `git fetch`, the branch, default branch, ahead/behind `origin/<branch>`, uncommitted files, the branch's PR and its checks |
| `git_push` | `git push --set-upstream origin refs/heads/B:refs/heads/B` for the current branch B |
| `gh_pr_create` | `gh pr create --repo LOGIN/R --head B --base <default or given> --title --body` |
| `gh_pr_checks` | `gh pr checks` of the branch's PR (or a number): passed, failed, pending by name |
| `gh_pr_merge` | `gh pr merge N --squash --delete-branch` |

The rules, in the broker (the model cannot change them): origin is `github.com/LOGIN/<repo>` (the personal account
only; any other owner or host is refused); the folder is the session's folder or a granted read-write one; no push of
the default branch or a detached HEAD; no force (the broker builds every command, nothing is passed through); no other
git or gh command; the only branch deleted is the merged PR's head; merge only with `--github-merge checks`, an open PR
whose head is in LOGIN's repository, at least one check passed and every other passed or skipped (none failed or
pending; a repository without CI is never merged by the agent: the owner merges it, or adds CI). git and gh run with the person's own login (`gh auth`), which stays outside the sandbox (ai-core
denies `~/.config/gh`). Every request, done or refused, is appended to `~/.local/state/agentbox/github.jsonl`
(`AGENTBOX_GITHUB_LOG` moves it): time, folder, repo, action, result.

Tests: `test/github-broker.test.mjs` runs the policy against a fake git and gh on PATH (nothing leaves the Mac);
`test/paths.test.mjs` the grants and the profile.

Not yet: `agentbox build` and `agentbox queue` do not pass `--allow` / `--github` to their steps.
