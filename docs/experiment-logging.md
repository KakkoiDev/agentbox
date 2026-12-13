# Analyzing parent and child runs

Normal `agentbox` runs use `full` tracing unless config `trace` or
`AGENTBOX_TRACE` selects `metadata` or `off`. Your installed user config leaves
full tracing enabled. Inspect runs with:

```sh
agentbox trace list
agentbox trace summary RUN_ID
agentbox trace path RUN_ID
```

Persistent JSONL traces live under `~/.local/share/agentbox/traces/RUN_ID/`.
Pi parent sessions also live under `~/.local/share/agentbox/pi/sessions/`.
Custom `AGENTBOX_HOME` changes that root. An analyst running as this user can
read these files; they are not automatically uploaded or published. Trace
folders are private (0700), files 0600. There is no automatic trace deletion.
Keep enough disk space and retain the run IDs when reporting experiments.

## Child retention

Previously child tracing was explicitly disabled. Only launch/end metadata,
the last 8 tool diagnostics, and the tail of process output survived in the
parent tool result; the complete child session, workspace and tmux log were
deleted. That lost history cannot be reconstructed retroactively.

New delegated children inherit the parent's trace mode. A host-side reader
mirrors their native JSONL traces into the persistent parent trace every 250 ms
and once more after termination, before deleting their disposable state. The
child receives no write access to the parent's trace directory. This records:

- `delegation_assignment`: task, provided input contents, required output names,
  model and time budget (contents in full mode).
- `delegation_start` / `delegation_end`: task ID, model, status, exit, wall time,
  output-byte/cap information and recording callback errors.
- `delegation_child_event`: original child event name, run ID, source, sequence,
  timestamp, elapsed time and metadata; original content in full mode. Events
  include system/prompt handoff, provider payloads, exposed reasoning/text
  deltas, tool calls/results, retries, usage and provider timings when supplied.
- `delegation_output`: stdout/stderr text, distinguished by stream.
- `delegation_artifacts`: actual successful returned files and their byte counts
  and hashes, even if those files are logically wrong. Timeout/failure does not
  promote partial workspace files as delivered artifacts.
- `delegation_capture_end`: observed file/event/byte counts, malformed/partial
  records, read errors and truncation indicators, plus event counts.

Join using the parent's `run_id` and delegation `metadata.id`. Within child
records use `child_run_id`, `child_source` and `child_seq`; preserve original
child timestamps rather than treating the host polling time as token latency.
These wrapped events do not inflate the parent's own token/tool counters in
`agentbox trace summary`; child analysis must inspect the wrapped metadata.
Child records are explicitly **untrusted child telemetry**, not proof of task
correctness. Grade the actual accepted outputs and tests independently.

## Completeness and limits

This is detailed application logging, not access to every possible log. There
is no packet capture, automatic per-process RAM sampling, or access to reasoning
that the model/provider never exposes. Provider usage/timing may be absent.
Successful trace writes do not imply a successful coding task.

Child native traces are mirrored up to 32 MiB per task, 16 JSONL files, 2 MiB
for a pending line, and bounded directory traversal. Process output is bounded
by the existing 2 MiB child output limit. Exceeding limits is explicitly marked;
malformed JSONL and unfinished lines are counted. Normal mode records the full
observed events within those limits; `metadata` omits content and `off` records
nothing. Do not compare runs without checking their modes and capture counters.

An abrupt crash can lose the most recent buffered/unpolled events. Missing
`delegation_end` / `delegation_capture_end`, missing child shutdown events,
recording errors, partial lines or truncation mean the archive must not be
assumed complete. Trace write failures warn on stderr. Full sessions are not
kept as raw directories: sanitized trace copies survive, while disposable
workspaces, child session files and tmux monitor logs are still removed.
Existing secret redaction is best effort, and content may contain private code
or research data. Do not publish real trace folders without reviewing them.

## Validation

The full local suite passed 269 tests. Final affected checks passed 16 tests,
plus three reader tests after hardening malformed-record handling. Controlled
child processes exercise recording through the real delegator and trace writer,
then confirm the disposable workspace is gone while retained events, output and
actual artifact content remain. Reader tests cover duplicate polling, split
UTF-8 records, malformed JSON (including `null`), caps, partial tails, symlink
refusal, failed sinks, metadata mode and credential-field redaction. These are
logging tests; they do not claim that the earlier failed Liquid tasks improved.
