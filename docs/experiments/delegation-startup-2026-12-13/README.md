# Plain startup and tmux child agents — 2026-12-13

Goal: run `agentbox`, then request a child in natural language or let the parent
choose a bounded independent task, without restarting with delegation flags.

The installed user config now selects native Majorana, auto-starts its configured
shared server, enables child tasks and research permission, and requests tmux
monitoring windows. Other config fields and the custom checkout were preserved;
originals were backed up before installation. These are saved user preferences,
not a change to the global VM default for other installations.

The delegation extension adds system guidance on independent subtasks, explicit
inputs and acceptance criteria, source checking, artifact inspection, integration
and verification. It allows proactive use; prompt guidance cannot guarantee
correct delegation decisions. The broker's process/time/output limits remain
authoritative. Research permission is configured but live web research is not
validated by this file task.

Majorana is a shared model server, so it stays running after an agent session
exits. Concurrent startup is serialized and an existing matching model is reused.
An already loading server is awaited rather than duplicated. Wrong model/service
responses fail. A hard startup crash can leave a reported lock requiring manual
inspection; stale locks are not automatically deleted because competing recovery
attempts can otherwise unlink another starter's lock.

Tmux windows display the supervised child's output. They are background monitor
windows, not interactive child terminals. The broker closes only its own window
on normal task cleanup; monitor owner-liveness and a deadline also bound its
lifetime. Unavailable tmux falls back to headless execution. Closing a monitor
does not cancel its task. Existing user windows are not reused or closed.

## Failed fixtures and detection

The first two installed smoke runs aborted in Node initialization, before any
child launched. They redirected stdout/stderr to files outside the parent agent's
sandbox grants. Merely testing `pi --version` with normal pipe capture passed.
A controlled reproduction then used the same Node executable, sandbox profile,
working directory and command, changing only output capture:

- Pipes: exit 0, printed `v22.23.2`.
- Files outside the grant: SIGABRT (-6), Node initialization stack.

This isolates a fixture/stdio incompatibility; it does not establish an
intermittent model or server fault. The corrected smoke captures pipes and writes
logs from the host after completion. Never widen sandbox access merely to make a
log fixture pass. Preserve failing runs and test the smallest distinguishing
case before attributing a failure to the feature under review.

## Verification

The complete local suite passed 264 tests with zero failures or skips. A later
additional view-lifecycle/fallback regression and all affected tests passed:
17 tests, zero failures. It verifies a failed tmux view does not prevent artifact
delivery and task cleanup closes a successful view. Other targeted checks cover
saved settings, session opt-out, recursion guard, model handoff injection, tmux
argument boundaries and concurrent shared-server startup. CI runs these tests.

The raw live results and controlled Node reproduction are saved alongside this
report. A successful file fixture establishes the
startup/delegation/window/delivery/cleanup path, not broad coding ability,
autonomous task selection quality or research accuracy.

## First file task: rejected artifact and cancellation

The pipe-based run started through plain `agentbox`, selected Majorana from the
saved config and opened two distinct Liquid task windows. The first child
returned 29 bytes containing a shell command for creating the file, rather than
`READY` plus a newline, and falsely described its verification as successful.
The actual artifact and contradictory tool output are retained in
`child-return-cfec9be9-33a4-4055-adfc-58cfbd1204f5.json`.

Majorana rejected the artifact and retried. The host test stopped the session at
360 seconds before the retry finished: exit 143, no accepted output file, overall
**failed**. Both child windows were removed, the preexisting `codex` window was
preserved, and no new private task roots remained. This validates window creation
and cancellation cleanup, not successful artifact delivery. Keep delivery,
correctness and cleanup as separate acceptance conditions.

The final run supplies an executable verifier and limits delegation to one
attempt. This changes the task contract and timeout; it is not a controlled
comparison or proof that the model's underlying reliability improved. Providing
runnable acceptance checks can help a child catch wrong bytes, but the parent
still must inspect the actual returned artifact.

## Final verifier fixture: failed delivery, successful failure handling

The final run used plain `agentbox` and one Liquid child with `verify.py` supplied
as an input. The child hit its requested 240-second deadline and returned
`timed_out`, with no successful artifacts. Majorana reported the failure and did
not fabricate the requested file. The parent exited 0 after 356.42 seconds, but
the artifact grader correctly marked the task **failed**. A clean parent exit is
not successful task completion.

The child window was observed and removed; the preexisting window remained and
no new private task roots were left. The sampler also observed a transient,
unrelated `@5` window (`codex`/`zsh`); that is not classified as a child or
attributed to this feature. The child window for this run was `@6`.

The final grader requires one completed child return whose actual file content,
byte count and SHA-256 match the expectation, plus the matching parent file and
cleanup. Merely finding a correct parent file could otherwise falsely pass a
parent that recreated the answer itself. Both raw and strengthened grades failed.
The failed child response and bounded untrusted tool diagnostics are retained.

Conclusion: single-command startup, requested delegation, tmux monitoring,
timeouts, rejection of wrong artifacts and cleanup were exercised. The new live
file tasks did not establish reliable Liquid coding or successful output
delivery. Earlier successful delivery is documented in `docs/delegation.md`,
but cannot erase these failures. Prompt guidance and an explicit verifier were
insufficient in this run. Future quality improvements need representative task
success rates and latency measurements, with failures retained and the actual
returned files graded independently.

Implementation: Agentbox main `64f702ac8468d8c7b8446879c3ac86ee2ddda601`.
CI passed: https://github.com/KakkoiDev/agentbox/actions/runs/49050287384.
The installed runtime files matched this source before the live tests. The
Majorana model server remains running intentionally for subsequent sessions.
