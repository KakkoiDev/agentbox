# Disposable child Agentboxes

For a persistent single-command setup, merge these fields into
`~/.config/agentbox/config.json` (preserve your other settings):

```json
{
  "backend": "native",
  "model": "majorana/majorana-1-fast",
  "majorana": {"autoStart": true},
  "delegation": {"enabled": true, "allowResearch": true, "tmux": true}
}
```

After `agentbox majorana setup`, run **`agentbox`** in your project. It starts
Majorana when needed and reuses an already running server. The shared model
server stays running when a session closes so other agents keep working; its
log is `~/.local/share/agentbox/majorana-server.log`. Startup is serialized
across sessions. After a hard startup crash, an orphaned lock is reported for
manual inspection rather than risking duplicate servers.

Ask for a child in ordinary language, or let the parent choose to delegate a
well-defined independent subtask. Its system instructions explain when to
use `agent_task`, what context and acceptance criteria to provide, and how to
verify and integrate returned artifacts. This enables model discretion; it
does not guarantee every model makes good delegation choices. `--no-delegate`
disables it for a session. Saved delegation never enables recursive children.
`allowResearch` permits network access for research children only; the parent's
network policy is unchanged. Research still needs working web tooling.

When launched inside tmux, each child automatically gets a background window
with its model and task ID in the name. It streams the child's output and
closes when the task ends. These are monitoring windows for unattended child
agents; the child remains supervised by Agentbox, rather than becoming an
interactive shell. Closing a monitoring window does not cancel the task.
Timeout, cancellation and parent shutdown still reap the actual child.
Set `delegation.tmux` to `true` to request windows even outside tmux, and
optionally set `delegation.tmuxSession` to the desired session name. `false`
disables windows. A missing tmux session records a view error but does not fail
the task. Only the newly created windows are closed. Terminal control codes
are stripped from child output. The monitor also exits when its owner dies or
its deadline passes; existing user windows are never reused.

Alternatively, enable it for a single session:

```sh
agentbox majorana serve
# Another terminal, in your project:
agentbox --backend native --delegate -m majorana/majorana-1-fast
```

The model receives `agent_task`. It can ask an allowed local model to implement
code or research a bounded question, supplying explicit input file contents,
required output file paths and a time limit. The default child model is
`ollama/lfm2.5:8b-a1b-card`. Ollama loads its weights on demand; the shared model
server remains available after the child agent exits.

For example, ask the parent:

> Delegate the CSV parser to Liquid. Give it this specification and examples,
> require parser.py as output, then inspect and test the returned code before
> adding it to this project.

Each child is a fresh native macOS sandbox in a private disposable workspace.
It sees the input files explicitly passed to the tool, not the parent's project
or grants. The broker starts a separate Agentbox process using the selected
model and returns the required text files, byte counts and SHA-256 hashes. The
parent saves accepted results with its normal file tools. No child writes
directly into the parent's checkout, so there is no automatic merge of code.

Ordinary completion, failure, output overflow, cancellation, timeout and parent
shutdown stop the child process group and remove its private workspace and
state. Missing, symlinked, hard-linked, oversized or non-regular output files
count as failures even when the child exits zero. A separate watchdog bounds
execution if the broker dies, using both a deadline and parent liveness.

The tool returns structured `completed`, `failed`, `timed_out`, `cancelled` or
`output_limit` status. A completed artifact is evidence of delivery, not proof
of correctness. The parent should read it, validate it and run relevant checks.
Failed tasks return diagnostics without promoting partial files as successful
artifacts. Host traces record child start/end metadata and duration.

The result explicitly says `delivery: "inline_only"` and
`independentlyVerified: false`. Bounded recent tool calls/results from the child
session are returned as **untrusted diagnostics** before its state is deleted.
They can explain a failed artifact; they are not independent verification. A
live test caught a child claiming it had verified `31` while its actual file
contained `0`. The parent must reject such a mismatch. Delivery status and a
child's prose must never override the file contents.

The repeated installed integration test passed: Majorana delegated to Liquid,
received an actual correct file, saved it unchanged with its normal tools,
verified the final file and exited. The child and its private workspace were
cleaned. It took 163.05 seconds overall, including 53.93 seconds in the child.
The task supplied an explicit verification fixture; this is lifecycle evidence,
not a broad coding-quality result. The earlier incorrect-artifact run remains
a recorded failure.

## Limits and configuration

Defaults: two concurrent child tasks, eight tasks per parent session, a
300-second requested task limit and a 600-second maximum. Input files and
returned artifacts are each limited to 32 KiB combined, up to eight files.
Task text is limited to 16,000 bytes. Children cannot use delegation recursively.
The child receives a small environment, fresh config and local model settings;
the parent's provider credentials, GitHub broker, grants and delegation socket
are not inherited.

Change the allowed models and limits in Agentbox's config:

```json
{
  "delegation": {
    "models": ["ollama/lfm2.5:8b-a1b-card"],
    "maxConcurrent": 2,
    "maxTasks": 8,
    "maxSeconds": 600
  }
}
```

Only known Ollama or Majorana models on loopback HTTP endpoints are accepted.
The host validates every task; the model cannot supply a shell command, CLI
flags, arbitrary host paths or additional grants to the broker. The child still
has normal coding tools inside its granted workspace.

For child web research, start the parent with `--delegate-net`. A task can then
set `research: true`; its child gets network access and the `web` extension.
Without that flag, research requests requiring network are refused. Existing
web tooling and SearXNG setup are required. The first live integration check is
a file task; it does not establish live web-research behavior.

The parent currently must use `--backend native`; the VM parent relay does not
carry this tool yet. These are native sandboxed processes, not separate VMs.
Concurrency and time limits do not provide hard CPU, memory or disk quotas.
Cleanup covers the child process group; a deliberately detached daemon can
escape process-group supervision. A hard host crash may leave private task
files even though the independent watchdog bounds the worker. Stronger VM
containment and crash recovery remain separate work.

Two children can work concurrently, but simultaneous generation requires enough
slots in their shared model server. Two Majorana slots are configured with
`agentbox majorana setup --parallel 2`. An Ollama server needs
`OLLAMA_NUM_PARALLEL=2` at startup to serve two Liquid generations concurrently;
otherwise the agents' requests may queue. More agents do not create more GPU
bandwidth. See [Majorana capacity measurements](majorana.md).

For persistent parent/child transcripts, correlation fields and capture limits, see [experiment logging](experiment-logging.md).
