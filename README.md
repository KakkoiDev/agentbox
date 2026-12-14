# agentbox

The pi coding agent, set up to get the most out of the model you give it, in a macOS sandbox. Local models first
(Ollama); DeepSeek's hosted model as the alternative.

agentbox works in tandem with two other repos:
- **[agentbench](https://github.com/KakkoiDev/agentbench)** holds the benches and all their results: coding tasks
  graded by hidden tests, image reading, multi-step assistant jobs, game bots. It runs models through agentbox
  (`agent_bench.py run --harness agentbox`), so every change here is measured there.
- **[ai-core](https://github.com/KakkoiDev/ai-core)** holds the reusable knowledge both use: which parts each model
  gets and the bench result behind each (`harness-profiles.json`), the recovery policies for local models, DeepSeek's
  API rules, the sandbox profile and pi's provider settings. agentbox is the thin, runnable layer on top.

A part goes into a model's setup only once a bench shows it helps that model. `agentbox harness -m MODEL` prints what
a model gets and why.

## Install

Requirements: macOS, Node 20+, the pi coding agent (1.1 or later) and, for local models, Ollama.

```bash
npm install -g github:KakkoiDev/agentbox
```

If npm's global folder isn't writable (Nix, for example), install into `~/.local` instead:

```bash
npm install -g --prefix ~/.local github:KakkoiDev/agentbox
```

To update to the latest version later:

```bash
agentbox update
```

It reinstalls from GitHub into the same place, so it works for either install.

## Use

In a project folder:

```bash
agentbox            # the first time: pick a model from a list, and keep it as your default
```

Each start prints one line saying what you got: the model and why, the thinking level, the sandbox and the harness parts.

- Models: `agentbox -m nvfp4` (any part of one model's name, or the full `provider/id`), `agentbox use iq3 -t high`
  to keep a default (`agentbox use` alone: pick from a list), `agentbox models` (or `list`, `ls`) to list them with
  their window, thinking and pictures (`*` = your default).
- Help: `agentbox help`, or `agentbox help use` (also `models`, `sessions`, `sandbox`, `harness`, `doctor`). A single
  word close to a command (`agentbox modles`) gets a "did you mean" instead of starting a session.
- Sessions: `agentbox -c` goes on with this folder's last session, on the model and thinking level it had;
  `agentbox -r` picks one of this folder's sessions.
- Thinking: `-t off|low|medium|high|xhigh`. A model that thinks gets `high` unless you say otherwise: the level the
  benches measured. `agentbox -m deepseek/flash -t max` uses DeepSeek's hosted model at its highest effort
  (`off`, `high` or `max`).
- Sandbox: `--sandbox workspace` (the default: writes only in this folder, network only to the model), `net` (the
  network too) or `off`.
- One task, no interactive screen: `agentbox -p "make the tests pass"`. In a script give `-m` (or set a default):
  without a terminal agentbox never guesses a model. Anything agentbox doesn't know goes to pi.
- Settings, first one found wins: flags, then (with `-c`/`-r`) the session's, then your defaults, then the built-in ones.
- `agentbox doctor` checks your setup, including each Ollama model's context window: GGUF models left at Ollama's
  32k default are flagged, with the two lines that raise it.
- `agentbox harness -m MODEL` shows what that model gets and the bench result behind each part.
- `agentbox spent` shows what DeepSeek has cost so far; `agentbox install SOURCE` adds a pi package to agentbox's own
  pi config; `agentbox report` turns the session you just had into an issue on agentbench, after you edit it;
  `agentbox update` installs the latest version.

DeepSeek needs your API key in `~/.config/deepseek/api-key` (`chmod 600`). agentbox starts a small proxy on
127.0.0.1:8096 that holds the key, logs each request's cost and stops at a $25 cap (set `usd` in
`~/.local/share/agentbox/deepseek-budget.json`). DeepSeek doubles its prices from 01:00 to 04:00 and from 06:00 to
10:00 UTC, Monday to Friday, and agentbox warns you when you start it in those hours.

## What a model gets

Majorana-1 through the local Metal runtime: `agentbox majorana setup`, then
`agentbox majorana serve`. In another terminal, run
`agentbox --backend native -m majorana/majorana-1-fast`.
This requires the patched Inkling adapter and matching DSpark drafter;
see [Majorana setup and measurements](docs/majorana.md).

Add `--delegate` to a native session to let the model start a bounded disposable
local child Agentbox, receive its output files, and stop it afterward. See
[child agent lifecycle and limits](docs/delegation.md).

| Part | For | Why |
|---|---|---|
| command-timeout | every model | pi's bash tool has no timeout; one endless command used a task's whole 15 minutes (agentic-v4) |
| coding-handoff | every model | Default guidance requested after a code review: acceptance rules, cache/recovery paths, stable artifact identity, evidence quality, distinguishing fixtures, lifecycle tests and accurate verification reports. Behavioral wiring is tested; a coding-quality gain has not been benchmarked. |
| keep-going | every model; two rules for Inkling | A turn cut by the output limit no longer ends the task: the model is told to act on what it has, with the end of its cut-off thinking so it picks up there instead of starting over (Inkling 3-bit lost two hard tasks to ~28k-token thinking turns that never acted, then re-read the files and thought it all again). Inkling also gets a thinking budget and "ship, then improve": 3/3 on the tasks overthinking lost, from 2/3 (overthink bench) |
| local-model-guard | Gemma models | Gemma 4 26B went from 0–1/5 with a long hang every run to 3/5 with none (agentic-v1) |

`coding-boost` (coding rules, guides, a wake-up to test unverified changes), `verify` (only the "test yourself first"
part of coding-boost, for any kind of task: a change with no passing test run after it wakes the agent to test it) and
`async-rewake` (background jobs) are included but off: no bench has shown a gain from them yet (`verify` is being
measured per kind of task). Turn them on in the config.

`coding-handoff` is independent of those optional parts and appends a short coding guide to the model's system prompt in normal sessions, build/queue steps, and the direct build runner. It preserves project instructions and phase restrictions. Set `AGENTBOX_CODING_HANDOFF=0` to omit the default guide for comparisons, or select `coding-handoff` explicitly in `extensions`. See [docs/coding-handoff.md](docs/coding-handoff.md).

## The sandbox

Each run gets its own `sandbox-exec` profile:
- Writes go only to the current folder, agentbox's own state (`~/.local/share/agentbox`) and a private temp folder.
- Nothing else in your home folder can be read, except git's config and the folders pi and node are installed in.
- Keys and credentials (`~/.ssh`, `~/.aws`, `~/.gnupg`, keychains, API keys) can never be read, even if the current
  folder is above them.
- The network reaches only the model's own port, so web search, package installs and pushes are blocked. `--net`
  lifts this.

agentbox refuses to run in your home folder itself unless you pass `--allow-home`.

More folders, granted by you: `--allow PATH` (read and write) and `--allow-read PATH` (read only), both repeatable; or
config `"paths": [{"path": "~/Code/docs", "access": "ro"}]`, or env `AGENTBOX_PATHS` (the same JSON). Symlinks are
resolved; your home folder itself, `/`, `~/Library`, `~/.ssh`, `~/.gnupg`, `~/.config`, `~/.aws` and agentbox's state are
refused. Keys stay closed whatever is granted.

GitHub without the token in the sandbox: `agentbox --github --github-owner LOGIN [--github-merge checks|never]`. A
broker outside the sandbox (on a unix socket, for the session) runs git and gh with your login; the model gets
`gh_status`, `git_push`, `gh_pr_create`, `gh_pr_checks` and `gh_pr_merge`. Only LOGIN's own repositories, only this
folder and the granted read-write ones, never the default branch, never forced, a squash merge only when every check
passed (and only with `--github-merge checks`; the default is `never`). Every action goes to
`~/.local/state/agentbox/github.jsonl`. More: [docs/folders-and-github.md](docs/folders-and-github.md).

The repository root must itself be within a read-write grant; granting only a subfolder does not authorize its parent repository. Pushes require exactly one effective `origin` push URL for the approved repository, including Git URL rewrites. Merges use the check results and head SHA from one PR snapshot and require that SHA still to be the head when GitHub merges it.

## Config

`~/.config/agentbox/config.json` is optional:

```json
{"model": "ollama/qwen3.8:27b", "thinking": "off", "extensions": ["coding-boost"], "net": false, "issues": true}
```

Also `"paths": [{"path": "...", "access": "rw"|"ro"}]` (granted folders) and `"github": {"owner": "LOGIN", "merge": "checks"}`
(used with `--github`).

`extensions` takes part names (`coding-boost`, `verify`, `async-rewake`, `local-model-guard`) or paths to any pi extension.

`"issues": false` (or `AGENTBOX_ISSUES=off`) means this agentbox never files an issue: `agentbox report` refuses, and
agentbench's `bench_issues.py` skips bench runs made through it. Nothing is ever sent without one of those two
commands; this switch makes sure of it.

## History

The extensions in `extensions/pi-core` come from [pi-core](https://github.com/KakkoiDev/pi-core), merged here with
their history on 2026-11-25.

## License

MIT

### Supervised execution budgets

For unattended runs, set `PI_EXEC_BUDGET=1`, `AGENTBOX_DEADLINE` (absolute Unix seconds), `PI_EXEC_MAX_TOOLS`, `PI_EXEC_MAX_REASONING_CHARS`, `PI_EXEC_MAX_OUTPUT_TOKENS`, and optionally `PI_EXEC_FINALIZE_SECONDS` (default 15). AgentBox loads the execution-budget extension automatically when enabled. It vetoes tools before execution, blocks repeated identical failures/unchanged reads, shortens bash timeouts, reserves final response time and bounds recognized local OpenAI-compatible Ollama payloads. Unsupervised sessions retain existing benchmark-tuned behavior. Tool counters cover one Pi process; supervisors must pass remaining allowances across processes. Usage fields are counted only when provided. This is not a sandbox or a guarantee of exactly-once external operations.

The optional `PI_EXEC_MAX_TOTAL_OUTPUT_TOKENS` limits cumulative reported output tokens; adapters that do not report usage remain bounded by the deadline and reasoning-character guard. `PI_EXEC_TELEMETRY=1` writes count-only stop/summary records to stderr for supervisors, without tool arguments or output text.

Interactive Apple Container sessions have no automatic session lifetime or cumulative inference allowance: leaving the prompt idle does not close it after 30 minutes. Each inference is still limited to 30 minutes, 32 MiB of response data, and the configured output-token cap. Headless, print (`-p`/`--print`), and `--mode` runs default to a 30-minute session, 120 inference requests, and 256 MiB of cumulative response data. Requests beyond a cumulative allowance receive an error rather than waiting indefinitely. An explicit `AGENTBOX_DEADLINE` (absolute Unix seconds) overrides the session deadline in either mode; expiration is reported and exits with status 124. Resume a saved VM session with `agentbox -c`. If cleanup cannot confirm that the VM was removed, its private staging directory is retained for inspection.

The relay removes prompt files after inference and response files after the guest acknowledges consumption. If acknowledgements are lost, it retains at most eight completed responses, each for at most five minutes; active responses are not evicted. Private execution traces and saved Pi sessions have separate lifetimes and are not removed by relay cleanup.

## Private execution traces for model research

Every normal AgentBox run now records a local trace by default (including interactive, print, and build/queue child runs). Files are in `~/.local/share/agentbox/traces/<run-id>/` (or `$AGENTBOX_HOME/traces`): separate launcher and Pi JSONL files, schema version, sequence numbers, UTC timestamps, monotonic elapsed times, model/thinking settings, prompts, provider payloads as observed by the extension, conversation messages, streamed reasoning/text, tool intents/starts/results/ends, durations, retries, harness decisions, token counts and cost when reported. Build steps share a parent ID. Pi session files remain intact. Only reasoning exposed by the provider is available; missing token usage is not fabricated. Binary image/audio data is represented by a hash and size rather than duplicated. Provider-specific events or commands inside bash are not independent OS-level audit events. Build orchestrator state, judges and step outcomes are saved under a parent run ID; GitHub broker calls and results are recorded with durations. For the direct benchmark `build-main.mjs`, set `AGENTBOX_TRACE_ROOT` to a private, sandbox-writable directory outside the graded workspace (and optionally `AGENTBOX_TRACE=metadata`); otherwise it remains untraced.

```
agentbox trace list
agentbox trace summary                 # JSON metrics for all runs
agentbox trace summary RUN_ID
agentbox trace compare                 # p50/p95 by model and thinking level; missing usage stays unknown
agentbox trace speed [RUN_ID]          # one row per model request: tokens, time to first token, read and write tok/s (newest run by default)
agentbox trace path RUN_ID             # inspect original JSONL locally
AGENTBOX_TRACE=metadata agentbox -p 'request' -m MODEL
AGENTBOX_TRACE=off agentbox -p 'request' -m MODEL
```

Set `"trace": "metadata"` or `"trace": "off"` in `~/.config/agentbox/config.json` to change your default. Full mode is intended for local research: traces can contain private prompts, code, file contents, and tool output. Common credential patterns/fields are redacted on a best-effort basis; arbitrary secrets, especially split streaming deltas, can still appear. Never commit, publish or automatically upload these traces. Directories are 0700 and files 0600; the harness's existing writable state is not a tamper-proof audit vault. Keep the disk encrypted and use private encrypted backups if retaining indefinitely. There is no automatic deletion; monitor disk usage. A crash or SIGKILL may leave an incomplete final batch (up to roughly 100 ms for noncritical deltas); lifecycle/tool boundaries are flushed durably. A write error warns and stops recording without stopping the agent. Metadata mode omits content in these new traces, but does not disable Pi's existing session history. No hidden provider reasoning, external network logging, or telemetry service is added.

**Token speed.** Every model request records, in metadata mode too:

| Field | Meaning |
|---|---|
| `first_token_ms` | request sent to first streamed character: prompt reading plus queueing, model loading and network |
| `prefill_tok_s` | new input tokens (pi leaves cache reads out of `input`) per second until the first token; only from 128 new tokens up, below that the time is overhead |
| `write_ms`, `output_tok_s` | time after the first token, and reported output tokens (thinking included) per second of it |
| `chars_per_s` | streamed characters per second of writing: works when a provider reports no tokens |

`trace summary` adds `model_ms` (time waiting on the model; `tool_ms` is time in tools), `generations_timed` and the
medians `output_tok_s_p50`, `prefill_tok_s_p50`, `first_token_ms_p50`; `trace compare` groups them by model and thinking
level. Speeds come only from tokens the provider reported: none is made up. What to look for in `trace speed`: writing
speed falling as `cached` grows (a long context slows the model), a first token that takes seconds for few new tokens
(the model was reloaded, or memory swapped), and how the run's time splits between the model and the tools.

A clean process shutdown is not proof of correctness. Compare groups only on equivalent tasks/hardware and use benchmark scores or saved build-judge outcomes to evaluate quality. Trace timings include instrumentation overhead and are not identical to untraced benchmarks.

## Evolution: controlled DGM-inspired research

`agentbox evolve help` manages local, branching experiments under `$AGENTBOX_HOME/evolution` (default `~/.local/share/agentbox/evolution`). A campaign freezes the installed harness source hash, exact local Ollama model, pinned clean AgentBench commit, development/held-out tasks, repetition counts and total evaluation budget. Candidates change one validated harness setting at a time; all candidates and failed/interrupted attempts are retained. No candidate code, command strings, arbitrary environment variables, remote providers, production writes, or automatic deployment are accepted. Run only on a dedicated unprivileged research account with no production credentials or data; AgentBench's sandbox is not a complete OS isolation boundary. Review the trusted evaluator and local model configuration (disable Ollama cloud access). The CLI currently supports configuration evolution, not autonomous source-code rewriting. See [docs/EVOLUTION.md](docs/EVOLUTION.md) for the workflow and limitations.

## Default VM sandbox

Apple Container is now the default AgentBox backend on Apple Silicon macOS 26+. It starts on demand, denies network by default and grants only the working directory plus explicitly allowed folders. Use `--allow-read PATH`, `--allow PATH`, `--net` or `--backend native` for intentional exceptions. See [Apple Container setup and limitations](docs/APPLE_CONTAINER.md). Install the signed Apple Container package first; no fallback to native occurs on VM startup errors.

For single-command Majorana startup and automatic or requested child tasks, see [disposable child Agentboxes](docs/delegation.md).

Planning and verified publication: see [the workflow guide](docs/planning.md). Native parents plan by default; `--no-plan` skips it, and `--auto-git` publishes verified tasks.

Reliability review: [issue inventory, current Mermaid flow and checkpoint-worker proposal](docs/agentbox-reliability-review.md). This distinguishes repaired mechanisms from remaining model/workflow failures. [Bounded checkpoint recovery](docs/experiments/2026-12-15-checkpoint-workers.md) now refreshes failed worker context while preserving host evidence and retry limits; broader controller convergence remains future work.
